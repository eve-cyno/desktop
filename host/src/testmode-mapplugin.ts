// --test=map-plugin: the bundled map plugin in the real host, driven by a consumer fixture over the `evecyno.map` service. The plugin is the built folder
// plugins/map/dist/dev.evecyno.map (`node plugins/map/scripts/build.mjs`). The map is opened first (so it is the provider), then the client. The client is driven
// with evalIn; the map's own state is read from the data-* attributes of its root. Checks run in order and the first failure ends the run:
// `TEST_FAIL <check>: <why>`. Output carries ids, counts and codes only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BaseWindow } from 'electron';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { textZoom } from './textzoom';
import { builtinPluginsDir, bundledDataDir, sharedPlugin } from './paths';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { IdleTracker } from './idle';
import { setPluginLevel } from './testmode-motion';
import { frameBudgetMetric, gpuStatusSettled, motionFrameBudgetMs, motionWithinBudget } from './testmode-helpers';

// The GPU feature status is a placeholder until the GPU process sends its first feature info: count `gpu-info-update` from module load, and read the status only once settled (see settledGpuStatus).
let sawGpuInfoUpdate = false;
app.on('gpu-info-update', () => { sawGpuInfoUpdate = true; });
const gpuProcCount = (): number => app.getAppMetrics().filter(m => m.type === 'GPU').length;
/** Waits (bounded 10 s) until a gpu-info-update was seen AND the metrics list a GPU process, then reads the status. On a timeout `status` stays undefined: MPL-frame-budget then fails, it never falls back to a default. */
async function settledGpuStatus(): Promise<{ status: Record<string, string> | undefined; procs: number; ms: number; how: 'update' | 'timeout' }> {
  const t0 = Date.now();
  while (!gpuStatusSettled(sawGpuInfoUpdate, gpuProcCount()) && Date.now() - t0 < 10_000) await new Promise<void>(r => setTimeout(r, 20));
  const settled = gpuStatusSettled(sawGpuInfoUpdate, gpuProcCount());
  return { status: settled ? app.getGPUFeatureStatus() as unknown as Record<string, string> : undefined, procs: gpuProcCount(), ms: Date.now() - t0, how: settled ? 'update' : 'timeout' };
}

const MAP = 'dev.evecyno.map';
const CLIENT = 'dev.evecyno.test.mapclient';
const JITA = 30000142, THERA = 31000005, POCHVEN = 30000021;
// The budget for the whole cold `host.open -> data-state ready` (page load, port, getPack, sha check, decode): 500 ms. It is not the spike's START_BUDGET_MS
// (100 ms), which is the in-page ready -> decoded step alone; the spike's cold open took 96 ms at p95 (n = 5), so the budget leaves headroom for the real bundle. Measured with the real page: ~145 ms in steady state, ~320 ms on the first run after a fresh build (cold disk).
// The check exists to catch a pathology (a stuck load, a decode gone quadratic), not to police the steady state.
// Windows: the open is slower (Defender scans the freshly built files as the page reads them: main.html arrives 100-150 ms after the navigation starts, about 14 ms on Linux);
// measured 739 ms and 568 ms on the first two real runs (2026-10-31), so the budget there is 1000 ms. Windows, 2026-11-09: the old check (the plugin copy inside the timed window)
// took 662-1202 ms over 11 gates, with one failure at 1202 ms (the copy was 321-722 ms of it); the new check (copy before t0) took 321-472 ms over 10 gates. The budget stays 1000 ms.
const COLD_START_BUDGET_MS = process.platform === 'win32' ? 1000 : 500;
// The host answers `theme.get` through `themeFor`; this test host has no appearance service, so it hands the page these two (the design's dark and light themes).
const theme = (scheme: 'dark' | 'light'): ThemeInfo => scheme === 'dark'
  ? { id: 'cyno', name: 'Cyno', scheme, density: 'normal', motion: 'full', radius: 2, fonts: { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' },
      colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' } }
  : { id: 'light', name: 'Light', scheme, density: 'normal', motion: 'full', radius: 6, fonts: { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' },
      colors: { window: '#dce0e8', background: '#eff1f5', surface: '#e6e9ef', raised: '#ccd0da', line: '#acb0be', text: '#4c4f69', textMuted: '#5c5f77', textDim: '#6c6f85', ok: '#40a02b', warn: '#df8e1d', bad: '#d20f39', own: '#1e66f5' } };
const GROUND = { dark: [0x03, 0x05, 0x07], light: [0xdc, 0xe0, 0xe8] } as const;
const wantDpr = Number(process.argv.find(a => a.startsWith('--force-device-scale-factor='))?.split('=')[1] ?? 0);   // set by the test:map-plugin-dpr* scripts
// `--text-size=<90|100|110|125|150>`: the text size the plugin page is born at (test:map-plugin-dpr3-text150). The page's devicePixelRatio is then the OS scale x the zoom factor.
// The suite's sizes and points stay css px of the page: views are placed at css x factor DIP (viewRect) and mouse input is sent at css x factor (inView).
const wantTextSize = process.argv.find(a => a.startsWith('--text-size='))?.split('=')[1];
// `--only=A,B`: run only those checks (MPL-ready always first). A `phased` check is not part of the default run: it is one half of a multi-process test (scripts/test-map-persist.mjs).
const onlyChecks = process.argv.find(a => a.startsWith('--only='))?.slice(7).split(',') ?? null;
const PACKAGED_CHECKS = ['MPL-ready', 'MPL-canvas-drawn', 'MPL-layer-list', 'MPL-ring-drawn'];
const PHASED = new Set(['MPL-persist-quit-a', 'MPL-persist-quit-b', 'MPL-soak']);
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>, every = 25): Promise<void> {
  const end = Date.now() + ms;
  for (;;) { if (await ok()) return; if (Date.now() >= end) break; await sleep(every); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

// `packaged` (--test=map-packaged): the same plugin and checks, but opened from the built-in plugins directory of a packaged build (app-resources/plugins, found through the
// product's own isBuiltInPlugin expression, main.ts) with the bundled data pack from app-resources/data, and only the smoke checks: ready, drawn, a layer, a ring.
export async function runMapPluginTest(cynod: Cynod, packaged = false) {
  const gpu = await settledGpuStatus(), gpuStatus = gpu.status, GPU_2D = gpuStatus?.['2d_canvas'];   // read once, after the status settled: the INFO line and MPL-frame-budget's metric use this value
  console.log(`INFO MPL-gpu canvas_2d ${GPU_2D ?? '?'}, gpu_compositing ${gpuStatus?.gpu_compositing ?? '?'}, rasterization ${gpuStatus?.rasterization ?? '?'}, webgl ${gpuStatus?.webgl ?? '?'}, gpuprocs ${gpu.procs}, settled +${gpu.ms} ms (${gpu.how})`);   // the same line on every machine, so frame-budget numbers can be compared (laptop vs PC)
  const METRIC = frameBudgetMetric(GPU_2D);   // 'work' on a hardware 2D canvas, 'frames' on a software one, null when the status is unsettled or unknown: the frame-budget checks then fail
  const metricIn = `2d_canvas ${JSON.stringify(GPU_2D)}, gpu status ${gpu.how} after ${gpu.ms} ms`;
  /** The data-frame figure a sample is judged by: 'frames' = field 2 (readback included, the raster is main-thread work on a software canvas); 'work' = field 2 minus field 4 (recording without the probe's GPU flush and sync). A sample with no field 4 fails loudly. */
  const judgedMs = (metric: 'work' | 'frames', ms: number, readback: number | undefined): number => {
    if (metric === 'frames') return ms;
    if (readback === undefined || !Number.isFinite(readback)) throw new Error(`a data-frame sample has no readback field (field 4): the probe is off, so the hardware work figure cannot be computed (draw ${ms} ms)`);
    return Math.max(0, ms - readback);
  };
  if (packaged && !app.isPackaged) { console.log('SKIP map-packaged: not a packaged build (run it on the test AppImage or win-unpacked)'); return done(true); }
  setTimeout(() => done(false, 'timeout'), 420_000 + (onlyChecks?.includes('MPL-soak') ? (Number(process.env.MPL_SOAK_S ?? 300) + 60) * 1000 : 0)); // armed first: nothing below may hang the run
  const src = packaged ? path.join(builtinPluginsDir(), MAP) : path.resolve(__dirname, '..', '..', 'plugins', 'map', 'dist', MAP);
  const packDir = packaged ? path.join(bundledDataDir(), 'sde.universe') : path.resolve(__dirname, '..', 'data', 'sde.universe');
  if (packaged) {
    const files = ['plugin.json', 'main.html'].map(f => path.join(src, f)).concat(['manifest.json', 'universe.json'].map(f => path.join(packDir, f)));
    const missing = files.filter(f => !fs.existsSync(f)).length;
    if (missing) return done(false, `${missing} of ${files.length} files of the built-in map plugin or its data pack are missing from app-resources`);
  }
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/map/scripts/build.mjs)');
  // A run starts from the defaults: the profile keeps the map's saved state between runs (the page now writes a view or layer change at once, so the last run's final view
  // is really there), except in the second half of the quit test, which exists to read what the first half stored.
  if (!onlyChecks?.includes('MPL-persist-quit-b')) fs.rmSync(path.join(app.getPath('userData'), 'plugins', MAP, 'storage.json'), { force: true });
  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno map plugin' }); // the view is 800 x 600, 900 x 600 in MPL-resize-hit
  const pluginRoots = [builtinPluginsDir()];
  const isBuiltInPlugin = (id: string): boolean => pluginRoots.some(r => fs.existsSync(path.join(r, id)));   // main.ts:343 without the installed directory, which this test never writes
  // One in-process character the Map can follow. While `follow.on` the cynod calls the Map's feed makes (vault.list, windows.snapshot and watch, esi.get of the location) are answered here and everything
  // else reaches the real cynod; while it is off nothing differs from the real one, so the other checks see a profile with no character. The host code behind them (grants, scope check, window list) is real.
  const FOLLOW_ID = 90000077, FOLLOW_NAME = 'Follow Fixture';
  const follow = { on: false, system: JITA, gets: 0 };
  const fakeCall = async (method: string, params?: unknown, ...rest: unknown[]): Promise<unknown> => {
    if (follow.on) {
      if (method === 'vault.list') return [{ id: FOLLOW_ID, name: FOLLOW_NAME, scopes: ['esi-location.read_location.v1', 'esi-ui.write_waypoint.v1'], addedAt: '2026-11-01T00:00:00Z', refreshedAt: '2026-11-01T00:00:00Z' }];
      if (method === 'windows.snapshot') return { windows: [{ id: 101, kind: 'client', title: `EVE - ${FOLLOW_NAME}`, character: FOLLOW_NAME, x: 0, y: 0, w: 800, h: 600, minimized: false }], active: 101 };
      if (method === 'esi.get') {
        const p = params as { characterId: number; path: string };
        const reply = (status: number, body: unknown) => ({ status, body, pages: null, lastModified: Date.now(), etag: null, expiresAt: null, fromCache: false });
        if (p.characterId === FOLLOW_ID && /\/location\/?$/.test(p.path)) { follow.gets++; return reply(200, { solar_system_id: follow.system }); }
        return reply(404, { error: 'not found' });
      }
    }
    return (cynod.call as (m: string, p?: unknown, ...r: unknown[]) => Promise<unknown>).call(cynod, method, params, ...rest);
  };
  const useCynod = new Proxy(cynod, {
    get(t, k) {
      if (k === 'call') return fakeCall;
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  const host = new PluginHost(win, useCynod, () => {}, { prompter: allowAll(), isBuiltIn: packaged ? isBuiltInPlugin : id => id === MAP }); // the map is built-in here as in the product (main.ts); the registry's own record (a non-strict root) is the other half
  host.themeFor = () => theme('dark');
  const bounds = { x: 0, y: 0, width: 800, height: 600 };
  // Every view size of this suite is css px of the page, as at text size 100 %. A page zoomed by the text size (factor f) gets a view of css x f DIP, so it has the
  // css size, the scene and the probes of every other dpr step, and a backing store of css x OS scale x f (map-plugin-dpr3-text150: 800 x 600 css at dpr 3).
  const viewRect = (b: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } => {
    const f = textZoom.factor();
    return f === 1 ? b : { x: Math.round(b.x * f), y: Math.round(b.y * f), width: Math.round(b.width * f), height: Math.round(b.height * f) };
  };
  const placeMap = (b: { x: number; y: number; width: number; height: number }): void => host.placeView(MAP, { win, bounds: viewRect(b) });
  /** The map view's bounds in css px of the page (viewRect undone). */
  const mapBounds = (): { x: number; y: number; width: number; height: number } => {
    const b = host.viewOf(MAP)!.getBounds(), f = textZoom.factor();
    return f === 1 ? b : { x: b.x / f, y: b.y / f, width: b.width / f, height: b.height / f };
  };

  const mapAttr = async (name: string): Promise<string | null> => {
    try { return await host.evalIn(MAP, `document.querySelector('[data-t="map"]').getAttribute('${name}')`) as string | null; } catch { return null; }
  };
  const call = (method: string, params: unknown): Promise<any> => host.evalIn(CLIENT, `(async () => { try { return { ok: await eveCyno.services.call({ interface: 'evecyno.map', method: '${method}', params: ${JSON.stringify(params)} }) }; }
    catch (e) { return { err: e && e.code }; } })()`);
  const okCall = async (method: string, params: unknown): Promise<any> => {
    const r = await call(method, params);
    if (!r || r.err) throw new Error(`${method} failed: ${r?.err}`);
    return r.ok;
  };
  const expect = (cond: boolean, why: string): void => { if (!cond) throw new Error(why); };

  const checks: [string, () => Promise<string>][] = [];
  const check = (name: string, fn: () => Promise<string>): void => { checks.push([name, fn]); };
  let t0 = 0, coldMs = 0;

  check('MPL-ready', async () => {
    // The copy into a fresh plugin folder is test setup (the product opens the built-in map in place), so it runs before the clock starts: on Windows it took 321-722 ms
    // of fresh-file scanning (n = 10, 2026-11-09) and was the whole spread of the old measurement.
    const tCopy0 = Date.now();
    const dir = packaged ? src : copyPlugin(src, MAP);
    const copyMs = Date.now() - tCopy0;
    if (wantTextSize) textZoom.set(Number(wantTextSize));   // before the page opens: it is born at the factor, as a plugin main page is in the product
    if (textZoom.factor() !== 1) { const [cw, ch] = win.getContentSize(); win.setContentSize(Math.round(cw * textZoom.factor()), Math.round(ch * textZoom.factor())); }   // the window holds the scaled view (viewRect)
    t0 = Date.now();
    if ((await host.open(dir, viewRect(bounds))) === null) throw new Error('the map did not load');
    const tOpen = Date.now();
    let tSeen = 0;
    await waitFor('data-state ready', 15_000, async () => { const st = await mapAttr('data-state'); if (st !== null && !tSeen) tSeen = Date.now(); return st === 'ready'; }, 5)
      .catch(async e => { throw new Error(`${(e as Error).message} (state ${await mapAttr('data-state')}, error ${await mapAttr('data-error')})`); });
    coldMs = Date.now() - t0;
    const nav = await host.evalIn(MAP, `(() => { const n = performance.getEntriesByType('navigation')[0];
      return { origin: performance.timeOrigin, req: n ? n.requestStart : NaN, html: n ? n.responseEnd : NaN, dcl: n ? n.domContentLoadedEventEnd : NaN, load: n ? n.loadEventEnd : NaN }; })()`) as Record<string, number>;
    const at = (ms: number): number => Math.round(nav.origin + ms - t0);   // a page time as ms since t0 (both clocks are the wall clock)
    console.log(`INFO MPL-start-stages copy ${copyMs} ms before t0; ms since t0: host.open ${tOpen - t0}, navigation ${at(0)}, request ${at(nav.req)}, html ${at(nav.html)}, dcl ${at(nav.dcl)}, load ${at(nav.load)}, first answer ${tSeen - t0}, ready ${coldMs}`);
    if (wantDpr) {   // --force-device-scale-factor=<n>: a platform that ignores it would run the dpr 1 suite under the wrong name
      const got = await host.evalIn(MAP, `devicePixelRatio`) as number;
      const want = wantDpr * textZoom.factor();
      const zoomed = textZoom.factor();
      // With a text size: a page at the OS scale alone means the plugin page did not zoom (FAIL); any other dpr (e.g. the zoom factor alone) means the OS scale flag was ignored here (SKIP).
      if (Math.abs(got - want) > 1e-3 && wantTextSize && zoomed !== 1 && Math.abs(got - wantDpr) < 1e-3) throw new Error(`the plugin page is at dpr ${got}, expected ${want} (--force-device-scale-factor=${wantDpr} x text size ${wantTextSize}): the page did not follow the text size`);
      if (Math.abs(got - want) > 1e-3) { console.log(`SKIP map-plugin-dpr${want}${wantTextSize ? `-text${wantTextSize}` : ''}: the page is at dpr ${got}, --force-device-scale-factor=${wantDpr}${wantTextSize ? ` with text size ${wantTextSize}` : ''} did not give ${want} here`); done(true); await new Promise<void>(() => undefined); }
    }
    const expectDpr = Number(process.argv.find(a => a.startsWith('--expect-dpr='))?.split('=')[1] ?? 0);   // scripts/kwin-wayland.sh: the compositor's scale must reach the page
    if (expectDpr) { const got = await host.evalIn(MAP, `devicePixelRatio`) as number; expect(Math.abs(got - expectDpr) < 1e-3, `the page is at dpr ${got}, the compositor scale is ${expectDpr}`); }
    const [s, d, p] = [await mapAttr('data-systems'), await mapAttr('data-drawn'), await mapAttr('data-pack')];
    const packBuild = (JSON.parse(fs.readFileSync(path.join(packDir, 'manifest.json'), 'utf8')) as { version: string }).version;
    expect(s === '5485' && d === '5228' && p === packBuild, `systems ${s}, drawn ${d}, pack ${p}`);
    // The client comes up after the map.
    if ((await host.open(copyPlugin(sharedPlugin(CLIENT), CLIENT), bounds)) === null) throw new Error('the client did not load');
    await waitFor('the client page', 15_000, () => host.isReady(CLIENT));
    return `systems ${s} drawn ${d}`;
  });
  // A time budget needs a quiet machine: MPL-start-budget and MPL-busy-layer's frame p95 are judged on the perf tier's runs (dpr above 1, as MPL-areas-rebuild-ms);
  // in the gate, which runs beside other shards, the figure is only logged.
  check('MPL-start-budget', async () => {
    const dpr = await js<number>(`devicePixelRatio`);
    if (dpr > 1) expect(coldMs <= COLD_START_BUDGET_MS, `cold open to ready took ${coldMs} ms, budget ${COLD_START_BUDGET_MS}`);
    return `${coldMs} ms of ${COLD_START_BUDGET_MS}${dpr > 1 ? '' : ' (no budget at dpr 1)'}`;
  });
  check('MPL-client-no-data', async () => {
    const t = await host.evalIn(CLIENT, `typeof eveCyno.data`);
    expect(t === 'undefined', `typeof eveCyno.data is ${String(t)}`);
    return 'undefined';
  });
  check('MPL-client-system', async () => {
    const r = await okCall('system', { name: 'Jita' });
    expect(r.id === JITA && r.security === 0.9 && r.band === 'high' && r.regionName === 'The Forge', `id ${r.id}, security ${r.security}, band ${r.band}, region ${r.regionName}`);
    return `id ${r.id}`;
  });
  check('MPL-client-route', async () => {
    const fast = await okCall('route', { from: 'Jita', to: 'Amarr', type: 'gate', mode: 'fastest' });
    expect(fast.found === true && fast.jumps === 11, `fastest found ${fast.found}, ${fast.jumps} jumps`);
    const safe = await okCall('route', { from: 'Jita', to: 'Amarr', type: 'gate', mode: 'safest' });
    const bands = new Set((safe.legs as { band: string }[]).map(l => l.band));
    expect(safe.found === true && safe.jumps === 34 && bands.size === 1 && bands.has('high'), `safest found ${safe.found}, ${safe.jumps} jumps, bands ${[...bands]}`);
    return `fastest ${fast.jumps}, safest ${safe.jumps}`;
  });
  check('MPL-client-within', async () => {
    const r = await okCall('systemsWithin', { id: JITA, jumps: 1 });
    expect(r.systems.length === 8, `${r.systems.length} systems`);
    return `${r.systems.length} systems`;
  });
  check('MPL-client-setlayer', async () => {
    const mk = (id: string, system: number) => ({ id, system, kind: 'report' });
    const r = await okCall('setLayer', { layerId: 'a', label: 'A', markers: [mk('m1', JITA), mk('m2', THERA), mk('m3', POCHVEN)] });
    const codes = (r.skipped as { code: string }[]).map(s => s.code).sort().join(',');
    expect(r.accepted.markers === 1 && codes === 'not_drawn,unknown_system', `accepted ${r.accepted.markers}, skipped ${codes}`);
    await waitFor('data-markers 1', 2000, async () => (await mapAttr('data-markers')) === '1');
    return `accepted 1, skipped ${codes}`;
  });
  check('MPL-no-readback', async () => {
    const r = await call('getLayer', {});
    expect(r.err === 'not_found', `getLayer answered ${r.err ?? 'a result'}`);
    return 'not_found';
  });
  let epoch = '';
  check('MPL-epoch-stable', async () => {
    const a = await okCall('system', { id: JITA }), b = await okCall('systemsWithin', { id: JITA, jumps: 0 });
    expect(typeof a.epoch === 'string' && a.epoch.length > 0 && a.epoch === b.epoch, 'two calls, two epochs');
    expect(a.epoch === await mapAttr('data-epoch'), 'the page epoch differs from the call epoch');
    epoch = a.epoch;
    return 'one epoch';
  });
  check('MPL-expiry', async () => {
    // Same layer id: the layer is replaced, so the one marker is the expiring one.
    const at = Date.now() + 1500;
    await okCall('setLayer', { layerId: 'a', label: 'A', markers: [{ id: 'm9', system: JITA, kind: 'ping', expiresAt: at }] });
    expect((await mapAttr('data-markers')) === '1', 'the marker is not live');
    await waitFor('data-markers 0', 3000, async () => (await mapAttr('data-markers')) === '0', 50);
    return 'dropped';
  });
  check('MPL-epoch-restart', async () => {
    await okCall('setLayer', { layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report' }] });
    expect((await mapAttr('data-markers')) === '1', 'the marker is not live');
    void host.evalIn(MAP, `location.reload()`).catch(() => undefined);
    await waitFor('the reloaded map', 15_000, async () => { const e = await mapAttr('data-epoch'); return (await mapAttr('data-state')) === 'ready' && !!e && e !== epoch; });
    const r = await okCall('system', { id: JITA });
    expect(r.epoch !== epoch && r.epoch === await mapAttr('data-epoch'), 'the epoch did not change');
    expect((await mapAttr('data-markers')) === '0', 'markers survived the restart');
    return 'new epoch, markers 0';
  });

  // ---- the canvas: pixels, tabs, hover card, resize, distance, theme ----------------------------------------------------------------------------------
  const js = <T>(code: string): Promise<T> => host.evalIn(MAP, code) as Promise<T>;
  const click = (hook: string): Promise<unknown> => js(`document.querySelector('[data-t="${hook}"]').click()`);
  const attr = async (hook: string, name: string): Promise<string | null> => js<string | null>(`document.querySelector('[data-t="${hook}"]').getAttribute('${name}')`);
  const canvasRect = (): Promise<{ left: number; top: number; width: number; height: number; backing: number; backingH: number; dpr: number; view: number }> =>
    js(`(() => { const c = document.querySelector('[data-t="canvas"]'), r = c.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height, backing: c.width, backingH: c.height, dpr: devicePixelRatio, view: innerWidth }; })()`);
  // The pack decoded by the plugin's own (built) decoder: where a system sits on the canvas is camera x position, so the check needs the positions.
  type Uni = { ids: ArrayLike<number>; x2: Float64Array; y2: Float64Array; byId: Map<number, number>; drawn: Uint8Array; names: string[]; regions: Map<number, { name: string; systems: number[]; drawn: boolean }> };
  type Scene = { nodes: Int32Array; edges: Int32Array; stubs: Int32Array; medianNN: number; bounds: { minX: number; minY: number; maxX: number; maxY: number } };
  let uni: Uni | null = null;
  /** An ES module of the built plugin (the host imports it the way the page does). */
  // A packaged build's plugin folder may sit under a package.json of type commonjs (win-unpacked inside the repo): Node then refuses its ES modules, so those are imported from a copy with its own `type: module`.
  let modRoot = src;
  const plugMod = <T>(rel: string): Promise<T> => {
    if (packaged && modRoot === src) {
      modRoot = path.join(mkTemp('evecyno-plugin-'), MAP);
      fs.cpSync(src, modRoot, { recursive: true });
      fs.writeFileSync(path.join(modRoot, 'package.json'), '{"type":"module"}');
    }
    return (new Function('u', 'return import(u)') as (u: string) => Promise<T>)(pathToFileURL(path.join(modRoot, rel)).href);
  };
  const universe = async (): Promise<Uni> => {
    if (uni) return uni;
    const mod = await plugMod<{ decodePack(b: Uint8Array, v: string): Uni }>('data/pack.js');
    uni = mod.decodePack(fs.readFileSync(path.join(packDir, 'universe.json')), 'test');
    return uni;
  };
  /** Where system `id` is in the plugin view (css px), from the canvas's own data-camera. */
  const screenOf = async (id: number): Promise<{ x: number; y: number }> => {
    const u = await universe(), i = u.byId.get(id)!;
    const cam = (await attr('canvas', 'data-camera'))!.split(' ').map(Number), r = await canvasRect();
    return { x: Math.round(r.left + u.x2[i] * cam[0] + cam[1]), y: Math.round(r.top - u.y2[i] * cam[0] + cam[2]) };
  };
  /** Pixels of the canvas (or of `box`, css px of the view) in the colour of token `tok`, from a real capture. */
  const colourHits = async (tok: string, box?: { x0: number; y0: number; x1: number; y1: number }): Promise<number> => {
    const want = rgbOf(await token(tok)), ground = rgbOf(await token('--map-ground')), img = await captureView(), r = await canvasRect(), f = img.getSize().width / r.view, { width, height } = img.getSize(), bmp = img.toBitmap();
    let n = 0;
    const [xa, xb, ya, yb] = box ? [box.x0 * f, box.x1 * f, box.y0 * f, box.y1 * f] : [r.left * f, (r.left + r.width) * f, r.top * f, (r.top + r.height) * f];
    for (let y = Math.max(0, Math.floor(ya)); y < Math.min(height, Math.ceil(yb)); y++) for (let x = Math.max(0, Math.floor(xa)); x < Math.min(width, Math.ceil(xb)); x++) {
      const o = (y * width + x) * 4, t = tint([bmp[o + 2], bmp[o + 1], bmp[o]], want, ground);
      if (t.t >= 0.6 && t.resid <= 40) n++;
    }
    return n;
  };
  // sendInputEvent places a mouse event in the view's DIP, and Chromium's page zoom (the text size: the view's zoom factor f) divides it into the page's css px:
  // at f 1.5 an event at x 300 reads clientX 200 and a wheel deltaY of 600 reads 400 (Electron 44, at OS scale 1 and 2, 2026-11-20). Every point and delta of this
  // suite is css px of the page, so it goes out times f; at text size 100 % (f 1) nothing changes. The map reads clientX/Y and deltaY only.
  const inView = <E extends Electron.MouseInputEvent>(ev: E): E => {
    const f = host.viewOf(MAP)!.webContents.getZoomFactor();
    if (f === 1) return ev;
    const o = { ...ev } as unknown as Record<string, unknown>;
    for (const k of ['x', 'y', 'globalX', 'globalY', 'deltaX', 'deltaY']) if (typeof o[k] === 'number') o[k] = (o[k] as number) * f;
    return o as E;
  };
  const mapInput = (ev: Electron.MouseInputEvent): void => host.inputIn(MAP, inView(ev));
  const wheel = (p: { x: number; y: number }, deltaY: number): void => host.viewOf(MAP)!.webContents.sendInputEvent(inView({ type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY, wheelTicksY: Math.sign(deltaY) }));
  const move = (p: { x: number; y: number }): void => {
    const wc = host.viewOf(MAP)!.webContents;
    if (!wc.isFocused()) wc.focus();
    wc.sendInputEvent(inView({ type: 'mouseMove', x: p.x, y: p.y, globalX: p.x, globalY: p.y, movementX: 1, movementY: 1 }));
  };
  const cardText = (): Promise<string | null> => js<string | null>(`(() => { const c = document.querySelector('[data-t="card"]'); return c.hidden ? null : c.textContent; })()`);
  // The share of canvas pixels that are not the ground colour, from a real capture of the view; MPL_PNG_DIR (a directory the person running it names) also gets the PNG.
  // capturePage can answer UnknownVizError while a surface is being re-created (after a resize or a theme change): a few tries.
  const captureView = async (): Promise<Electron.NativeImage> => {
    let last: unknown;
    for (let i = 0; i < 20; i++) {
      try { const img = await host.viewOf(MAP)!.webContents.capturePage(); if (!img.isEmpty()) return img; last = new Error('empty capture'); } catch (e) { last = e; }
      await sleep(100);
    }
    throw last;
  };
  const inked = async (ground: readonly number[], png?: string): Promise<number> => {
    const img = await captureView();
    const r = await canvasRect(), f = img.getSize().width / r.view;
    if (png && process.env.MPL_PNG_DIR) fs.writeFileSync(path.join(process.env.MPL_PNG_DIR, `${png}.png`), img.toPNG());
    const { width, height } = img.getSize(), bmp = img.toBitmap();   // BGRA
    const x0 = Math.floor(r.left * f), x1 = Math.min(width, Math.ceil((r.left + r.width) * f)), y0 = Math.floor(r.top * f), y1 = Math.min(height, Math.ceil((r.top + r.height) * f));
    let n = 0, total = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const o = (y * width + x) * 4; total++;
      if (bmp[o + 2] !== ground[0] || bmp[o + 1] !== ground[1] || bmp[o] !== ground[2]) n++;
    }
    return total ? n / total : 0;
  };
  const rebuilds = async (): Promise<{ n: number; ms: number }> => { const v = (await attr('canvas', 'data-rebuild')) ?? '0 0'; const [n, ms] = v.split(' ').map(Number); return { n, ms }; };
  // A pixel reader over one real capture: css coordinates of the view in, [r, g, b] out. `tint` says how much of the colour `want` a pixel holds over the ground
  // (t, 1 = the full colour) and how far its remainder is from that colour's direction (resid): an anti-aliased 1 px line holds a part of its colour, never another's.
  type Snap = { f: number; at(x: number, y: number): number[] };
  const snap = async (): Promise<Snap> => {
    const img = await captureView(), f = img.getSize().width / (await canvasRect()).view, { width, height } = img.getSize(), bmp = img.toBitmap();
    return { f, at: (x, y) => { const px = Math.min(width - 1, Math.max(0, Math.round(x * f))), py = Math.min(height - 1, Math.max(0, Math.round(y * f))), o = (py * width + px) * 4; return [bmp[o + 2], bmp[o + 1], bmp[o]]; } };
  };
  const rgbOf = (hex: string): number[] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const tint = (p: number[], want: number[], ground: readonly number[]): { t: number; resid: number } => {
    const w = want.map((v, i) => v - ground[i]), v = p.map((x, i) => x - ground[i]), n = w.reduce((a, x) => a + x * x, 0), t = v.reduce((a, x, i) => a + x * w[i], 0) / n;
    return { t, resid: Math.hypot(...v.map((x, i) => x - t * w[i])) };
  };
  /** Whether the 3 x 3 device pixels around a view point hold a pixel of at least `tmin` of colour `want`, and no other colour (resid <= 40). */
  const hasTint = (s: Snap, x: number, y: number, want: number[], ground: readonly number[], tmin = 0.35): boolean => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const { t, resid } = tint(s.at(x + dx / s.f, y + dy / s.f), want, ground); if (t >= tmin && resid <= 40) return true; }
    return false;
  };
  const token = (name: string): Promise<string> => js<string>(`getComputedStyle(document.querySelector('[data-t="canvas"]')).getPropertyValue('${name}').trim()`);
  /** A view point of system index `i`, from the canvas's own camera. */
  const place = async (u: Uni, i: number): Promise<{ x: number; y: number }> => {
    const cam = (await attr('canvas', 'data-camera'))!.split(' ').map(Number), r = await canvasRect();
    return { x: r.left + u.x2[i] * cam[0] + cam[1], y: r.top - u.y2[i] * cam[0] + cam[2] };
  };
  /** The page re-reads the canvas tokens on a theme event: override some on the canvas (null removes), tell the page, wait for the rebuild. */
  let themeSeq = 0;
  const restyleWith = async (tokens: Record<string, string | null>): Promise<void> => {
    const n0 = (await rebuilds()).n;
    await js(`(() => { const c = document.querySelector('[data-t="canvas"]'); for (const [k, v] of Object.entries(${JSON.stringify(tokens)})) { if (v === null) c.style.removeProperty(k); else c.style.setProperty(k, v); } })()`);
    const tag = `Cyno ${++themeSeq}`;   // the host does not resend an identical theme to a page: the name differs each time
    host.themeFor = () => ({ ...theme('dark'), name: tag });
    host.broadcast('theme.changed', id => host.themeOf(id));
    await waitFor(`the restyle rebuild (${JSON.stringify(tokens)})`, 3000, async () => (await rebuilds()).n > n0, 20)
      .catch(async e => { throw new Error(`${(e as Error).message} (visibility ${await js<string>('document.visibilityState')}, rebuild ${await attr('canvas', 'data-rebuild')} was ${n0}, frame ${await attr('canvas', 'data-frame')}, stub ${await token('--map-stub')}, inline ${await js<string>(`document.querySelector('[data-t="canvas"]').getAttribute('style')`)})`); });
    await sleep(250);
  };

  check('MPL-canvas-drawn', async () => {
    host.viewOf(CLIENT)!.setVisible(false);   // the client's view sits over the map's in this window; it is done, and mouse input must reach the map
    await waitFor('the universe scene', 5000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    let share = 0;
    await waitFor('pixels that are not the ground', 5000, async () => (share = await inked(GROUND.dark, 'universe')) > 0.02, 100);
    expect(share < 0.5, `the ground is only ${((1 - share) * 100).toFixed(1)} % of the canvas: the map is not mostly empty space`);
    return `${(share * 100).toFixed(1)} % of the canvas, nodes 5228`;
  });
  check('MPL-tabs-region', async () => {
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    const n = await js<number>(`document.querySelectorAll('[data-t="region-item"]').length`);
    expect(n >= 60 && n <= 70, `${n} region items`);
    await js(`[...document.querySelectorAll('[data-t="region-item"]')].find(b => b.querySelector('b').textContent === 'Fountain').click()`);
    await waitFor('the region view', 3000, async () => (await attr('map', 'data-view')) === 'region' && (await attr('map', 'data-nodes')) === '115');
    expect((await attr('tab-region', 'aria-selected')) === 'true' && (await js<string>(`document.querySelector('[data-t="tab-region"]').textContent`)) === 'Fountain', 'the fourth tab is not Fountain');
    return `${n} regions, Fountain 115 nodes`;
  });
  check('MPL-region-look', async () => {
    // The region view of The Forge (Fountain has 4 stubs, The Forge 19), at fit: ground share, a stub (STUB_LEN 24, dashed, --map-stub) leaving each outside gate, the gate line at gate midpoints,
    // and the names past label-min. The stub and gate tokens are overridden with vivid colours for the probes (the canvas re-reads them on a theme event), so the
    // colour a pixel holds names the token that drew it; the real colours are checked afterwards for ink only. Every probe has a control that must come out empty.
    const u = await universe();
    const V = await plugMod<{ regionScene(u: Uni, id: number): Scene }>('render/views.js');
    const D = await plugMod<{ STUB_LEN: number }>('render/draw.js');
    const L = await plugMod<{ LABEL_MIN_PX: number }>('render/lod.js');
    const C = await plugMod<{ fit(b: Scene['bounds'], w: number, h: number, dpr: number): { scale: number }; toScreen(c: unknown, x: number, y: number): [number, number] }>('render/camera.js');
    const rid = [...u.regions].find(([, r]) => r.name === 'The Forge')![0], scene = V.regionScene(u, rid);
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    await js(`[...document.querySelectorAll('[data-t="region-item"]')].find(b => b.querySelector('b').textContent === 'The Forge').click()`);
    await waitFor('the region view', 3000, async () => (await attr('map', 'data-view')) === 'region' && (await attr('map', 'data-nodes')) === String(scene.nodes.length));
    await sleep(400);
    const share = await inked(GROUND.dark, 'region-forge');
    expect(share > 0.02 && share < 0.5, `the Forge view is ${(share * 100).toFixed(1)} % drawn: want more than 2 % and less than 50 %`);
    const rect = await canvasRect(), inside = (p: { x: number; y: number }, m: number): boolean => p.x > rect.left + m && p.y > rect.top + m && p.x < rect.left + rect.width - m && p.y < rect.top + rect.height - m;
    expect(D.STUB_LEN === 24, `STUB_LEN is ${D.STUB_LEN}: the owner's stub (2026-11-02, after the Rift map) runs 24 px to its end dot`);
    // The region link labels are buttons over the canvas: a probe point under one sees the label, not the canvas. A stub a label names is drawn by the overlay and
    // may run longer than STUB_LEN (to its label).
    const labelRects = async (): Promise<{ x: number; y: number; w: number; h: number; gate: string }[]> => js(`[...document.querySelectorAll('.map-stage .map-lk')].filter(n => !n.hidden).map(n => { const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, gate: n.dataset.gate || '' }; })`);
    let labels0 = await labelRects();
    const underLabel = (x: number, y: number, m = 3): boolean => labels0.some(r => x > r.x - m && x < r.x + r.w + m && y > r.y - m && y < r.y + r.h + m);
    const boxUnderLabel = (x: number, y: number, w: number, h: number): boolean => labels0.some(r => x < r.x + r.w + 2 && r.x - 2 < x + w && y < r.y + r.h + 2 && r.y - 2 < y + h);
    const linkedGate = (a: number, b: number): boolean => labels0.some(r => r.gate === `${u.ids[a]}-${u.ids[b]}`);
    expect(labels0.length >= 3, `only ${labels0.length} region link labels over The Forge`);
    const STUB = '#ff00ff', GATE = '#00ff00';
    await restyleWith({ '--map-stub': STUB, '--map-gate': GATE });
    expect((await token('--map-stub')) === STUB, 'the stub token override did not reach the canvas');
    const s = await snap(), want = { stub: rgbOf(STUB), gate: rgbOf(GATE) };
    // Stubs: every css px from 4 to 21 along the stub (dashed 4/3 from the dot's edge: most of them are ink); the control is points 7 px to the side of the stub.
    let stubs = 0, stubsDrawn = 0, ctlStubs = 0, ctlHits = 0;
    // Every stub segment of the scene on the view (the control must stay clear of all of them: several stubs leave one node).
    const segs: number[][] = [];
    for (let k = 0; k < scene.stubs.length; k += 2) {
      const a = await place(u, scene.stubs[k]), b = await place(u, scene.stubs[k + 1]), d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d > 0) segs.push([a.x, a.y, a.x + (b.x - a.x) / d * D.STUB_LEN, a.y + (b.y - a.y) / d * D.STUB_LEN]);
    }
    const clearOfStubs = (x: number, y: number): boolean => segs.every(([x1, y1, x2, y2]) => {
      const dx = x2 - x1, dy = y2 - y1, t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)) > 5;
    });
    for (let k = 0; k < scene.stubs.length; k += 2) {
      const a = await place(u, scene.stubs[k]), b = await place(u, scene.stubs[k + 1]);
      if (!inside(a, 22)) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (!(d > 20)) continue;
      const ux = (b.x - a.x) / d, uy = (b.y - a.y) / d;
      let along = 0, tried = 0, side = 0;
      for (let r = 4; r <= 21; r++) { const x = a.x + ux * r, y = a.y + uy * r; if (underLabel(x, y)) continue; tried++; if (hasTint(s, x, y, want.stub, GROUND.dark)) along++; }
      if (tried < 9) continue;   // a label of another link stands on this stub
      stubs++;
      for (const r of [6, 10, 14, 18]) {
        for (const sg of [-7, 7]) { const x = a.x + ux * r - uy * sg, y = a.y + uy * r + ux * sg; if (clearOfStubs(x, y) && !underLabel(x, y) && hasTint(s, x, y, want.stub, GROUND.dark)) side++; }
      }
      if (along / tried >= 0.5) stubsDrawn++;
      ctlStubs++; if (side >= 1) ctlHits++;
      // Beyond the end dot a canvas stub ends: no stub colour 32 px out along the same line (the gate to the neighbour is not a stub). A linked stub runs on to its label.
      const far = { x: a.x + ux * (D.STUB_LEN + 8), y: a.y + uy * (D.STUB_LEN + 8) };
      if (!linkedGate(scene.stubs[k], scene.stubs[k + 1]) && inside(far, 3) && clearOfStubs(far.x, far.y) && !underLabel(far.x, far.y) && hasTint(s, far.x, far.y, want.stub, GROUND.dark, 0.5)) ctlHits++;
    }
    expect(stubs >= 8, `only ${stubs} stubs in view`);
    expect(stubsDrawn / stubs >= 0.9, `${stubsDrawn} of ${stubs} stubs show the --map-stub colour along most of their length`);
    expect(ctlHits / ctlStubs <= 0.1, `the control found the stub colour off the stubs ${ctlHits} times in ${ctlStubs}: the probe also hits a blank canvas`);
    // Gates: the midpoint of every long enough gate with both ends in view; the control is 6 px to the side of the midpoint.
    let gates = 0, gatesDrawn = 0, ctlGates = 0;
    for (let k = 0; k < scene.edges.length; k += 2) {
      const a = await place(u, scene.edges[k]), b = await place(u, scene.edges[k + 1]);
      if (!inside(a, 20) || !inside(b, 20)) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d < 24) continue;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, ux = (b.x - a.x) / d, uy = (b.y - a.y) / d;
      if (underLabel(mx, my, 8)) continue;   // a link label stands on it
      gates++;
      if (hasTint(s, mx, my, want.gate, GROUND.dark)) gatesDrawn++;
      if (hasTint(s, mx - uy * 6, my + ux * 6, want.gate, GROUND.dark) && hasTint(s, mx + uy * 6, my - ux * 6, want.gate, GROUND.dark)) ctlGates++;
    }
    expect(gates >= 20, `only ${gates} gates long enough to probe`);
    expect(gatesDrawn / gates >= 0.95, `${gatesDrawn} of ${gates} gate midpoints show the --map-gate colour`);
    expect(ctlGates / gates <= 0.05, `the gate control hit ${ctlGates} of ${gates} times beside the gates`);
    await restyleWith({ '--map-stub': null, '--map-gate': null });
    expect((await token('--map-stub')) !== STUB, 'the stub override stayed');
    // The real colours: something inks the stub line and the gate midpoints (the ground is not under them).
    const real = await snap(), ground = GROUND.dark;
    let inkedStubs = 0, tried = 0;
    for (let k = 0; k < scene.stubs.length; k += 2) {
      const a = await place(u, scene.stubs[k]), b = await place(u, scene.stubs[k + 1]);
      if (!inside(a, 22)) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (!(d > 20)) continue;
      const ux = (b.x - a.x) / d, uy = (b.y - a.y) / d, stubRgb = rgbOf(await token('--map-stub'));
      if ([5, 6, 7].some(r => underLabel(a.x + ux * r, a.y + uy * r))) continue;
      tried++;
      if ([5, 6, 7].some(r => hasTint(real, a.x + ux * r, a.y + uy * r, stubRgb, ground, 0.25))) inkedStubs++;   // the first dash
    }
    expect(tried >= 8 && inkedStubs / tried >= 0.8, `${inkedStubs} of ${tried} stubs show ink in their real colour`);
    // Labels: below label-min no name pixels beside the nodes, at 1.15 x label-min the names are there (box right of the node and 7 px below its centre line: x + node-r + 4, 11 px high).
    const medianPx = scene.medianNN * Number((await attr('canvas', 'data-camera'))!.split(' ')[0]);
    expect(medianPx < L.LABEL_MIN_PX, `the Forge view is at ${medianPx.toFixed(1)} px median neighbour distance: labels are already on at fit`);
    const widths = await js<number[]>(`(() => { const cv = document.querySelector('[data-t="canvas"]'), c = document.createElement('canvas').getContext('2d'); c.font = '11px ' + getComputedStyle(cv).getPropertyValue('--map-font-body').trim(); return ${JSON.stringify(u.names)}.map(n => c.measureText(n).width); })()`);
    const labelRgb = rgbOf(await token('--map-label'));
    const labelRate = async (sn: Snap): Promise<{ boxes: number; named: number }> => {
      let boxes = 0, named = 0;
      for (const i of scene.nodes) {
        const p = await place(u, i), w = widths[i];
        if (!inside(p, 6) || p.x + 7 + w > rect.left + rect.width - 2) continue;
        if (boxUnderLabel(p.x + 7, p.y + 3, w, 8)) continue;   // a link label (it keeps clear of drawn names; at fit no name is drawn)
        boxes++;
        let n = 0;
        for (let y = Math.round(p.y) + 3; y <= Math.round(p.y) + 11; y++) for (let x = Math.round(p.x + 7); x <= Math.round(p.x + 7 + w); x++) { const { t, resid } = tint(sn.at(x, y), labelRgb, ground); if (t >= 0.5 && resid <= 40) n++; }
        if (n >= 4) named++;
      }
      return { boxes, named };
    };
    const fitRate = await labelRate(real);
    expect(fitRate.boxes >= 20 && fitRate.named / fitRate.boxes <= 0.1, `at fit ${fitRate.named} of ${fitRate.boxes} node boxes hold label pixels: names show below label-min`);
    const fitScale = Number((await attr('canvas', 'data-camera'))!.split(' ')[0]), target = L.LABEL_MIN_PX * 1.15 / scene.medianNN;
    wheel({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, Math.log(target / fitScale) / 0.0015);
    await waitFor('the zoom past label-min', 3000, async () => Number((await attr('canvas', 'data-camera'))!.split(' ')[0]) >= target * 0.97, 50)
      .catch(async e => { throw new Error(`${(e as Error).message} (scale ${(await attr('canvas', 'data-camera'))!.split(' ')[0]}, fit ${fitScale.toFixed(4)}, target ${target.toFixed(4)}, page zoom ${host.viewOf(MAP)!.webContents.getZoomFactor()})`); });
    await sleep(500);
    labels0 = await labelRects();
    const zoomed = await snap(); await inked(GROUND.dark, 'region-zoomed');
    const on = await labelRate(zoomed);
    expect(on.boxes >= 15 && on.named / on.boxes >= 0.9, `past label-min ${on.named} of ${on.boxes} node boxes hold label pixels`);
    // Overlap: the boxes of the names at exactly label-min, every drawn region, with the page's own measureText; the design accepts 1 %.
    let labels = 0, hit = 0;
    for (const [id, r] of u.regions) {
      if (!r.drawn) continue;
      const sc = V.regionScene(u, id), c0 = C.fit(sc.bounds, 800, 600, 1), scale = L.LABEL_MIN_PX / sc.medianNN;
      const cam = { ...c0, scale, tx: 400 - (sc.bounds.minX + sc.bounds.maxX) / 2 * scale, ty: 300 + (sc.bounds.minY + sc.bounds.maxY) / 2 * scale };
      const bs: number[][] = [];
      for (const i of sc.nodes) { const [x, y] = C.toScreen(cam, u.x2[i], u.y2[i]); if (x >= -24 && y >= -24 && x <= 824 && y <= 624) bs.push([x + 7, y + 7 - 6.6, widths[i], 13.2]); }
      labels += bs.length;
      for (let a = 0; a < bs.length; a++) if (bs.some((B, b) => b !== a && bs[a][0] < B[0] + B[2] && B[0] < bs[a][0] + bs[a][2] && bs[a][1] < B[1] + B[3] && B[1] < bs[a][1] + bs[a][3])) hit++;
    }
    expect(labels > 3000, `only ${labels} labels measured`);
    expect(hit / labels <= 0.01, `${hit} of ${labels} labels overlap another at label-min (${(100 * hit / labels).toFixed(2)} %), the board accepts 1 %`);
    return `ground ${((1 - share) * 100).toFixed(0)} %, stubs ${stubsDrawn}/${stubs}, gates ${gatesDrawn}/${gates}, names ${on.named}/${on.boxes} (fit ${fitRate.named}/${fitRate.boxes}), overlap ${hit}/${labels}`;
  });
  const hoverCard = async (id: number): Promise<void> => {
    const p = await screenOf(id);
    move({ x: 2, y: 2 }); move(p);
    await waitFor('the hover card', 3000, async () => (await cardText()) !== null);
  };
  check('MPL-hover-card', async () => {
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(100);
    const p = await screenOf(JITA);
    move({ x: 2, y: 2 }); move(p);
    await waitFor('the hover card', 3000, async () => /Jita/.test((await cardText()) ?? '')).catch(async e => { throw new Error(`${(e as Error).message} (point ${p.x},${p.y}, camera ${await attr('canvas', 'data-camera')}, rect ${JSON.stringify(await canvasRect())}, card ${await cardText()})`); });
    const text = (await cardText())!;
    expect(text.includes('0.9') && text.includes('The Forge'), 'the card lacks the security or the region');
    await inked(GROUND.dark, 'hover-jita');
    return 'Jita 0.9 The Forge';
  });
  check('MPL-resize-hit', async () => {
    move({ x: 2, y: 2 });
    await waitFor('the card to go', 2000, async () => (await cardText()) === null);
    const before = (await attr('canvas', 'data-camera'))!;
    placeMap({ x: 0, y: 0, width: 900, height: 600 });
    await waitFor('the 900 px canvas', 5000, async () => (await canvasRect()).width > 850 && (await attr('canvas', 'data-camera')) !== before);
    const r = await canvasRect();
    expect(r.backing === Math.round(r.width * r.dpr) && r.backingH === Math.round(r.height * r.dpr), `backing store ${r.backing} x ${r.backingH} for ${r.width} x ${r.height} css px at dpr ${r.dpr}`);
    await sleep(150);
    const p = await screenOf(JITA);
    move(p);
    await waitFor('the hover card after the resize', 3000, async () => /Jita/.test((await cardText()) ?? ''));
    const share = await inked(GROUND.dark, 'resized-900x600');
    expect(share > 0.02, `the resized canvas is ${(share * 100).toFixed(1)} % drawn`);
    return `900 px wide, backing ${r.backing}, Jita under the cursor`;
  });
  check('MPL-dpr-change', async () => {
    // The page moves to a display with another scale while it runs: devicePixelRatio d -> 1.2 d (1 -> 1.2, 1.25 -> 1.5, 1.5 -> 1.8, 2 -> 2.4) through the DevTools protocol (Emulation.setDeviceMetricsOverride, no
    // second display needed). One rebuild, a backing store of round(css width x the new ratio), the hover still on the system under the cursor, and a drawn canvas.
    host.viewOf(CLIENT)!.setVisible(false);   // a covered page has no rendering updates, and media-query change events are delivered with them
    const r0 = await canvasRect();
    const d0 = r0.dpr, d1 = Math.round(d0 * 1.2 * 1000) / 1000, near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-3;
    const dbg = host.viewOf(MAP)!.webContents.debugger;
    dbg.attach('1.3');
    try {
      move({ x: 2, y: 2 });
      await waitFor('the card to go', 2000, async () => (await cardText()) === null);
      const n0 = (await rebuilds()).n, cam0 = (await attr('canvas', 'data-camera'))!;
      const size = await js<{ w: number; h: number }>(`({ w: innerWidth, h: innerHeight })`);
      // The override stands for the OS scale and the view's DIP size: a page zoomed by the text size (factor f) multiplies both by f, so it gets d1 / f and css x f.
      const zf = textZoom.factor();
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: Math.round(size.w * zf), height: Math.round(size.h * zf), deviceScaleFactor: d1 / zf, mobile: false });
      await waitFor(`the page at dpr ${d1}`, 3000, async () => near((await canvasRect()).dpr, d1), 20)
        .catch(async e => { throw new Error(`${(e as Error).message} (page dpr ${(await canvasRect()).dpr}, text size factor ${zf})`); });
      await waitFor(`the backing store at ${d1}`, 3000, async () => { const r = await canvasRect(); return r.backing === Math.round(r.width * r.dpr) && r.backingH === Math.round(r.height * r.dpr); }, 20)
        .catch(async e => { throw new Error(`${(e as Error).message} (${JSON.stringify(await canvasRect())})`); });
      await sleep(500);
      const r = await canvasRect(), n1 = (await rebuilds()).n;
      expect(r.backing === Math.round(r.width * r.dpr) && r.backingH === Math.round(r.height * r.dpr), `backing store ${r.backing} x ${r.backingH} for ${r.width} x ${r.height} css px at dpr ${r.dpr}`);
      expect(n1 === n0 + 1, `${n1 - n0} rebuilds for one dpr change, want 1`);
      expect((await attr('canvas', 'data-camera')) === cam0, 'the camera moved with the dpr change');
      const p = await screenOf(JITA);
      move(p);
      await waitFor(`the hover card at dpr ${d1}`, 3000, async () => /Jita/.test((await cardText()) ?? ''));
      const share = await inked(GROUND.dark, `dpr-${d1}`);
      expect(share > 0.02, `the canvas is ${(share * 100).toFixed(1)} % drawn at dpr ${d1}`);
      await dbg.sendCommand('Emulation.clearDeviceMetricsOverride');
      await waitFor(`the page back at dpr ${d0}`, 3000, async () => near((await canvasRect()).dpr, d0), 20);
      await waitFor(`the backing store at ${d0}`, 3000, async () => { const q = await canvasRect(); return q.backing === Math.round(q.width * q.dpr); }, 20);
      await sleep(300);
      move({ x: 2, y: 2 }); move(await screenOf(JITA));
      await waitFor(`the hover card back at dpr ${d0}`, 3000, async () => /Jita/.test((await cardText()) ?? ''));
      return `dpr ${d0} -> ${d1} -> ${d0}, backing ${r.backing}, 1 rebuild, ${(share * 100).toFixed(1)} % drawn`;
    } finally { try { dbg.detach(); } catch { /* already gone */ } }
  });
  check('MPL-wheel-zoom', async () => {
    const p = await screenOf(JITA), s0 = Number((await attr('canvas', 'data-camera'))!.split(' ')[0]);
    wheel(p, 240);
    await waitFor('a zoom in', 3000, async () => Number((await attr('canvas', 'data-camera'))!.split(' ')[0]) > s0 * 1.2, 50);
    const p2 = await screenOf(JITA);
    expect(Math.abs(p2.x - p.x) <= 2 && Math.abs(p2.y - p.y) <= 2, `Jita moved from ${p.x},${p.y} to ${p2.x},${p2.y}: the zoom is not around the cursor`);
    return 'zoom around the cursor';
  });
  check('MPL-rebuild-ms', async () => {
    // The cached strategy rebuilds its static layer once the zoom settles. Recorded, not tuned (the dpr 2 figure is in task-16-report.md): one dropped frame per zoom settle is the accepted cost.
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);   // a 1 px readback after each rebuild: on a software canvas the time includes the raster, on a hardware canvas a GPU flush and sync (recorded only, not judged by the frame metric)
    const p = await screenOf(JITA), samples: number[] = [];
    for (let i = 0; i < 16; i++) {
      const before = (await rebuilds()).n;
      wheel(p, i < 8 ? 120 : -120);
      await waitFor('the settle rebuild', 3000, async () => (await rebuilds()).n > before, 20);
      samples.push((await rebuilds()).ms);
    }
    samples.sort((a, b) => a - b);
    await js(`document.querySelector('[data-t="canvas"]').removeAttribute('data-probe')`);
    const r = await canvasRect(), p50 = samples[8], p95 = samples[15];
    expect(p95 < 250, `rebuild p95 ${p95} ms`);
    return `dpr ${r.dpr}, ${r.width}x${r.height} css px, rebuild p50 ${p50} ms max ${p95} ms (n ${samples.length})`;
  });
  check('MPL-areas-rebuild-ms', async () => {
    // The same settle rebuild as MPL-rebuild-ms with a full-universe heat layer: every drawn system in one system-scope area, 20 items spread over the ramp (a call holds at most 2000 ids
    // per item). The figure is always logged; the budget (p95 < 250 ms, as MPL-rebuild-ms) holds on the perf tier's runs (dpr above 1: map-plugin-dpr1.25, 1.5, 2), not in the headless gate.
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    const u = await universe(), drawnIds: number[] = [];
    for (const [id, i] of u.byId) if (u.drawn[i] === 1) drawnIds.push(id);
    drawnIds.sort((a, b) => a - b);
    const items = Array.from({ length: 20 }, (_, k) => ({ id: `h${k}`, scope: 'system', ids: drawnIds.filter((_id, n) => n % 20 === k), value: 5 * k + 1 }));
    await okCall('setLayer', { layerId: 'heatall', label: 'Heat all', areas: { legend: 'Every system', scale: 'heat', min: 0, max: 100, items } });
    await waitFor('the area layer row', 3000, async () => (await rows()).some(w => w.text.includes('Heat all')));
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
    const p = await screenOf(JITA), samples: number[] = [];
    try {
      await sleep(300);
      for (let i = 0; i < 16; i++) {
        const before = (await rebuilds()).n;
        wheel(p, i < 8 ? 120 : -120);
        await waitFor('the settle rebuild', 3000, async () => (await rebuilds()).n > before, 20);
        samples.push((await rebuilds()).ms);
      }
    } finally {
      await js(`document.querySelector('[data-t="canvas"]').removeAttribute('data-probe')`);
      await okCall('clearLayer', { layerId: 'heatall' });
    }
    samples.sort((a, b) => a - b);
    const r = await canvasRect(), p50 = samples[8], p95 = samples[15];
    if (r.dpr > 1) expect(p95 < 250, `areas rebuild p95 ${p95} ms`);
    return `dpr ${r.dpr}, ${drawnIds.length} systems shaded, MPL-areas-rebuild-ms p50 ${p50} max ${p95} (n ${samples.length}${r.dpr > 1 ? ', budget 250' : ', no budget at dpr 1'})`;
  });
  check('MPL-areas-items-256', async () => {
    // The most Intel's Roam layer sends: every drawn system shaded, spread over 256 items (the Map's cap per call), one value per item. The same settle rebuild as MPL-areas-rebuild-ms.
    // The figure is always logged; the budget (p95 < 250 ms, as MPL-rebuild-ms) holds on the perf tier's runs (dpr above 1: map-plugin-dpr1.25, 1.5, 2), not in the headless gate.
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    const u = await universe(), drawnIds: number[] = [];
    for (const [id, i] of u.byId) if (u.drawn[i] === 1) drawnIds.push(id);
    drawnIds.sort((a, b) => a - b);
    const items = Array.from({ length: 256 }, (_, k) => ({ id: `n${k}`, scope: 'system', ids: drawnIds.filter((_id, n) => n % 256 === k), value: k }));
    await okCall('setLayer', { layerId: 'heat256', label: 'Heat 256', areas: { legend: 'Roam targets: NPC kills, last ESI hour', scale: 'heat', min: 0, max: 255, items } });
    await waitFor('the area layer row', 3000, async () => (await rows()).some(w => w.text.includes('Heat 256')));
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
    const p = await screenOf(JITA), samples: number[] = [];
    try {
      await sleep(300);
      for (let i = 0; i < 16; i++) {
        const before = (await rebuilds()).n;
        wheel(p, i < 8 ? 120 : -120);
        await waitFor('the settle rebuild', 3000, async () => (await rebuilds()).n > before, 20);
        samples.push((await rebuilds()).ms);
      }
    } finally {
      await js(`document.querySelector('[data-t="canvas"]').removeAttribute('data-probe')`);
      await okCall('clearLayer', { layerId: 'heat256' });
    }
    samples.sort((a, b) => a - b);
    const r = await canvasRect(), p50 = samples[8], p95 = samples[15];
    if (r.dpr > 1) expect(p95 < 250, `areas rebuild p95 ${p95} ms`);
    return `dpr ${r.dpr}, ${drawnIds.length} systems shaded over 256 items, MPL-areas-items-256 p50 ${p50} max ${p95} (n ${samples.length}${r.dpr > 1 ? ', budget 250' : ', no budget at dpr 1'})`;
  });
  check('MPL-frame-budget', async () => {
    // FRAME_BUDGET_MS (16) is the draw WORK time of one frame (blit + overlay), not an rAF interval, and is the budget on every machine. Which data-frame figure is judged follows the canvas (frameBudgetMetric): the recording work without the probe's readback on a hardware canvas (the 1 px getImageData there is a GPU flush and sync, pipeline latency; real frames run it asynchronously), the whole figure on a software canvas (the readback forces the raster, which is main-thread work). Rebuild frames are excluded:
    // MPL-rebuild-ms records those. Frames come from the hover ring moving over the canvas.
    let motionNote = '';
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    const FRAME_BUDGET_MS = (await (new Function('u', 'return import(u)') as (u: string) => Promise<{ FRAME_BUDGET_MS: number }>)(pathToFileURL(path.join(src, 'render', 'engine.js')).href)).FRAME_BUDGET_MS;
    // A consumer layer of hostile markers over the drawn systems: the budget has to hold with the ship symbols, the counts and the rings drawn too.
    const u = await universe(), drawnIds: number[] = [];
    for (const [id, i] of u.byId) if (u.drawn[i] === 1) drawnIds.push(id);
    drawnIds.sort((a, b) => a - b);
    const t0 = Date.now();
    const hostile = Array.from({ length: 150 }, (_, k) => ({ id: `fb${k}`, system: drawnIds[(k * Math.floor(drawnIds.length / 150)) % drawnIds.length], kind: k % 3 ? 'hostile' : 'ping', count: 3 + (k % 6), ...(k % 3 ? { ships: [{ class: 'dreadnought', count: 1 }, { class: 'cruiser', count: 1 }, { class: 'frigate', count: 1 }] } : {}), at: t0, expiresAt: t0 + 300_000 }));
    hostile.push({ id: 'fbj', system: JITA, kind: 'hostile', count: 4, at: t0, expiresAt: t0 + 300_000 });
    await okCall('setLayer', { layerId: 'fb', label: 'Frame budget', markers: hostile });
    await waitFor('the hostile markers drawn', 3000, async () => Number(await mapAttr('data-markers')) >= 150);
    // Intel's Roam heat on as well: every drawn system shaded over 256 area items (the most a call takes).
    try {
      await okCall('setLayer', { layerId: 'fbheat', label: 'Frame budget heat', areas: { legend: 'Roam targets: NPC kills, last ESI hour', scale: 'heat', min: 0, max: 255, items: Array.from({ length: 256 }, (_, k) => ({ id: `n${k}`, scope: 'system', ids: drawnIds.filter((_id, n) => n % 256 === k), value: k })) } });
      await waitFor('the heat layer row', 3000, async () => (await rows()).some(w => w.text.includes('Frame budget heat')));
      // The camera and layer fade at Full over the same hostile scene: the frames of one ease, one cross-fade and one layer fade against the same 16 ms draw-work budget. Time-bounded: each run must
      // draw the frame floor for its duration (max(2, ceil(ms / 80))); the p95 is the nearest rank of its own frames.
      const motionFrames = await motionFrameSamples();
      const q = (xs: number[], f: number): number => { const v = [...xs].sort((x, y) => x - y); return v[Math.min(v.length - 1, Math.ceil(v.length * f) - 1)] ?? 0; };
      const r1 = (x: number): string => x.toFixed(1);
      const pageDpr = await js<number>(`devicePixelRatio`);
      expect(METRIC !== null && typeof pageDpr === 'number' && Number.isFinite(pageDpr) && pageDpr > 0, `the frame metric's inputs are not usable: ${metricIn}, dpr ${JSON.stringify(pageDpr)}`);
      const metric = METRIC!, metricIn2 = `metric ${metric} (${metricIn}, dpr ${pageDpr}), budget ${FRAME_BUDGET_MS}`;
      const motionBudget = motionFrameBudgetMs(FRAME_BUDGET_MS, pageDpr, metric), motionIn = `metric ${metric} (${metricIn}, dpr ${pageDpr}), budget ${motionBudget}`;
      for (const [what, m] of Object.entries(motionFrames)) {
        expect(m.runs.every(n => n >= floorFrames(m.ms)), `the ${what} drew ${m.runs.join('+')} frames over its runs, floor ${floorFrames(m.ms)} each`);
        // The budget is FRAME_BUDGET_MS up to a page dpr of 2.5 and, at metric `work` only, HIGH_DPR_MOTION_BUDGET_MS (20) above it: the probe's readback puts the canvas on the CPU and every fade frame then reads its GPU start bitmap back,
        // a wait that at dpr 3 can fall in the recording (measurements in testmode-helpers.ts). Hardware canvas: `work` (field 2 minus field 4, recording without the probe's GPU flush and sync). Software canvas: `frames` (field 2, the readback included: the raster is main-thread work).
        const judged = m.frames.map((ms, i) => judgedMs(metric, ms, m.readback[i]));
        expect(motionWithinBudget(p95Of(judged), FRAME_BUDGET_MS, pageDpr, metric), `the ${what}: ${metric} p95 ${r1(p95Of(judged))} ms, max ${r1(Math.max(...judged))}, ${motionIn} (n ${m.n}; whole figure p95 ${r1(p95Of(m.frames))} ms, recording without the readback p95 ${r1(p95Of(m.work))} ms, readback p95 ${r1(p95Of(m.readback))} ms)`);
      }
      motionNote = Object.entries(motionFrames).map(([w, m]) => { const judged = m.frames.map((ms, i) => judgedMs(metric, ms, m.readback[i])); return `${w} n ${m.n} ${metric} p50 ${r1(q(judged, 0.5))} p95 ${r1(p95Of(judged))} max ${r1(Math.max(...judged))} ms (INFO: whole figure p95 ${r1(p95Of(m.frames))}, without readback p95 ${r1(p95Of(m.work))}, readback p95 ${r1(p95Of(m.readback))}; budget ${motionBudget})`; }).join(', ');
      // The largest jump bridge network (2000 bridges, JB_MAX_EDGES) is drawn with the static layer (engine rebuild), not in the frames sampled below: its cost is the
      // rebuild, measured after the frames with the network on screen. The frames still prove the network is not back on the per-frame overlay.
      const drawnIdx = drawnIds.map(id => u.byId.get(id)!), net = Array.from({ length: 2000 }, (_, k) => `${u.names[drawnIdx[(k * 2) % drawnIdx.length]]} --> ${u.names[drawnIdx[(k * 2 + 1 + 97 * (k % 50)) % drawnIdx.length]]}`);
      await host.contributions.setSettings(MAP, { jumpBridges: net.join('\n') });
      await waitFor('the 2000 bridges loaded', 5000, async () => /^(19\d\d|2000) loaded$/.test(await js<string>(`document.querySelector('[data-t="route-jb-count"]').textContent`)));
      await sleep(300);
      await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
      const p = await screenOf(JITA), samples: number[] = [];
      let seen = Number(((await attr('canvas', 'data-frame')) ?? '0 0').split(' ')[0]);
      for (let i = 0; i < 60; i++) {
        move({ x: p.x + (i % 2 ? 40 : -40), y: p.y + (i % 3) * 10 }); move({ x: p.x + (i % 5), y: p.y });   // two nodes' worth of hover change per step
        await sleep(30);
        const [n, ms, , rb] = ((await attr('canvas', 'data-frame')) ?? '0 0').split(' ').map(Number);
        if (n > seen) { seen = n; samples.push(judgedMs(metric, ms, rb)); }
      }
      const netPx = await colourHits('--map-jb');
      expect(netPx > 200, `only ${netPx} pixels in the jump bridge colour: the 2000 bridges are not on the canvas`);
      const rebuildMs: number[] = [];
      for (let i = 0; i < 8; i++) {   // the settle rebuild after a zoom redraws the static layer with the network
        const before = (await rebuilds()).n;
        wheel(p, i < 4 ? 120 : -120);
        await waitFor('the settle rebuild with the bridges', 3000, async () => (await rebuilds()).n > before, 20);
        rebuildMs.push((await rebuilds()).ms);
      }
      rebuildMs.sort((a, b) => a - b);
      const rebuildP95 = rebuildMs[rebuildMs.length - 1];
      await js(`document.querySelector('[data-t="canvas"]').removeAttribute('data-probe')`);
      // Recorded with a loose guard: the 2000 dashed arcs (the cap) cost about 200 ms (dpr 1) to 260 ms (dpr 2) per settle rebuild, against about 20 ms without; the per-frame cost they had before is gone.
      expect(rebuildP95 < 500, `rebuild with 2000 bridges: max ${rebuildP95} ms`);
      expect(samples.length >= 20, `only ${samples.length} frames sampled`);
      samples.sort((a, b) => a - b);
      const p95 = samples[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)];
      await okCall('setLayer', { layerId: 'fb', label: 'Frame budget', markers: [] });
      await host.contributions.setSettings(MAP, { jumpBridges: '' });
      expect(p95 <= FRAME_BUDGET_MS, `${metric} p95 ${p95} ms, ${metricIn2}`);
      return `with ${hostile.length} markers, a 256-item heat layer and ${net.length} bridges (${netPx} px drawn, rebuild max ${rebuildP95} ms): ${metric} p50 ${samples[samples.length >> 1]} ms p95 ${p95} ms of ${FRAME_BUDGET_MS} (n ${samples.length}); motion: ${motionNote}`;
    } finally {
      await okCall('clearLayer', { layerId: 'fbheat' });
    }
  });
  // The follow ring. This host has no signed-in character, so the ring is started the way the page starts it for a location change: the engine's `map-test-ring` event (honoured
  // only while the canvas has data-probe, like the measurement). The page reads the motion level through the theme seam (ThemeInfo.motion, driven here through the host level) and the Map's own switch.
  const frameCount = async (): Promise<number> => Number(((await attr('canvas', 'data-frame')) ?? '0').split(' ')[0]);
  const startRing = async (): Promise<void> => { const u = await universe(); await js(`document.querySelector('[data-t="canvas"]').dispatchEvent(new CustomEvent('map-test-ring', { detail: ${u.byId.get(JITA)} }))`); };
  check('MPL-follow-ring', async () => {
    await mapReady();
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
    await sleep(800);
    // The page's own rAF clock records the draw count per tick, so a ring is judged by its time span (first to last drawn frame), not by a frame count that scales with the display rate (58 frames at 119.95 Hz is the same 480 ms ring as 29 at 60 Hz).
    let spanMs = 0;
    const play = async (): Promise<number> => {
      await js(`window.__ring = { t: [], stop: false }; (function f(ts) { if (window.__ring.stop) return; window.__ring.t.push([ts, Number(document.querySelector('[data-t="canvas"]').getAttribute('data-frame')?.split(' ')[0] ?? 0)]); requestAnimationFrame(f); })(performance.now()); 0`);
      const n0 = await frameCount(); await startRing(); await sleep(1100);
      const ticks = await js<Array<[number, number]>>(`window.__ring.stop = true; window.__ring.t`);
      const drawn = ticks.filter((t, i) => i > 0 && t[1] > ticks[i - 1][1]);
      spanMs = drawn.length > 1 ? drawn[drawn.length - 1][0] - drawn[0][0] : 0;
      return (await frameCount()) - n0;
    };
    // A level change reaches the page as theme.changed, which restyles the canvas: the rebuild count moves once the page has the new level.
    const setLevelAndWait = async (level: 'full' | 'reduced'): Promise<void> => {
      const n0 = (await rebuilds()).n;
      setPluginLevel(host, () => theme('dark'), level);
      await waitFor(`the rebuild after the ${level} level`, 3000, async () => (await rebuilds()).n > n0, 20);
    };
    await setLevelAndWait('full');
    const full = await play();
    const fullSpan = spanMs;
    expect(full >= 8, `one ring drew only ${full} frames`);
    expect(fullSpan >= 300 && fullSpan <= 700, `one ring spans ${Math.round(fullSpan)} ms between its first and last drawn frame (the ring is 480 ms; a longer span is a second ring or a ring that does not end)`);
    // The host level wins over prefers-reduced-motion, so Reduced is driven through ThemeInfo.motion (as the host sends it), not through the media emulation.
    let reduced = -1, off = -1;
    try {
      await setLevelAndWait('reduced'); reduced = await play();
      expect(reduced === 0, `Reduced still drew ${reduced} frames`);
    } finally { await setLevelAndWait('full'); }
    await host.contributions.setSettings(MAP, { animateMap: false });
    try { await setLevelAndWait('full'); off = await play(); expect(off === 0, `the switch off still drew ${off} frames`); }   // the theme event after the setting change is the page's barrier: its read of the setting was asked before it
    finally { await host.contributions.setSettings(MAP, { animateMap: true }); await setLevelAndWait('full'); }
    return `one ring ${full} frames over ${Math.round(fullSpan)} ms; Reduced ${reduced}; switch off ${off}`;
  });
  const reloadMap = async (): Promise<void> => {
    const e0 = await mapAttr('data-epoch');
    void host.evalIn(MAP, `location.reload()`).catch(() => undefined);
    await waitFor('the reloaded map', 15_000, async () => { const e = await mapAttr('data-epoch'); return (await mapAttr('data-state')) === 'ready' && !!e && e !== e0; });
  };
  /** With the in-process character followed. 10 s with a location that does not change: 0 frames and 0 rebuilds; one move: one run (ease or cross-fade) and one ring, then 0 frames for 2 s. */
  const followOnPart = async (): Promise<string> => {
    follow.on = true; follow.system = JITA; follow.gets = 0;
    try {
      await reloadMap();   // the page reads the character list when it starts
      await mapReady();
      await probeOn();
      await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe-rebuild-ms', '0')`);   // set before the move it is meant for: the forced raster of the probe must not turn the ease into a fade
      await setLvl('full');
      const li = `li.map-char[data-id="${FOLLOW_ID}"]`;
      await waitFor('the followed character row', 8000, async () => js<boolean>(`!!document.querySelector('${li} .map-char-main')`), 50);
      await js(`document.querySelector('${li} .map-char-main').click()`);
      await waitFor('the follow of the character', 5000, async () => (await js<string | null>(`document.querySelector('${li}')?.getAttribute('data-follow') ?? null`)) === '1', 50);
      await waitFor('the first location answer to move the map', 8000, async () => ((await animNow())?.n ?? 0) >= 1, 50);
      await calm(900);
      const f0 = await frameCount(), r0 = (await rebuilds()).n, a0 = (await animNow())?.n ?? 0, g0 = follow.gets;
      await sleep(10_000);
      const f1 = await frameCount(), r1 = (await rebuilds()).n, a1 = (await animNow())?.n ?? 0, polls = follow.gets - g0;
      expect(polls >= 1, `the location was read ${polls} times in 10 s: the follow poll did not run, so the idle read proves nothing`);
      console.log(`INFO MPL-idle-frames follow idle: ${f1 - f0} frames in 10 s over ${polls} location reads`);
      expect(f1 === f0 && r1 === r0 && a1 === a0, `10 s with an unchanged location moved data-frame by ${f1 - f0}, the rebuild count by ${r1 - r0} and data-anim from ${a0} to ${a1} (${polls} location reads)`);
      // One move: a neighbour of Jita in the same region.
      const u = await universe(), jita = await okCall('system', { id: JITA }) as { regionName: string };
      const within = await okCall('systemsWithin', { id: JITA, jumps: 1 }) as { systems: { id: number; jumps: number }[] };
      let target = 0;
      for (const sy of within.systems) { const i = u.byId.get(sy.id); if (sy.jumps === 1 && i !== undefined && u.drawn[i] === 1 && (await okCall('system', { id: sy.id }) as { regionName: string }).regionName === jita.regionName) { target = sy.id; break; } }
      expect(target !== 0, 'Jita has no drawn neighbour in its region');
      await js(REC_INSTALL);
      follow.system = target;
      let rec = await recRead();
      await waitFor('the move of the followed character', 9000, async () => (rec = await recRead(), startOf(rec) !== null), 20);
      const first = startOf(rec)![1];
      await calm(900);
      const tStill = await js<number>(`performance.now()`);
      await sleep(2000);
      rec = await recRead();
      await js(`window.__rec.obs.disconnect(); 0`);
      const starts = rec.a.filter(([, v]) => { const a = parseAnim(v); return !!a && !a.idle; }).length, frames = rec.f.filter(([t]) => t <= tStill), after = rec.f.filter(([t]) => t > tStill).length;
      const span = frames.length > 1 ? frames[frames.length - 1][0] - frames[0][0] : 0;
      expect((first.mode === 'ease' || first.mode === 'fade') && first.kv.src === 'move', `the move is ${JSON.stringify(first)}, want an ease or a cross-fade of the camera`);
      expect(starts === 1, `${starts} runs started for one move`);
      expect(span >= 400 && span <= 1400, `the move and its ring span ${Math.round(span)} ms (an ease 240 + ring 480, a cross-fade with the ring 480): want one ring`);
      expect(after === 0, `${after} frames in the 2 s after the move and its ring`);
      return `${f1 - f0} frames, 0 runs and 0 rebuilds in 10 s idle (${polls} location reads); one move: ${first.mode} ${first.ms} ms, ring included ${Math.round(span)} ms in ${frames.length} frames, then 0 frames for 2 s`;
    } finally {
      // Leave nothing of the fake character behind: the host forgets the vault list and the window list it cached from the fakes, the page restarts without it, and the Map's saved choice of a followed
      // character (storage.json) goes, so the next check starts from a profile with no character, as every check before this one did.
      follow.on = false;
      cynod.emit('vault.changed');
      await host.os.windows.snapshot().catch(() => undefined);
      await probeOff().catch(() => undefined);
      await reloadMap().catch(() => undefined);
      fs.rmSync(path.join(app.getPath('userData'), 'plugins', MAP, 'storage.json'), { force: true });
      await mapReady().catch(() => undefined);
      await setLvl('full').catch(() => undefined);
    }
  };
  check('MPL-idle-frames', async () => {
    await mapReady();
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
    await sleep(800);
    const f0 = await frameCount();
    await startRing(); await sleep(1000);   // the ring has ended
    const played = (await frameCount()) - f0;
    expect(played >= 8, `the ring drew ${played} frames: is Jita in the scene and the level Full?`);
    const n0 = await frameCount(); await sleep(2000);
    expect((await frameCount()) === n0, `data-frame moved ${(await frameCount()) - n0} frames in the 2 s after the ring`);
    const idleS = Number(process.env.MPL_IDLE_S ?? 10);   // the perf tier (the dpr steps) sets 30: the idle Map count of the motion design
    await sleep(idleS * 1000);
    const n1 = await frameCount();
    expect(n1 === n0, `data-frame moved ${n1 - n0} frames over ${idleS + 2} s idle`);
    const followOn = await followOnPart();
    return `0 frames in 2 s after the ring and ${idleS} s idle; follow-on: ${followOn}`;
  });
  // ---- The Map's motion on the real canvas (camera, layer fade) -----------------------------------------------------------------------------
  // `data-anim` (under data-probe) names every run the engine starts: "<n> <mode> <ms> near=<0|1> zoom=<r> bridges=<0|1> rebuild=<ms> area=<device px> src=<move|scene|layer|style>", and "<n> idle" when
  // the last one ends. The checks never assume a refresh rate: a MutationObserver in the page stamps every change of data-anim and data-frame on the page's own clock (performance.now, the clock
  // of its rAF callbacks), a run is judged by the span between its first and last drawn frame and by frame floors scaled to its duration (max(2, ceil(ms / 80))) or exact zeros. A frame that
  // rebuilt the cache does not set data-frame, so the counts are the draws of the animation. Test builds run at Off and so would the first read here: every check switches the Map
  // to Full with setLvl for its samples and puts it back in a finally (this harness's base theme is Full, which is what the other checks here leave).
  type AnimLine = { n: number; idle: boolean; mode: string; ms: number; kv: Record<string, string> };
  const parseAnim = (v: string | null | undefined): AnimLine | null => {
    if (!v) return null;
    const t = v.trim().split(/\s+/), n = Number(t[0]);
    if (!Number.isFinite(n)) return null;
    if (t[1] === 'idle') return { n, idle: true, mode: 'idle', ms: 0, kv: {} };
    const kv: Record<string, string> = {};
    for (const f of t.slice(3)) { const i = f.indexOf('='); if (i > 0) kv[f.slice(0, i)] = f.slice(i + 1); }   // by field, not by one strict pattern
    return { n, idle: false, mode: t[1], ms: Number(t[2]), kv };
  };
  const animNow = async (): Promise<AnimLine | null> => parseAnim(await attr('canvas', 'data-anim'));
  type Lvl = 'full' | 'reduced' | 'off';
  const setLvl = async (level: Lvl): Promise<void> => {
    const n0 = (await rebuilds()).n;
    setPluginLevel(host, () => theme('dark'), level);
    await waitFor(`the rebuild after the ${level} level`, 3000, async () => (await rebuilds()).n > n0, 20);
    await sleep(100);
  };
  const probeOn = (): Promise<unknown> => js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
  const probeOff = (): Promise<unknown> => js(`(() => { const c = document.querySelector('[data-t="canvas"]'); c.removeAttribute('data-probe-rebuild-ms'); c.removeAttribute('data-probe'); })()`);
  const REC_INSTALL = `(() => {
    if (window.__rec && window.__rec.obs) window.__rec.obs.disconnect();
    const c = document.querySelector('[data-t="canvas"]'), R = window.__rec = { a: [], f: [], w: [], obs: null };
    window.addEventListener('wheel', () => R.w.push(performance.now()), { capture: true });
    R.obs = new MutationObserver(list => {
      const t = performance.now(), cur = { 'data-anim': c.getAttribute('data-anim'), 'data-frame': c.getAttribute('data-frame') }, by = { 'data-anim': [], 'data-frame': [] };
      for (const m of list) by[m.attributeName].push(m);
      for (const n of ['data-anim', 'data-frame']) for (let i = 0; i < by[n].length; i++) (n === 'data-anim' ? R.a : R.f).push([t, i + 1 < by[n].length ? by[n][i + 1].oldValue : cur[n]]);
    });
    R.obs.observe(c, { attributes: true, attributeFilter: ['data-anim', 'data-frame'], attributeOldValue: true });
    return 1;
  })()`;
  type Rec = { a: [number, string][]; f: [number, string][]; w?: number[] };
  const recRead = (): Promise<Rec> => js<Rec>(`({ a: window.__rec.a, f: window.__rec.f, w: window.__rec.w })`);
  const startOf = (r: Rec): [number, AnimLine] | null => { for (const [t, v] of r.a) { const a = parseAnim(v); if (a && !a.idle) return [t, a]; } return null; };
  const idleOf = (r: Rec): number | null => { for (const [t, v] of r.a) if (parseAnim(v)?.idle) return t; return null; };
  type Run = { start: AnimLine | null; starts: number; tStart: number; tIdle: number | null; nFrames: number; frameMs: number[]; readbackMs: number[]; spanMs: number; late: number; rebuilds: number; camera: string; rec: Rec; allFrames: number };
  /** One animated change: the recorder goes in, `trigger` runs, the run is awaited to its end, then the map stands `still` ms (frames after the end are counted as `late`). `none`: nothing may start. */
  const runOf = async (trigger: () => Promise<unknown>, o: { still?: number; none?: boolean; onStart?: (a: AnimLine) => void; label?: string } = {}): Promise<Run> => {
    const still = o.still ?? 1000, n0 = (await rebuilds()).n;
    await js(REC_INSTALL);
    const tPage = await js<number>(`performance.now()`);
    await trigger();
    let rec = await recRead();
    if (o.none) await sleep(Math.max(still, 700));
    else {
      await waitFor(`an animation to start${o.label ? ` (${o.label})` : ''}`, 4000, async () => (rec = await recRead(), startOf(rec) !== null), 10);
      const [, a] = startOf(rec)!;
      o.onStart?.(a);
      if (a.mode !== 'cut') await waitFor(`the ${a.mode} to end`, 4000, async () => (rec = await recRead(), idleOf(rec) !== null), 20);
      await sleep(still);
    }
    rec = await recRead();
    await js(`window.__rec.obs.disconnect(); 0`);
    const st = startOf(rec), tStart = st ? st[0] : tPage, tIdle = idleOf(rec), cut = st?.[1].mode === 'cut';
    const edge = (cut || tIdle === null ? tStart + 300 : tIdle) + 100;
    const inRun = rec.f.filter(([t]) => t <= edge), frameMs = inRun.map(([, v]) => Number(v.split(' ')[1])), readbackMs = inRun.map(([, v]) => { const x = Number(v.split(' ')[3]); return Number.isFinite(x) ? x : NaN; });   // data-frame: count, draw ms (readback included), rings, readback ms; extra fields are ignored
    const spanMs = inRun.length > 1 ? inRun[inRun.length - 1][0] - inRun[0][0] : 0;
    return { start: st ? st[1] : null, starts: rec.a.filter(([, v]) => { const a = parseAnim(v); return !!a && !a.idle; }).length, tStart, tIdle, nFrames: inRun.length, frameMs, readbackMs, spanMs, late: rec.f.length - inRun.length,
      rebuilds: (await rebuilds()).n - n0, camera: (await attr('canvas', 'data-camera')) ?? '', rec, allFrames: rec.f.length };
  };
  const floorFrames = (ms: number): number => Math.max(2, Math.ceil(ms / 80));   // Frame floor: 2 frames for 120 ms, 3 for 180 or 240 ms
  const p95Of = (xs: number[]): number => { const q = [...xs].sort((a, b) => a - b); return q[Math.min(q.length - 1, Math.ceil(q.length * 0.95) - 1)]; };
  const camNums = (c: string): number[] => c.split(' ').map(Number);
  /** The mode the rule of motion.ts (the built chooseMove, as FRAME_BUDGET_MS is imported from the built engine) gives for the inputs the engine reported, and the cap of the widened cache. */
  const expectMove = async (r: Run, level: Lvl, label: string): Promise<void> => {
    const a = r.start;
    expect(a !== null, `${label}: no run started`);
    const M = await plugMod<{ chooseMove(i: unknown): { mode: string; ms: number }; WIDE_AREA_CAP: number }>('render/motion.js'), cr = await canvasRect();
    const near = a!.kv.near === '1', normalArea = (cr.width + 128) * (cr.height + 128) * cr.dpr * cr.dpr;   // (pane + 2 x 64 px)^2 x dpr^2
    const want = M.chooseMove({ from: { scale: 1, cx: 0, cy: 0 }, to: { scale: Number(a!.kv.zoom), cx: near ? 0 : 1e9, cy: 0 }, pane: { width: cr.width, height: cr.height },
      bridgesOnScreen: a!.kv.bridges === '1', lastRebuildMs: Number(a!.kv.rebuild), sceneChanged: a!.kv.fading === '1', widenedArea: Number(a!.kv.area), widenedSide: Number(a!.kv.side ?? 0), normalArea, motion: level });
    expect(a!.mode === want.mode && a!.ms === want.ms, `${label}: data-anim says ${a!.mode} ${a!.ms}, the rule gives ${want.mode} ${want.ms} for ${JSON.stringify(a!.kv)} at ${level}`);
    if (a!.mode === 'ease') expect(Number(a!.kv.area) <= M.WIDE_AREA_CAP * normalArea, `${label}: the widened cache is ${a!.kv.area} device px, the cap is ${M.WIDE_AREA_CAP} x ${Math.round(normalArea)}`);
  };
  /** A search pick of a system by its exact name (the first row must be that name). `seam`: data-probe-rebuild-ms for this pick, set before it (null removes it). */
  const searchPick = async (name: string, seam: string | null = '0'): Promise<void> => {
    await js(`(() => { const c = document.querySelector('[data-t="canvas"]'); ${seam === null ? `c.removeAttribute('data-probe-rebuild-ms')` : `c.setAttribute('data-probe-rebuild-ms', '${seam}')`}; })()`);
    await setValue('search', name);
    await waitFor(`the search row ${name}`, 2000, async () => (await js<string | null>(`document.querySelector('[data-t="search-option"] b')?.textContent ?? null`)) === name, 20);
    await keyIn('search', 'Enter');
  };
  /** Waits until data-frame has not moved for `ms`. */
  const calm = async (ms = 500): Promise<void> => {
    let last = await frameCount(), since = Date.now();
    await waitFor('the map to go quiet', 8000, async () => { const n = await frameCount(); if (n !== last) { last = n; since = Date.now(); } return Date.now() - since >= ms; }, 40);
  };
  const refit = async (): Promise<void> => {   // leaving the scene and coming back refits New Eden
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(300);
  };
  /** The start of every motion check: the universe at fit, the probe on, a pick of Jita (the zoom from fit to the label scale is more than 2x: a cross-fade by the zoom rule), and a target 3 gates from Jita that
   *  lies within a pane at the label scale (near) and one far away (Amarr). Leaves the camera on Jita, the map quiet. */
  const prepareNear = async (): Promise<{ first: Run; near: string; far: string }> => {
    await mapReady();
    await refit();
    await probeOn();
    const first = await runOf(() => searchPick('Jita'), { still: 2000 });
    await calm(500);
    const u = await universe(), within = await okCall('systemsWithin', { id: JITA, jumps: 3 }) as { systems: { id: number; jumps: number }[] };
    const r = await canvasRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    for (const s of within.systems) {
      const i = u.byId.get(s.id);
      if (s.jumps !== 3 || i === undefined || u.drawn[i] !== 1) continue;
      const p = await screenOf(s.id), dx = Math.abs(p.x - cx), dy = Math.abs(p.y - cy);
      if (!(dx <= r.width * 0.45 && dy <= r.height * 0.45 && Math.hypot(dx, dy) >= 70)) continue;   // beyond the 64 px cache margin: the move needs a widened cache
      await setValue('search', u.names[i]);
      await waitFor('search options', 2000, async () => (await count('search-option')) > 0, 20);
      const row = await js<string | null>(`document.querySelector('[data-t="search-option"] b')?.textContent ?? null`);
      await keyIn('search', 'Escape');
      if (row === u.names[i]) return { first, near: u.names[i], far: 'Amarr' };
    }
    throw new Error('no system 3 gates from Jita lies within one pane at the label scale');
  };
  const home = async (): Promise<void> => { await runOf(() => searchPick('Jita'), { still: 600 }); };
  /** 2000 jump bridges over the drawn systems (the cap), as MPL-frame-budget sets them; `off` clears them. */
  const setBridges = async (on: boolean): Promise<void> => {
    if (!on) { await host.contributions.setSettings(MAP, { jumpBridges: '' }); await sleep(500); return; }
    const u = await universe(), idx = [...u.byId.entries()].filter(([, i]) => u.drawn[i] === 1).map(([, i]) => i).sort((a, b) => a - b);
    const net = Array.from({ length: 2000 }, (_, k) => `${u.names[idx[(k * 2) % idx.length]]} --> ${u.names[idx[(k * 2 + 1 + 97 * (k % 50)) % idx.length]]}`);
    await host.contributions.setSettings(MAP, { jumpBridges: net.join('\n') });
    await waitFor('the 2000 bridges loaded', 5000, async () => /^(19\d\d|2000) loaded$/.test(await js<string>(`document.querySelector('[data-t="route-jb-count"]').textContent`)));
    await sleep(300);
  };
  /** An area layer of 20 heat items over the drawn systems; `bump` changes the values (a resend with new numbers). */
  const areaLayer = async (id: string, bump = 0): Promise<void> => {
    const drawn = await pickDrawn(5000, 0), ids = [...new Set(drawn)];
    await okCall('setLayer', { layerId: id, label: id, areas: { legend: 'Motion check', scale: 'heat', min: 0, max: 100, items: Array.from({ length: 20 }, (_, k) => ({ id: `h${k}`, scope: 'system', ids: ids.filter((_x, n) => n % 20 === k), value: (5 * k + 1 + bump) % 100 })) } });
  };

  /** The frames of motion kinds, Full, probe on, for MPL-frame-budget: each kind (ease, cross-fade, layer fade) is run `REPS` times and its frames are pooled, so the p95 is not the maximum of 16 frames.
   *  `frames` is the draw ms the probe reports (readback included), `work` the draw work without the probe's getImageData readback (the readback is test instrumentation, not product). Leaves New Eden at fit. */
  type KindSamples = { ms: number; runs: number[]; n: number; frames: number[]; work: number[]; readback: number[] };
  const REPS = 3;
  const motionFrameSamples = async (): Promise<Record<string, KindSamples>> => {
    const out: Record<string, KindSamples> = { ease: { ms: 240, runs: [], n: 0, frames: [], work: [], readback: [] }, 'cross-fade': { ms: 180, runs: [], n: 0, frames: [], work: [], readback: [] }, 'layer fade': { ms: 240, runs: [], n: 0, frames: [], work: [], readback: [] } };
    const add = (kind: string, r: Run): void => {
      const k = out[kind]; k.runs.push(r.nFrames); k.n += r.nFrames; k.frames.push(...r.frameMs); k.readback.push(...r.readbackMs);
      k.work.push(...r.frameMs.map((ms, i) => Math.max(0, ms - r.readbackMs[i])));   // NaN where a sample has no field 4: judgedMs refuses it
    };
    await setLvl('full');
    try {
      const t = await prepareNear();
      for (let rep = 0; rep < REPS; rep++) {
        const ease = await runOf(() => searchPick(t.near), { still: 600 });
        expect(ease.start?.mode === 'ease', `the frame-budget ease is ${JSON.stringify(ease.start)}`);
        add('ease', ease);
        await home();
        const fade = await runOf(() => searchPick(t.far), { still: 600 });
        expect(fade.start?.mode === 'fade', `the frame-budget cross-fade is ${JSON.stringify(fade.start)}`);
        add('cross-fade', fade);
        await home();
        const lay = await runOf(() => areaLayer(`fbfade${rep}`), { still: 600 });
        expect(lay.start?.mode === 'fade' && lay.start.ms === 240, `the frame-budget layer fade is ${JSON.stringify(lay.start)}`);
        add('layer fade', lay);
        await okCall('clearLayer', { layerId: `fbfade${rep}` });
        await sleep(600);
      }
      return out;
    } finally { for (let rep = 0; rep < REPS; rep++) await okCall('clearLayer', { layerId: `fbfade${rep}` }).catch(() => undefined); await probeOff().catch(() => undefined); await refit().catch(() => undefined); await setLvl('full').catch(() => undefined); }
  };
  check('MPL-ease', async () => {
    // The camera on the real canvas. Start: New Eden at fit, a search pick of Jita (fit -> label scale is more than 2x: a cross-fade, asserted), then 2 s of still frames. From Jita: a pick 3 gates away on screen.
    const out: string[] = [];
    await setLvl('full');
    try {
      const t = await prepareNear();
      const f = t.first;
      expect(f.start?.mode === 'fade' && f.start.ms === 180, `the first pick of Jita is ${f.start?.mode} ${f.start?.ms}, want fade 180 (more than 2x zoom)`);
      await expectMove(f, 'full', 'first pick');
      expect(f.late === 0, `${f.late} frames in the 2 s after the first pick`);
      const homeCam = (await attr('canvas', 'data-camera'))!;
      const e = await runOf(() => searchPick(t.near), { still: 2000 });
      await expectMove(e, 'full', 'near pick');
      expect(e.start!.mode === 'ease' && e.start!.ms === 240 && e.start!.kv.near === '1' && e.start!.kv.bridges === '0' && e.start!.kv.src === 'move', `the near pick is ${JSON.stringify(e.start)}`);
      expect(e.spanMs >= 150 && e.spanMs <= 360, `the ease spans ${Math.round(e.spanMs)} ms between its first and last drawn frame (240 ms)`);
      expect(e.nFrames >= floorFrames(240), `the ease drew ${e.nFrames} frames, floor ${floorFrames(240)}`);
      expect(e.late === 0, `${e.late} frames in the 2 s after the ease`);
      out.push(`ease ${Math.round(e.spanMs)} ms ${e.nFrames} frames`);
      await home();
      expect(attrEq(await attr('canvas', 'data-camera'), homeCam), `the ease back to Jita ended on ${await attr('canvas', 'data-camera')}, the pick put it at ${homeCam}`);
      const slow = await runOf(() => searchPick(t.near, '40'), { still: 600 });
      await expectMove(slow, 'full', 'slow rebuild');
      expect(slow.start!.mode === 'fade' && slow.start!.ms === 180 && slow.start!.kv.rebuild === '40', `a near pick after a 40 ms rebuild is ${JSON.stringify(slow.start)}, want fade 180`);
      await home();
      const far = await runOf(() => searchPick(t.far), { still: 600 });
      await expectMove(far, 'full', 'far pick');
      expect(far.start!.mode === 'fade' && far.start!.ms === 180 && far.start!.kv.near === '0', `the far pick is ${JSON.stringify(far.start)}`);
      expect(far.spanMs >= 100 && far.spanMs <= 300 && far.nFrames >= floorFrames(180), `the far fade spans ${Math.round(far.spanMs)} ms in ${far.nFrames} frames (180 ms)`);
      out.push(`far fade ${Math.round(far.spanMs)} ms`);
      await home();
      // A wheel step mid-ease ends it where it stands, in the same frame: idle long before the 240 ms the ease would have taken.
      await js(REC_INSTALL);
      await searchPick(t.near);
      await waitFor('the ease to start', 3000, async () => startOf(await recRead())?.[1].mode === 'ease', 5);
      const rc = await canvasRect();
      wheel({ x: rc.left + rc.width / 2, y: rc.top + rc.height / 2 }, 120);
      await waitFor('idle after the wheel', 2000, async () => idleOf(await recRead()) !== null, 5);
      const wr = await recRead();
      await js(`window.__rec.obs.disconnect(); 0`);
      // The wheel handler ends the ease in the same task: no drawn frame lies between the wheel event and the idle line (a latency bound would measure the IPC round trip, not the engine).
      const tw = wr.w?.[0], ti = idleOf(wr), between = tw === undefined || ti === null ? -1 : wr.f.filter(([t]) => t > tw && t < ti).length;
      expect(tw !== undefined && ti !== null && ti >= tw && between === 0, `the wheel at ${tw}, idle at ${ti}, ${between} drawn frames between them: the wheel did not end the ease in its own frame`);
      out.push(`wheel ended it in its own frame (${Math.round(ti! - startOf(wr)![0])} ms after the start)`);
      await calm(500); await home();
      // 2000 bridges on screen: a near pick is a cross-fade.
      await setBridges(true);
      try {
        const b = await runOf(() => searchPick(t.near), { still: 600 });
        await expectMove(b, 'full', 'near pick with bridges');
        expect(b.start!.mode === 'fade' && b.start!.ms === 180 && b.start!.kv.bridges === '1', `a near pick with 2000 bridges is ${JSON.stringify(b.start)}, want fade 180 with bridges=1`);
      } finally { await setBridges(false); }
      await home();
      // Reduced: 120 ms cross-fade, no ring. Off and the Map's own switch: a cut, no frame.
      await setLvl('reduced');
      try {
        const r = await runOf(() => searchPick(t.near), { still: 600 });
        await expectMove(r, 'reduced', 'Reduced');
        expect(r.start!.mode === 'fade' && r.start!.ms === 120, `Reduced is ${JSON.stringify(r.start)}, want fade 120`);
        expect(r.spanMs >= 60 && r.spanMs <= 200 && r.nFrames >= floorFrames(120) && r.late === 0, `Reduced spans ${Math.round(r.spanMs)} ms in ${r.nFrames} frames, ${r.late} frames after it`);
        out.push(`Reduced fade ${Math.round(r.spanMs)} ms`);
        await home();
      } finally { await setLvl('full').catch(() => undefined); }
      // The wheel step above changed the scale: the end camera of the ease is read again from the camera the cut starts from.
      const easeRef = await runOf(() => searchPick(t.near), { still: 600 });
      expect(easeRef.start?.mode === 'ease', `the reference ease is ${JSON.stringify(easeRef.start)}`);
      await home();
      await setLvl('off');
      try {
        const c = await runOf(() => searchPick(t.near), { still: 600 });
        expect(c.start!.mode === 'cut' && c.start!.ms === 0 && c.nFrames === 0, `Off is ${JSON.stringify(c.start)} with ${c.nFrames} frames, want cut 0 and no frame`);
        expect(attrEq(c.camera, easeRef.camera), `the cut ended on ${c.camera}, the ease on ${easeRef.camera}`);
        await home();
      } finally { await setLvl('full').catch(() => undefined); }
      await host.contributions.setSettings(MAP, { animateMap: false });
      try {
        await setLvl('full');   // the theme event after the setting change is the page's barrier
        const c = await runOf(() => searchPick(t.near), { still: 600 });
        expect(c.start!.mode === 'cut' && c.nFrames === 0, `the switch off is ${JSON.stringify(c.start)} with ${c.nFrames} frames, want cut and no frame`);
        await home();
      } finally { await host.contributions.setSettings(MAP, { animateMap: true }).catch(() => undefined); await setLvl('full').catch(() => undefined); }
      return out.join('; ');
    } finally { await setBridges(false).catch(() => undefined); await probeOff().catch(() => undefined); await refit().catch(() => undefined); await setLvl('full').catch(() => undefined); }
  });
  /** Two data-camera strings equal to within 0.01 of every number. */
  const attrEq = (a: string | null, b: string | null): boolean => !!a && !!b && camNums(a).length === camNums(b).length && camNums(a).every((v, i) => Math.abs(v - camNums(b)[i]) <= 0.01);
  check('MPL-ease-rebuilds', async () => {
    // Measurement step 5 (801): rebuilds per run, counted from the start of the run to 700 ms after its end (the exact rebuild after a landing included). At most 2 per ease (the widened cache, then the
    // exact one), 1 per cross-fade. An ease lasts 240 ms, past the 120 ms settle time, so a settle timer that fired mid-ease would show as a third.
    await setLvl('full');
    try {
      const t = await prepareNear();
      const eases: number[] = [], fades: number[] = [];
      for (let k = 0; k < 3; k++) {
        const e = await runOf(() => searchPick(t.near), { still: 700 }), h = await runOf(() => searchPick('Jita'), { still: 700 });
        for (const r of [e, h]) { expect(r.start?.mode === 'ease', `run ${k}: ${JSON.stringify(r.start)}, want an ease`); eases.push(r.rebuilds); }
      }
      for (const [name, seam] of [[t.far, '0'], ['Jita', '0'], [t.near, '40']] as const) {
        const f = await runOf(() => searchPick(name, seam), { still: 700 });
        expect(f.start?.mode === 'fade', `${name}: ${JSON.stringify(f.start)}, want a cross-fade`); fades.push(f.rebuilds);
      }
      expect(Math.max(...eases) <= 2, `an ease rebuilt ${Math.max(...eases)} times (${eases}), at most 2`);
      expect(Math.max(...fades) <= 1, `a cross-fade rebuilt ${Math.max(...fades)} times (${fades}), at most 1`);
      return `ease rebuilds ${eases.join(',')} (max 2), cross-fade rebuilds ${fades.join(',')} (max 1)`;
    } finally { await probeOff().catch(() => undefined); await refit().catch(() => undefined); await setLvl('full').catch(() => undefined); }
  });
  check('MPL-layer-fade', async () => {
    // The static layer cross-fades when the SET of shown area layers or the colours change; a resend of a layer it already shows swaps values and never fades (683: 4 updates a second must not become a loop).
    await setLvl('full');
    await mapReady(); await refit(); await probeOn();
    try {
      const out: string[] = [];
      // The first area layer of a session makes the legend bar appear and resizes the pane; a running layer fade survives that resize, so the first arrival runs its full span.
      const first = await runOf(() => areaLayer('lf0'), { still: 800 });
      expect(first.start?.mode === 'fade' && first.start.ms === 240 && first.start.kv.src === 'layer', `a first area layer is ${JSON.stringify(first.start)}, want fade 240 from the layer`);
      expect(first.spanMs >= 150 && first.spanMs <= 360 && first.nFrames >= floorFrames(240), `the first area layer's fade spans ${Math.round(first.spanMs)} ms in ${first.nFrames} frames (240 ms; a resize must not cut it)`);
      const a = await runOf(() => areaLayer('lf'), { still: 1000 });
      expect(a.start?.mode === 'fade' && a.start.ms === 240 && a.start.kv.src === 'layer', `a second area layer is ${JSON.stringify(a.start)}, want fade 240 from the layer`);
      expect(a.spanMs >= 150 && a.spanMs <= 360 && a.nFrames >= floorFrames(240), `the layer fade spans ${Math.round(a.spanMs)} ms in ${a.nFrames} frames (240 ms; run ${Math.round((a.tIdle ?? NaN) - a.tStart)} ms)`);
      expect(a.rebuilds === 1, `the layer fade rebuilt ${a.rebuilds} times, want 1`);
      out.push(`fade ${Math.round(a.spanMs)} ms (first arrival ${Math.round(first.spanMs)} ms)`);
      const n0 = (await animNow())?.n ?? 0, r0 = (await rebuilds()).n;
      for (let i = 0; i < 20; i++) { await areaLayer('lf', 1 + (i % 3)); await sleep(250); }   // 4 resends a second for 5 s
      const after = await animNow();
      expect(after !== null && after.n === n0 && after.idle, `20 resends moved data-anim from ${n0} to ${JSON.stringify(after)}: a resend must not fade`);
      expect((await rebuilds()).n > r0, 'the resends rebuilt nothing: the layer did not reach the canvas');
      await sleep(400);
      const level = await runOf(() => { setPluginLevel(host, () => theme('dark'), 'full'); return Promise.resolve(); }, { none: true });
      expect(level.start === null, `a theme event that only carries the level started ${JSON.stringify(level.start)}`);
      const colours = async (on: boolean): Promise<void> => {
        await js(`(() => { const c = document.querySelector('[data-t="canvas"]'); ${on ? `c.style.setProperty('--map-label', '#ff00ff')` : `c.style.removeProperty('--map-label')`}; })()`);
        setPluginLevel(host, () => theme('dark'), 'full');
      };
      const th = await runOf(() => colours(true), { still: 600, label: 'colours on' });
      expect(th.start?.mode === 'fade' && th.start.ms === 240, `a colour change is ${JSON.stringify(th.start)}, want fade 240`);
      await runOf(() => colours(false), { still: 600, label: 'colours off' });
      // A tab change: the Regions list hides the canvas (opening a region from it is a cut, nothing to fade from); between two scenes that show it (the region and New Eden) the picture cross-fades.
      await click('tab-regions');
      await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
      await js(`[...document.querySelectorAll('[data-t="region-item"]')].find(b => b.querySelector('b').textContent === 'Fountain').click()`);
      await waitFor('the region view', 3000, async () => (await attr('map', 'data-view')) === 'region' && (await attr('map', 'data-nodes')) === '115');
      await sleep(600);
      const tab = await runOf(() => click('tab-universe'), { still: 800, label: 'tab to New Eden' });
      expect(tab.start?.mode === 'fade' && tab.start.ms > 0, `a tab change is ${JSON.stringify(tab.start)}, want a cross-fade`);
      await runOf(() => click('tab-region'), { still: 800, label: 'tab to the region' });
      await runOf(() => click('tab-universe'), { still: 800, label: 'tab back' });
      // Reduced 120 ms; Off and the switch off: a cut (no run at all).
      await setLvl('reduced');
      try {
        const r = await runOf(() => areaLayer('lf2'), { still: 600, label: 'Reduced layer' });
        expect(r.start?.mode === 'fade' && r.start.ms === 120 && r.spanMs >= 60 && r.spanMs <= 200 && r.nFrames >= floorFrames(120), `Reduced is ${JSON.stringify(r.start)} over ${Math.round(r.spanMs)} ms in ${r.nFrames} frames, want fade 120`);
        out.push(`Reduced ${Math.round(r.spanMs)} ms`);
      } finally { await setLvl('full').catch(() => undefined); }
      await setLvl('off');
      try {
        const c = await runOf(() => areaLayer('lf3'), { none: true });
        expect(c.start === null && c.allFrames === 0, `Off started ${JSON.stringify(c.start)} with ${c.allFrames} frames, want a cut`);
      } finally { await setLvl('full').catch(() => undefined); }
      await host.contributions.setSettings(MAP, { animateMap: false });
      try {
        await setLvl('full');
        const c = await runOf(() => areaLayer('lf4'), { none: true });
        expect(c.start === null && c.allFrames === 0, `the switch off started ${JSON.stringify(c.start)} with ${c.allFrames} frames, want a cut`);
      } finally { await host.contributions.setSettings(MAP, { animateMap: true }).catch(() => undefined); await setLvl('full').catch(() => undefined); }
      return out.join('; ');
    } finally {
      for (const id of ['lf0', 'lf', 'lf2', 'lf3', 'lf4']) await okCall('clearLayer', { layerId: id }).catch(() => undefined);
      await js(`document.querySelector('[data-t="canvas"]').style.removeProperty('--map-label')`).catch(() => undefined);
      await probeOff().catch(() => undefined); await refit().catch(() => undefined); await setLvl('full').catch(() => undefined);
    }
  });
  check('MPL-pin-scene', async () => {
    // A pin belongs to its scene: pin Jita in New Eden (opens The Forge), go to Regions, open Fountain -> no card for Jita there.
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    const p = await screenOf(JITA);
    move(p); await sleep(50);
    mapInput({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    mapInput({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await waitFor('The Forge', 3000, async () => (await attr('map', 'data-view')) === 'region');
    await waitFor('the pinned card in The Forge', 3000, async () => /Jita/.test((await cardText()) ?? ''));
    await click('tab-regions');
    await js(`[...document.querySelectorAll('[data-t="region-item"]')].find(b => b.querySelector('b').textContent === 'Fountain').click()`);
    await waitFor('Fountain', 3000, async () => (await attr('map', 'data-nodes')) === '115');
    await sleep(200);
    expect((await cardText()) === null, 'a card for Jita floats in the Fountain view');
    return 'no stray card';
  });
  check('MPL-distance', async () => {
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    const p = await screenOf(JITA);
    move(p); await sleep(50);
    mapInput({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    mapInput({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await waitFor('a pick in New Eden to open the region', 3000, async () => (await attr('map', 'data-view')) === 'region');
    expect((await js<string>(`document.querySelector('[data-t="tab-region"]').textContent`)) === 'The Forge', 'the region tab is not The Forge');
    await click('tab-distance');
    await waitFor('the distance view', 3000, async () => (await attr('map', 'data-view')) === 'distance');
    expect(((await js<string>(`document.querySelector('[data-t="distance-centre"]').textContent`)) ?? '').includes('Jita'), 'the centre is not Jita');
    await js(`(() => { const i = document.querySelector('[data-t="distance-jumps"]'); i.value = '1'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await waitFor('8 nodes within 1 jump', 3000, async () => (await attr('map', 'data-nodes')) === '8');
    await sleep(200);
    await inked(GROUND.dark, 'distance-jita-1');
    await js(`(() => { const i = document.querySelector('[data-t="distance-jumps"]'); i.value = '5'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await waitFor('more nodes within 5 jumps', 3000, async () => Number(await attr('map', 'data-nodes')) > 8);
    return 'Jita, 1 jump 8 nodes';
  });
  check('MPL-distance-jumps', async () => {
    // MPL-distance left the Distance view on Jita. Jumps 1 to 10: the scene holds exactly the drawn systems within that many jumps, and never fewer than at the step before.
    const u = await universe();
    expect((await attr('map', 'data-view')) === 'distance', 'not in the Distance view');
    const setJumps = (n: number): Promise<unknown> => js(`(() => { const i = document.querySelector('[data-t="distance-jumps"]'); i.value = '${n}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const counts: number[] = [];
    for (let n = 1; n <= 10; n++) {
      const within = (await okCall('systemsWithin', { id: JITA, jumps: n })).systems as { id: number }[];
      const want = within.filter(s => u.drawn[u.byId.get(s.id)!] === 1).length;
      await setJumps(n);
      await waitFor(`${want} nodes within ${n} jumps`, 3000, async () => (await attr('map', 'data-nodes')) === String(want)).catch(async e => { throw new Error(`${(e as Error).message} (data-nodes ${await attr('map', 'data-nodes')})`); });
      expect(counts.length === 0 || want >= counts[counts.length - 1], `${want} nodes within ${n} jumps, ${counts[counts.length - 1]} within ${n - 1}`);
      counts.push(want);
    }
    expect(counts[0] === 8 && counts[9] > counts[0] && new Set(counts).size >= 8, `the counts ${counts.join(' ')} barely move: the control found no growth`);
    await sleep(250);
    const share = await inked(GROUND.dark, 'distance-jita-10');
    expect(share > 0.02, `the 10-jump scene is ${(share * 100).toFixed(1)} % drawn`);
    await setJumps(5);
    await waitFor('the 5-jump scene', 3000, async () => Number(await attr('map', 'data-nodes')) === counts[4]);
    return `nodes ${counts.join(' ')}`;
  });
  check('MPL-pin-jumps', async () => {
    // Distance from Jita at 5 jumps: pin a drawn system 5 jumps out, then lower the jumps to 2. The pin is not in the 2-jump scene: no card, and the pin is gone
    // (raising the jumps again shows no card either).
    const u = await universe();
    const within = (await okCall('systemsWithin', { id: JITA, jumps: 5 })).systems as { id: number; jumps: number }[];
    const far = within.find(s => s.jumps === 5 && u.drawn[u.byId.get(s.id)!] === 1);
    expect(!!far, 'no drawn system 5 jumps from Jita');
    const name = u.names[u.byId.get(far!.id)!];
    const setJumps = (n: number): Promise<unknown> => js(`(() => { const i = document.querySelector('[data-t="distance-jumps"]'); i.value = '${n}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    const j = await screenOf(JITA);
    move(j); await sleep(50);
    mapInput({ type: 'mouseDown', x: j.x, y: j.y, button: 'left', clickCount: 1 });
    mapInput({ type: 'mouseUp', x: j.x, y: j.y, button: 'left', clickCount: 1 });
    await waitFor('The Forge', 3000, async () => (await attr('map', 'data-view')) === 'region');
    await click('tab-distance');
    await waitFor('the distance view', 3000, async () => (await attr('map', 'data-view')) === 'distance');
    await setJumps(5);
    await waitFor('the 5-jump scene', 3000, async () => Number(await attr('map', 'data-nodes')) > 8);
    await sleep(300);
    const p = await screenOf(far!.id);
    move({ x: 2, y: 2 }); move(p); await sleep(50);
    mapInput({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    mapInput({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    move({ x: 2, y: 2 });
    await waitFor('the pinned card', 3000, async () => ((await cardText()) ?? '').includes(name));
    await setJumps(2);
    await waitFor('the 2-jump scene', 3000, async () => { const n = Number(await attr('map', 'data-nodes')); return n > 8 && n < Number(within.length); });
    await sleep(200);
    expect((await cardText()) === null, 'a card floats in the 2-jump scene for a system that is not in it');
    await setJumps(5);
    await waitFor('the 5-jump scene again', 3000, async () => Number(await attr('map', 'data-nodes')) === within.filter(s => u.drawn[u.byId.get(s.id)!] === 1).length);
    await sleep(200);
    expect((await cardText()) === null, 'the pin came back');
    return `${name} pinned at 5 jumps, gone at 2`;
  });
  check('MPL-theme', async () => {
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    await sleep(300);
    const n0 = (await rebuilds()).n;
    host.themeFor = () => theme('light');
    host.broadcast('theme.changed', id => host.themeOf(id));
    await waitFor('the light scheme', 3000, async () => (await attr('map', 'data-scheme')) === 'light');
    await waitFor('a redraw', 3000, async () => (await rebuilds()).n > n0);
    expect((await mapAttr('data-state')) === 'ready', 'the map left the ready state');
    let share = 0;
    await waitFor('light-ground pixels', 5000, async () => (share = await inked(GROUND.light, 'light')) > 0.02, 100);
    // The light region view too: the gate lift shows most there (region-forge-light.png in MPL_PNG_DIR).
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    await js(`[...document.querySelectorAll('[data-t="region-item"]')].find(b => b.querySelector('b').textContent === 'The Forge').click()`);
    await waitFor('the region view', 3000, async () => (await attr('map', 'data-view')) === 'region');
    await sleep(500);
    const regionShare = await inked(GROUND.light, 'region-forge-light');
    expect(regionShare > 0.02 && regionShare < 0.6, `the light Forge view is ${(regionShare * 100).toFixed(1)} % drawn`);
    await click('tab-universe');
    await waitFor('the universe view again', 3000, async () => (await attr('map', 'data-view')) === 'universe');
    return `light, ${(share * 100).toFixed(1)} % of the canvas, Forge ${(regionShare * 100).toFixed(1)} %`;
  });
  check('MPL-late-theme', async () => {
    // theme.get answers 1.5 s late (the dispatcher's `run` is async, so a promise from themeFor is awaited): the page starts on its dark fallback after its 1 s
    // wait and must switch to the light theme when the answer lands, not stay dark.
    const before = await mapAttr('data-epoch');
    let asked = false;
    host.themeFor = (() => { asked = true; return new Promise<ThemeInfo>(r => setTimeout(() => r(theme('light')), 1500)); }) as unknown as typeof host.themeFor;
    void host.evalIn(MAP, `location.reload()`).catch(() => undefined);
    await waitFor('the reloaded map', 15_000, async () => { const e = await mapAttr('data-epoch'); return (await mapAttr('data-state')) === 'ready' && !!e && e !== before; });
    expect(asked, 'the reloaded page never asked for the theme');
    const t0 = Date.now();
    await waitFor('the dark fallback', 2000, async () => (await attr('map', 'data-scheme')) === 'dark', 10).catch(async e => { throw new Error(`${(e as Error).message} (scheme ${await attr('map', 'data-scheme')}): the late answer was not late`); });
    const darkShare = await inked(GROUND.dark);   // the canvas drew on the fallback first: mostly dark ground (a light canvas at this point would make the next check vacuous)
    console.log(`INFO MPL-late-theme before the late answer: ${((1 - darkShare) * 100).toFixed(0)} % dark ground`);
    await waitFor('the late light scheme', 3000, async () => (await attr('map', 'data-scheme')) === 'light').catch(async e => { throw new Error(`${(e as Error).message} (scheme ${await attr('map', 'data-scheme')})`); });
    const ground = await js<string>(`getComputedStyle(document.documentElement).getPropertyValue('--map-window').trim()`);
    expect(ground === theme('light').colors.window, `--map-window is ${ground}`);
    // The canvas repaints in the light colours too (the CSS variables alone would leave the old ground on the canvas): most of it is the light ground, and some is ink.
    let share = 0;
    // dpr 2 draws about 1.9 % of the canvas, so 1 % is the floor that still means "the map is drawn"
    await waitFor('the light canvas', 5000, async () => (share = await inked(GROUND.light)) < 0.5 && share > 0.01, 100).catch(e => { throw new Error(`${(e as Error).message} (${((1 - share) * 100).toFixed(1)} % of the canvas is the light ground)`); });
    host.themeFor = () => theme('light');
    return `dark fallback, then light ${Date.now() - t0} ms after the first read, canvas ${((1 - share) * 100).toFixed(0)} % light ground`;
  });
  check('MPL-cold-call', async () => {
    // The map is parked (as after a suspend): the first call finds no provider running, the broker starts the map, the host holds the call until the
    // handlers are registered, and the call must be answered with the pack loaded, not refused as `unavailable` while the pack is still being read.
    const before = await mapAttr('data-epoch');
    await host.registry.suspend(MAP);
    await waitFor('the map to be parked', 5000, async () => (await mapAttr('data-state')) === null, 25);
    const r = await call('system', { id: JITA });
    expect(!r.err, `the first call after a cold start failed: ${r.err}`);
    expect(typeof r.ok.epoch === 'string' && r.ok.epoch.length > 0 && r.ok.id === JITA, 'the answer carries no epoch or the wrong system');
    expect(r.ok.epoch !== before, 'the epoch did not change across the restart');
    return 'ok, new epoch';
  });

  // ---- layers: the list, rings on the canvas, hiding, the kind filter, clearing -----------------------------------------------------------------------
  const AMARR = 30002187;
  type Row = { text: string; hidden: string | null };
  const rows = (): Promise<Row[]> => js<Row[]>(`[...document.querySelectorAll('[data-t="layer-row"]')].map(r => ({ text: r.textContent, hidden: r.getAttribute('data-hidden') }))`);
  const mapReady = async (): Promise<void> => {
    await waitFor('the map to be ready', 15_000, async () => (await mapAttr('data-state')) === 'ready');
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(300);
  };
  /** How many of 16 points around system `id` (at the ring radius, node-r 3 + 4, give or take a pixel) have the canvas's ring colour, from a real capture. */
  const ringHits = async (id: number): Promise<number> => {
    const hex = await js<string>(`getComputedStyle(document.querySelector('[data-t="canvas"]')).getPropertyValue('--map-ring').trim()`);
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) throw new Error(`the ring token is "${hex}"`);
    const want = [m[1], m[2], m[3]].map(h => parseInt(h, 16));
    const p = await screenOf(id), img = await captureView(), f = img.getSize().width / (await canvasRect()).view, { width, height } = img.getSize(), bmp = img.toBitmap();
    let n = 0;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      let hit = false;
      for (const r of [6, 7, 8]) {
        const x = Math.round((p.x + r * Math.cos(a)) * f), y = Math.round((p.y + r * Math.sin(a)) * f);
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const o = (y * width + x) * 4;
        if (Math.abs(bmp[o + 2] - want[0]) <= 40 && Math.abs(bmp[o + 1] - want[1]) <= 40 && Math.abs(bmp[o] - want[2]) <= 40) hit = true;
      }
      if (hit) n++;
    }
    return n;
  };
  const ringed = async (id: number, ms = 5000): Promise<number> => { let n = 0; await waitFor(`a ring on ${id}`, ms, async () => (n = await ringHits(id)) >= 10, 100); return n; };
  const unringed = async (id: number): Promise<number> => {
    let n = 99; await waitFor(`no ring on ${id}`, 3000, async () => (n = await ringHits(id)) <= 2, 100); await sleep(300);
    n = await ringHits(id); expect(n <= 2, `a ring is back on ${id} (${n} of 16 points)`); return n;
  };
  const hideRow = (label: string): Promise<unknown> => js(`[...document.querySelectorAll('[data-t="layer-row"]')].find(r => r.querySelector('.map-layer-name').textContent === '${label}').querySelector('[data-t="layer-hide"]').click()`);

  check('MPL-prefs-reset', async () => {
    // The test profile keeps the saved state between runs, so a run starts from the defaults: the debounced write of the earlier checks lands first, then the
    // defaults are written and the page reloads (nothing is pending, so the page-hide write has nothing to put back).
    await mapReady();
    await sleep(700);
    const prefs = await (new Function('u', 'return import(u)') as (u: string) => Promise<{ defaultPrefs(): unknown; parsePrefs(raw: unknown): unknown; PREFS_KEY: string }>)(pathToFileURL(path.join(src, 'app', 'prefs.js')).href);
    await js(`eveCyno.storage.set({ key: ${JSON.stringify(prefs.PREFS_KEY)}, value: ${JSON.stringify(prefs.defaultPrefs())} })`);
    const epoch0 = await mapAttr('data-epoch');
    void host.evalIn(MAP, `location.reload()`).catch(() => undefined);
    await waitFor('the reloaded map', 15_000, async () => { const e = await mapAttr('data-epoch'); return (await mapAttr('data-state')) === 'ready' && !!e && e !== epoch0; });
    // The stored prefs after the reload are the defaults (the page's own write-back included), and no layer is hidden.
    await sleep(700);
    const stored = await js<unknown>(`eveCyno.storage.get({ key: ${JSON.stringify(prefs.PREFS_KEY)} })`);
    expect(JSON.stringify(prefs.parsePrefs(stored)) === JSON.stringify(prefs.defaultPrefs()), `the stored prefs after the reload are not the defaults: ${JSON.stringify(stored).slice(0, 200)}`);
    return 'defaults stored';
  });
  check('MPL-layer-list', async () => {
    await mapReady();
    expect((await rows()).length === 0, 'rows before any layer');
    await okCall('setLayer', { layerId: 'intel', label: 'Intel', markers: [{ id: 'h1', system: JITA, kind: 'hostile' }, { id: 'r1', system: AMARR, kind: 'report' }] });
    await waitFor('one layer row', 3000, async () => (await rows()).length === 1);
    const [row] = await rows();
    expect(row.text.includes('Intel') && row.text.includes(CLIENT) && row.hidden === '0', `row "${row.text}" hidden ${row.hidden}`);
    return `1 row, ${CLIENT}`;
  });
  check('MPL-ring-drawn', async () => {
    const n = await ringed(JITA);
    return `${n} of 16 ring points at Jita`;
  });
  check('MPL-layer-row-stable', async () => {
    // A store change (the busy layer sends 4/s) patches the rows in place: the button the user clicks or has focused is the same element after it.
    await click('btn-layers');
    await waitFor('the layers panel', 2000, async () => (await attr('btn-layers', 'aria-pressed')) === 'true');
    await js(`(() => { const b = document.querySelector('[data-t="layer-row"] [data-t="layer-hide"]'); b.__stable = 1; b.focus(); })()`);
    expect(await js<boolean>(`document.activeElement === document.querySelector('[data-t="layer-hide"]')`), 'the hide button did not take the focus');
    await okCall('updateMarkers', { layerId: 'intel', markers: [{ id: 'r3', system: AMARR, kind: 'ping' }] });
    await waitFor('data-markers 3', 2000, async () => (await mapAttr('data-markers')) === '3');
    const same = await js<boolean>(`(() => { const b = document.querySelector('[data-t="layer-hide"]'); return b.__stable === 1 && document.activeElement === b; })()`);
    expect(same, 'the layer row was rebuilt by a store change: its button is a new element or lost the focus');
    await okCall('setLayer', { layerId: 'intel', label: 'Intel', markers: [{ id: 'h1', system: JITA, kind: 'hostile' }, { id: 'r1', system: AMARR, kind: 'report' }] });
    await waitFor('data-markers 2', 2000, async () => (await mapAttr('data-markers')) === '2');
    await js(`document.activeElement.blur()`);
    await click('btn-layers');
    return 'same button, focus kept';
  });
  check('MPL-hidden-survives', async () => {
    await hideRow('Intel');
    await waitFor('the row to show hidden', 2000, async () => (await rows())[0]?.hidden === '1');
    await unringed(JITA);
    // The consumer sends the layer again (a new marker too, so the call is seen): still hidden, no ring.
    await okCall('setLayer', { layerId: 'intel', label: 'Intel', markers: [{ id: 'h1', system: JITA, kind: 'hostile' }, { id: 'r1', system: AMARR, kind: 'report' }, { id: 'r2', system: AMARR, kind: 'ping' }] });
    await waitFor('data-markers 3', 2000, async () => (await mapAttr('data-markers')) === '3');
    expect((await rows())[0]?.hidden === '1', 'the layer is shown again after setLayer');
    await unringed(JITA);
    // A reload (the state is written 500 ms after the click; the page also writes it when it goes away).
    await sleep(700);
    const epoch0 = await mapAttr('data-epoch');
    void host.evalIn(MAP, `location.reload()`).catch(() => undefined);
    await waitFor('the reloaded map', 15_000, async () => { const e = await mapAttr('data-epoch'); return (await mapAttr('data-state')) === 'ready' && !!e && e !== epoch0; });
    await okCall('setLayer', { layerId: 'intel', label: 'Intel', markers: [{ id: 'h1', system: JITA, kind: 'hostile', text: 'ZZhostile' }, { id: 'r1', system: AMARR, kind: 'report' }] });
    await waitFor('the layer row after the reload', 3000, async () => (await rows()).length === 1);
    expect((await rows())[0].hidden === '1', 'the layer is shown after a reload');
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(300);
    await unringed(JITA);
    // The hover card of a system whose only marker is in a hidden layer does not list that marker. Jita's card itself still opens.
    await hoverCard(JITA);
    expect(!((await cardText()) ?? '').includes('ZZhostile'), 'the hover card lists a marker of a hidden layer');
    move({ x: 2, y: 2 });
    // Positive control: a visible layer is ringed on the same canvas, so the missing ring above is not a blank canvas.
    await okCall('setLayer', { layerId: 'ctl', label: 'Control', markers: [{ id: 'c1', system: AMARR, kind: 'info' }] });
    await ringed(AMARR);
    await unringed(JITA);
    await okCall('clearLayer', { layerId: 'ctl' });
    await waitFor('the control layer to go', 2000, async () => (await rows()).length === 1);
    return 'hidden after setLayer and after a reload';
  });
  check('MPL-filter-kind', async () => {
    await hideRow('Intel');   // shown again
    await waitFor('the row to show again', 2000, async () => (await rows())[0]?.hidden === '0');
    await ringed(JITA); await ringed(AMARR);
    // Kind chips: the chosen kinds stay, the rest lose their rings (the layer row stays).
    await js(`document.querySelector('[data-t="filter-kind"][data-kind="report"]').click()`);
    expect((await attr('btn-layers', 'data-filter')) === '1', 'the Layers button shows no filter dot');
    await unringed(JITA);
    await ringed(AMARR);
    await hoverCard(JITA);
    expect(!((await cardText()) ?? '').includes('ZZhostile'), 'the hover card lists a marker the kind filter removed');
    move({ x: 2, y: 2 });
    expect((await rows()).length === 1, 'the layer row went with the filter');
    await js(`document.querySelector('[data-t="filter-kind"][data-kind="report"]').click()`);
    await ringed(JITA);
    await hoverCard(JITA);
    expect(((await cardText()) ?? '').includes('ZZhostile'), 'the hover card lacks the marker once the filter is off');
    move({ x: 2, y: 2 });
    expect((await attr('btn-layers', 'data-filter')) === null, 'the filter dot stays');
    return 'hostile ring gone, report ring kept';
  });
  check('MPL-links', async () => {
    // The Links panel of a region, a group click goes to the neighbour and highlights the border, Back returns, the border marks are DOM buttons over the stage.
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await js<number>(`document.querySelectorAll('[data-t="region-item"]').length`)) > 0);
    await js(`[...document.querySelectorAll('[data-t="region-item"]')].find(b => b.querySelector('b').textContent === 'Fountain').click()`);
    await waitFor('Fountain', 3000, async () => (await attr('map', 'data-nodes')) === '115');
    await waitFor('the Links button enabled', 3000, async () => (await js<boolean>(`!document.querySelector('[data-t="btn-links"]').disabled`)));
    await click('btn-links');
    const groups = await js<string[]>(`[...document.querySelectorAll('[data-t="link-group"] .map-group-name')].map(n => n.textContent)`);
    expect(groups.length > 0, 'no link groups for Fountain');
    expect(JSON.stringify(groups) === JSON.stringify([...groups].sort((x, y) => x.localeCompare(y))), `groups not sorted: ${groups.join(',')}`);
    const marks = await js<number>(`document.querySelectorAll('.map-stage .map-mk').length`);
    expect(marks > 0, 'no border marks over the stage');
    expect((await js<string>(`document.querySelector('[data-t="links-back"]').getAttribute('aria-disabled')`)) === 'true', 'Back is enabled with an empty stack');
    // Expand the first group: its gates show.
    await js(`document.querySelector('[data-t="link-group"] .map-ib').click()`);
    expect((await js<number>(`document.querySelectorAll('.map-gate-row').length`)) > 0, 'the expander shows no gates');
    // A group click opens the neighbour region (the fourth tab renames) and Back returns to Fountain.
    await js(`document.querySelector('[data-t="link-group"] .map-group-open').click()`);
    await waitFor('the neighbour region', 3000, async () => (await js<string>(`document.querySelector('[data-t="tab-region"]').textContent`)) === groups[0]);
    expect((await js<string>(`document.querySelector('[data-t="links-back"]').getAttribute('aria-disabled')`)) === 'false', 'Back stays disabled after a link');
    await click('links-back');
    await waitFor('Fountain again', 3000, async () => (await js<string>(`document.querySelector('[data-t="tab-region"]').textContent`)) === 'Fountain');
    // A tab change pushes nothing: Back is disabled again after the stack is used up.
    expect((await js<string>(`document.querySelector('[data-t="links-back"]').getAttribute('aria-disabled')`)) === 'true', 'Back still enabled after the stack is used up');
    await click('btn-links');
    return `${groups.length} groups, ${marks} marks`;
  });
  check('MPL-link-labels', async () => {
    // 2026-11-02 (after the Rift map): a region link is one label at the end of a dashed line from its border system, the neighbour's name over its region's,
    // never on a system's dot or name nor on another label, on the gate's side of its system. The reported cases: Fountain D4KU-5 -> Hophib (Aridia) and XF-TQL -> 7-692B
    // (Outer Ring, next to YZS5-4), Aridia Hophib -> D4KU-5 (Fountain). MPL_PNG_DIR gets a capture of each for the human eye.
    const u = await universe();
    const L = await plugMod<{ LABEL_MIN_PX: number }>('render/lod.js');
    const V = await plugMod<{ regionScene(u: Uni, id: number): Scene }>('render/views.js');
    const idx = (n: string): number => u.names.indexOf(n);
    type Lab = { x: number; y: number; w: number; h: number; gate: string; text: string; aria: string; compact: boolean; len: number };
    const labs = (): Promise<Lab[]> => js(`[...document.querySelectorAll('.map-stage .map-lk')].filter(n => !n.hidden).map(n => { const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, gate: n.dataset.gate || '', text: n.innerText, aria: n.getAttribute('aria-label'), compact: n.hasAttribute('data-compact'), len: Number(n.dataset.len) }; })`);
    const lines = (l: Lab): string => l.text.split('\n').map(t => t.trim()).filter(Boolean).join(' / ');
    const widths = await js<number[]>(`(() => { const cv = document.querySelector('[data-t="canvas"]'), c = document.createElement('canvas').getContext('2d'); c.font = '11px ' + getComputedStyle(cv).getPropertyValue('--map-font-body').trim(); return ${JSON.stringify(u.names)}.map(n => c.measureText(n).width); })()`);
    const over = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const open = async (name: string): Promise<Scene> => {
      const rid = [...u.regions].find(([, r]) => r.name === name)![0], sc = V.regionScene(u, rid);
      await click('tab-regions');
      await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
      await js(`[...document.querySelectorAll('[data-t="region-item"]')].find(b => b.querySelector('b').textContent === ${JSON.stringify(name)}).click()`);
      await waitFor(name, 3000, async () => (await attr('map', 'data-view')) === 'region' && (await attr('map', 'data-nodes')) === String(sc.nodes.length));
      await sleep(300);
      return sc;
    };
    /** Centres system `name` past label-min the way a user finds it (the search box: 1.2 x label-min), then unpins its card with a pick on empty ground. */
    const findOn = async (name: string): Promise<void> => {
      const cam0 = await attr('canvas', 'data-camera');
      await js(`(() => { const i = document.querySelector('[data-t="search"]'); i.focus(); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await waitFor(`the search option ${name}`, 2000, async () => (await js<string | null>(`document.querySelector('[data-t="search-option"]')?.textContent ?? null`))?.includes(name) === true);
      await js(`document.querySelector('[data-t="search-option"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
      await waitFor(`the view on ${name}`, 3000, async () => (await attr('canvas', 'data-camera')) !== cam0);
      const empty = await emptySpot();
      mapInput({ type: 'mouseDown', x: empty.x, y: empty.y, button: 'left', clickCount: 1 });
      mapInput({ type: 'mouseUp', x: empty.x, y: empty.y, button: 'left', clickCount: 1 });
      move({ x: 2, y: 2 });   // no hover card over the labels
      await waitFor('the card unpinned', 2000, async () => (await cardText()) === null);
      await sleep(400);
    };
    /** Every label: on the stage, off the other labels, off every system dot (and every name, while names are drawn). The one of gate `here -> there` is returned. */
    const verify = async (sc: Scene, here: number, there: number, what: string): Promise<Lab> => {
      const rect = await canvasRect(), all = await labs(), namesOn = sc.medianNN * Number((await attr('canvas', 'data-camera'))!.split(' ')[0]) >= L.LABEL_MIN_PX;
      const dots: { x: number; y: number; w: number; h: number }[] = [], names: typeof dots = [];
      for (const i of sc.nodes) { const p = await place(u, i); if (p.x < rect.left || p.y < rect.top || p.x > rect.left + rect.width || p.y > rect.top + rect.height) continue; dots.push({ x: p.x - 4, y: p.y - 4, w: 8, h: 8 }); names.push({ x: p.x + 7, y: p.y + 7 - 6.6, w: widths[i], h: 13.2 }); }
      const inStage = (l: Lab): boolean => l.x >= rect.left && l.y >= rect.top && l.x + l.w <= rect.left + rect.width + 0.5 && l.y + l.h <= rect.top + rect.height + 0.5;
      for (const l of all) {
        // a system at the stage's edge whose gate leaves through it may have its label cut by the edge (rather than on a name), never more than half of it
        const onStage = Math.max(0, Math.min(l.x + l.w, rect.left + rect.width) - Math.max(l.x, rect.left)) * Math.max(0, Math.min(l.y + l.h, rect.top + rect.height) - Math.max(l.y, rect.top)) / (l.w * l.h);
        expect(onStage >= 0.5, `${what}: the label "${l.text}" is more than half off the stage`);
        expect(!all.some(o => o !== l && over(l, o)), `${what}: the label "${l.text}" covers another label`);
        expect(l.compact === !namesOn, `${what}: the label "${l.text}" is ${l.compact ? 'compact' : 'full'} while names are ${namesOn ? 'on' : 'off'}`);
      }
      const g = all.find(l => l.gate === `${u.ids[here]}-${u.ids[there]}`);
      expect(!!g, `${what}: no label for ${u.names[here]} -> ${u.names[there]} (${all.map(l => l.gate).join(' ')})`);
      lastNames = namesOn ? names : [];
      expect(g!.aria.startsWith(`${u.names[there]} in `), `${what}: the label's name is "${g!.aria}"`);
      expect(inStage(g!), `${what}: the ${u.names[here]} label leaves the stage (label ${[g!.x, g!.y, g!.w, g!.h].map(Math.round).join(',')}, stage ${[rect.left, rect.top, rect.width, rect.height].map(Math.round).join(',')}, system ${JSON.stringify(await place(u, here))})`);
      expect(!dots.some(d => over(g!, d)), `${what}: the ${u.names[here]} label covers a system`);
      if (namesOn) expect(!names.some(n => over({ x: g!.x + 1, y: g!.y + 1, w: g!.w - 2, h: g!.h - 2 }, n)), `${what}: the ${u.names[here]} label covers a system name`);
      // on the gate's side of its system
      const a = await place(u, here), b = await place(u, there), dx = b.x - a.x, dy = b.y - a.y;
      expect((g!.x + g!.w / 2 - a.x) * dx + (g!.y + g!.h / 2 - a.y) * dy > 0, `${what}: the ${u.names[here]} label is not on the gate's side`);
      return g!;
    };
    let lastNames: { x: number; y: number; w: number; h: number }[] = [];
    const d4 = idx('D4KU-5'), hophib = idx('Hophib'), xf = idx('XF-TQL'), seven = idx('7-692B'), yz = idx('YZS5-4');
    let sc = await open('Fountain');
    await inked(GROUND.dark, 'links-fountain-fit');
    const fitLab = await verify(sc, d4, hophib, 'Fountain at fit');
    expect(fitLab.text.trim() === 'Aridia', `at fit (no names) the label shows its region alone: "${fitLab.text}"`);
    await findOn('D4KU-5');
    await inked(GROUND.dark, 'links-fountain-d4ku5');
    const g = await verify(sc, d4, hophib, 'Fountain past label-min at D4KU-5');
    expect(/Hophib\s*Aridia/.test(g.text), `the D4KU-5 label reads "${g.text}", not Hophib over Aridia`);
    // The dashed line in --map-stub towards the label, left out under the names it crosses (its gate leaves through the D4KU-5 name), and its end dot on no name.
    const real = await snap(), stubRgb = rgbOf(await token('--map-stub')), a = await place(u, d4), b = await place(u, hophib), d = Math.hypot(b.x - a.x, b.y - a.y);
    const ux = (b.x - a.x) / d, uy = (b.y - a.y) / d, inName = (x: number, y: number): boolean => lastNames.some(n => x > n.x - 2 && x < n.x + n.w + 2 && y > n.y - 2 && y < n.y + n.h + 2);
    const E = { x: a.x + ux * g.len, y: a.y + uy * g.len };
    expect(g.len >= 24 && !inName(E.x, E.y), `the D4KU-5 line ends at ${g.len} px, on a name`);
    expect(hasTint(real, E.x, E.y, stubRgb, GROUND.dark, 0.25), 'no end dot in the stub colour at the end of the D4KU-5 line');
    let ink = 0, open_ = 0;
    for (let r = 4; r <= g.len - 3; r++) { const x = a.x + ux * r, y = a.y + uy * r; if (inName(x, y)) continue; open_++; if (hasTint(real, x, y, stubRgb, GROUND.dark, 0.25)) ink++; }
    expect(open_ < 4 || ink / open_ >= 0.4, `only ${ink} of ${open_} points along the D4KU-5 line (off the names) hold the stub colour`);
    await findOn('XF-TQL');
    await inked(GROUND.dark, 'links-fountain-xftql');
    const x = await verify(sc, xf, seven, 'Fountain past label-min at XF-TQL');
    const yp = await place(u, yz);
    expect(!over(x, { x: yp.x - 8, y: yp.y - 8, w: 16, h: 16 }) && !over(x, { x: yp.x + 7, y: yp.y + 0.4, w: widths[yz], h: 13.2 }), 'the XF-TQL label covers YZS5-4 or its name');
    // the label is a live button: a click opens the neighbour region
    await js(`document.querySelector('.map-lk[data-gate="${u.ids[d4]}-${u.ids[hophib]}"]').click()`);
    await waitFor('Aridia from the D4KU-5 label', 3000, async () => (await js<string>(`document.querySelector('[data-t="tab-region"]').textContent`)) === 'Aridia');
    sc = await open('Aridia');
    await findOn('Hophib');
    await inked(GROUND.dark, 'links-aridia-hophib');
    const h = await verify(sc, hophib, d4, 'Aridia past label-min at Hophib');
    expect(/D4KU-5\s*Fountain/.test(h.text), `the Hophib label reads "${h.text}"`);
    await open('Fountain');
    return `D4KU-5 "${lines(g)}" line ${g.len} px, XF-TQL "${lines(x)}" line ${x.len} px, Hophib "${lines(h)}" line ${h.len} px`;
  });
  check('MPL-characters-box', async () => {
    // The Characters box opens as one side panel at a time, and without any grant it is a plain hint (no button that asks again), never an error.
    await click('btn-layers');
    expect((await js<boolean>(`!document.querySelector('[data-t="chars-panel"]').hidden`)) === false, 'the Characters panel is open before it was asked for');
    await click('btn-chars');
    expect((await js<boolean>(`document.querySelector('[data-t="chars-panel"]').hidden`)) === false, 'the Characters panel did not open');
    expect((await attr('btn-layers', 'aria-pressed')) === 'false', 'Layers stays open next to Characters');
    const txt = await js<string>(`document.querySelector('[data-t="chars-panel"]').textContent`);
    expect(!(await js<boolean>(`!!document.querySelector('[data-t="ask-again"]')`)), 'an ask-again button was built');
    expect(/No characters to follow|Allow it in Settings, Privacy|Active/.test(txt), `the panel says nothing useful: ${txt.slice(0, 120)}`);
    expect((await js<boolean>(`document.querySelector('[data-t="recenter"]').hidden`)) === true, 'Recenter shows without a followed character');
    await click('btn-chars');
    return txt.replace(/\s+/g, ' ').slice(0, 90);
  });
  check('MPL-layer-clear', async () => {
    await js(`document.querySelector('[data-t="layer-clear"]').click()`);
    await waitFor('data-markers 0', 3000, async () => (await mapAttr('data-markers')) === '0');
    await waitFor('no layer row', 2000, async () => (await rows()).length === 0);
    expect(/Intel cleared/.test(await js<string>(`document.querySelector('p.map-empty[data-t="layers"]').textContent`)), 'the empty panel does not say the plugin owns the cleared layer');
    const r = await okCall('updateMarkers', { layerId: 'intel', markers: [{ id: 'h1', system: JITA, kind: 'hostile' }] });
    expect(r.layerKnown === false, `layerKnown ${r.layerKnown}`);
    await unringed(JITA);
    return 'cleared, layerKnown false';
  });

  check('MPL-areas-drawn', async () => {
    // Service 1.2.0: a system area shades its system (a disc in the step's --map-heat-N colour) and nothing elsewhere; clearLayer takes it away.
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(300);
    const p = await screenOf(JITA), r = await canvasRect();
    const near = { x0: p.x - 12, y0: p.y - 12, x1: p.x + 12, y1: p.y + 12 }, away = { x0: p.x + 40, y0: r.top, x1: r.left + r.width, y1: r.top + r.height };
    const nearBefore = await colourHits('--map-heat-5', near), awayBefore = await colourHits('--map-heat-5', away);   // a node's own colour can come close to the ramp: compare, never expect zero
    // The harness level is Full with "Animate the map" on, so setLayer starts a 240 ms layer fade: the disc wait passes inside it. The probe is on to read data-anim, and `away` is read only once the fade is over.
    await probeOn();
    try {
      await okCall('setLayer', { layerId: 'heat', label: 'Heat', areas: { legend: 'Test heat', scale: 'heat', items: [{ id: 'a', scope: 'system', ids: [JITA], value: 1 }, { id: 'b', scope: 'region', ids: [10000002], value: 1 }] } });
      await waitFor('the disc at Jita', 3000, async () => (await colourHits('--map-heat-5', near)) > nearBefore + 10, 100);
      console.log(`INFO MPL-areas-drawn data-anim when the disc showed: ${await attr('canvas', 'data-anim')}`);   // proves the fade was still running when the old wait passed
      await waitFor('the layer fade to end', 3000, async () => parseAnim(await attr('canvas', 'data-anim'))?.idle === true, 40);
      await calm(300);
      const elsewhere = await colourHits('--map-heat-5', away);
      expect(elsewhere === awayBefore, `${elsewhere} heat pixels away from Jita, ${awayBefore} before`);
    } finally { await probeOff().catch(() => undefined); }
    await waitFor('the legend row', 2000, async () => (await rows()).some(w => w.text.includes('Test heat') && w.text.includes('1 system shaded') && w.text.includes('1 area not drawn')));
    await hideRow('Heat');   // a hidden sub-layer draws no areas (the legend fades with the row)
    await waitFor('the disc to go while hidden', 3000, async () => (await colourHits('--map-heat-5', near)) <= nearBefore, 100);
    expect((await rows()).some(w => w.text.includes('Test heat') && w.hidden === '1'), 'the row of the hidden layer is not marked hidden');
    await hideRow('Heat');
    await waitFor('the disc to come back', 3000, async () => (await colourHits('--map-heat-5', near)) > nearBefore + 10, 100);
    await okCall('clearLayer', { layerId: 'heat' });
    await waitFor('the disc to go', 3000, async () => (await colourHits('--map-heat-5', near)) <= nearBefore, 100);
    return 'disc at Jita only, legend row, none while hidden, gone after clearLayer';
  });

  check('MPL-marker-card', async () => {
    // The card of a system with a marker: kind icon, age, text and tags, and the age ticks. `at` is 24.1 s before the call, so the card reads 0:24 for 0.9 s after it
    // and 0:25 for the next second; a slow first read (over 800 ms after the call) starts again.
    await mapReady();
    type CardRow = { text: string; tags: string[]; kind: string | null; href: string | null; w: number; sprite: boolean };
    let first = '', row: CardRow | null = null, tSet = 0;
    for (let attempt = 0; attempt < 3 && !row; attempt++) {
      move({ x: 2, y: 2 });
      await waitFor('the card to go', 2000, async () => (await cardText()) === null);
      tSet = Date.now();
      await okCall('setLayer', { layerId: 'card', label: 'Card', markers: [{ id: 'k1', system: JITA, kind: 'hostile', text: 'Gate camp, 3 neutrals', tags: ['camp', 'red'], at: tSet - 24_100 }] });
      await waitFor('data-markers 1', 2000, async () => (await mapAttr('data-markers')) === '1');
      const p = await screenOf(JITA);
      move(p);
      await waitFor('the hover card', 3000, async () => /Jita/.test((await cardText()) ?? ''));
      const read = await js<CardRow | null>(`(() => { const r = document.querySelector('[data-t="card"] .map-card-row'); if (!r) return null; const i = r.querySelector('svg.map-ico'), u = i && i.querySelector('use');
        return { text: r.textContent, tags: [...r.querySelectorAll('.map-tag')].map(t => t.textContent), kind: i && i.getAttribute('data-kind'), href: u && u.getAttribute('href'), w: i ? i.getBoundingClientRect().width : 0,
          sprite: !!(u && document.getElementById(u.getAttribute('href').slice(1))) }; })()`);
      const age = await js<string | null>(`(() => { const a = document.querySelector('[data-t="card"] .map-card-row .map-age'); return a ? a.textContent : null; })()`);
      if (Date.now() - tSet < 800) { row = read; first = age ?? ''; }
    }
    expect(!!row, 'the card was read late three times');
    const t1 = Date.now();
    expect(first === '0:24', `the marker card reads "${first}" for a marker reported 24.1 s ago`);
    expect(row!.text.includes('Gate camp, 3 neutrals'), `the card text is "${row!.text}"`);
    expect(row!.tags.join(',') === 'camp,red', `the tags are "${row!.tags}"`);
    expect(row!.kind === 'hostile' && row!.href === '#map-i-hostile' && row!.sprite && row!.w > 8, `the kind icon: kind ${row!.kind}, href ${row!.href}, in the sprite ${row!.sprite}, ${row!.w} px wide`);
    await sleep(Math.max(0, 1100 - (Date.now() - t1)));
    const later = await js<string | null>(`(() => { const a = document.querySelector('[data-t="card"] .map-card-row .map-age'); return a ? a.textContent : null; })()`);
    expect(later === '0:25', `a second later the card reads "${later}", want 0:25: the age does not tick`);
    await okCall('clearLayer', { layerId: 'card' });
    await waitFor('data-markers 0', 3000, async () => (await mapAttr('data-markers')) === '0');
    return `0:24 then ${later}, tags camp red, hostile icon`;
  });

  // ---- the map hidden and shown again, idle suspension, the card at the window edges, tiny windows -----------------------------------------------------
  const pin = async (id: number): Promise<void> => {
    const p = await screenOf(id);
    move({ x: 2, y: 2 }); move(p); await sleep(50);
    mapInput({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    mapInput({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    move({ x: 2, y: 2 });
  };
  check('MPL-hidden-restore', async () => {
    // The map is hidden (a tab behind another, the app minimised) while a marker expires, then shown again: within 1.5 s the marker is gone, the canvas draws frames again
    // and the pinned card's ages have moved on.
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
    const t = Date.now();
    await okCall('setLayer', { layerId: 'hr', label: 'HR', markers: [{ id: 'e1', system: JITA, kind: 'hostile', text: 'expires while hidden', at: t - 5000, expiresAt: t + 3000 }, { id: 'k1', system: JITA, kind: 'info', text: 'stays', at: t - 10_000 }] });
    await waitFor('data-markers 2', 2000, async () => (await mapAttr('data-markers')) === '2');
    await pin(JITA);
    await waitFor('the pinned card', 3000, async () => /expires while hidden/.test((await cardText()) ?? ''));
    const before = (await cardText())!;
    // A frame is counted by data-frame, or by data-rebuild when the frame had to rebuild the cache (data-frame is only written by a frame that did not).
    const frames = async (): Promise<number> => Number(((await attr('canvas', 'data-frame')) ?? '0 0').split(' ')[0]) + (await rebuilds()).n;
    const f0 = await frames();
    host.viewOf(MAP)!.setVisible(false);
    await sleep(3600);
    host.viewOf(MAP)!.setVisible(true);
    const t0 = Date.now();
    // A view shown again gets one mouse move from Chromium at the REAL cursor, not at the last sendInputEvent point. Under the nested KWin (map-kwin-x11) that cursor sits
    // mid-window, on a system of the fitted Forge (Josameto at the 2026-11-02 tool bar), and that system's hover card covers the pinned one, as it should for a user.
    // The check is about the pinned card, so the synthetic pointer is parked off the canvas (the tool bar at 2,2) while it reads the card. A park with no hover to clear
    // changes nothing (setHover(-1) returns early), so the card's own refresh after the show is still what is checked.
    const park = (): void => move({ x: 2, y: 2 });
    await waitFor('the expired marker gone (data-markers 1) after the show', 1500, async () => (await mapAttr('data-markers')) === '1', 20).catch(async e => { throw new Error(`${(e as Error).message} (markers ${await mapAttr('data-markers')})`); });
    await waitFor('a new frame after the show', 1500, async () => (await frames()) > f0, 20).catch(async e => { throw new Error(`${(e as Error).message} (frames+rebuilds ${await frames()} was ${f0}, frame ${await attr('canvas', 'data-frame')}, rebuild ${await attr('canvas', 'data-rebuild')}, visibility ${await js<string>(`document.visibilityState`)})`); });
    await waitFor('the card ages to move on', 1500, async () => { park(); const c = await cardText(); return c !== null && c !== before && /stays/.test(c) && !/expires while hidden/.test(c); }, 20)   // the final state, not the first change
      .catch(async e => { throw new Error(`${(e as Error).message} (was "${before}", now "${await cardText()}")`); });
    park();
    const after = (await cardText())!;
    expect(!/expires while hidden/.test(after) && /stays/.test(after), `the pinned card after the show: "${after}"`);
    // With no store change left to refresh it, the card still ticks on its own timer.
    const ageOf = (): Promise<string | null> => js<string | null>(`(() => { const r = [...document.querySelectorAll('[data-t="card"] .map-card-row')].find(x => /stays/.test(x.textContent)); const a = r && r.querySelector('.map-age'); return a ? a.textContent : null; })()`);
    const a1 = await ageOf();
    await waitFor('the age to tick', 2500, async () => { park(); const a = await ageOf(); return a !== null && a !== a1; }, 50).catch(() => { throw new Error(`the pinned card's age stays "${a1}": the card does not tick`); });
    await js(`document.querySelector('[data-t="canvas"]').removeAttribute('data-probe')`);
    await okCall('clearLayer', { layerId: 'hr' });
    await waitFor('data-markers 0', 3000, async () => (await mapAttr('data-markers')) === '0');
    return `markers, frames and card ages current ${Date.now() - t0} ms after the show`;
  });
  check('MPL-idle-suspend', async () => {
    // The map asks for `background: true`, so the host's 60 s tick never tears its page down (the layers must outlive 30 min hidden). The page itself releases the DRAWING after 30 min
    // hidden (app/suspend.ts): the canvas backing store, the cache, the card. The layer store, the epoch and the expiry keep working; a consumer's calls answer layerKnown true under the
    // same epoch; a marker that expired meanwhile is gone on show and the rings are back within 1.5 s. A shown map is never suspended. The page's 30 min timer is shortened to 300 ms by
    // wrapping setTimeout in the page (no hook in the product code).
    host.viewOf(CLIENT)!.setVisible(false);
    host.placeView(MAP, { win, bounds: host.viewOf(MAP)!.getBounds() });   // placed in the visible window: only a placed view counts as shown to the idle tick
    host.setViewVisible(MAP, true);
    await mapReady();
    const t = Date.now();
    await okCall('setLayer', { layerId: 'idle', label: 'Idle', markers: [{ id: 'i1', system: JITA, kind: 'hostile' }, { id: 'i2', system: AMARR, kind: 'info', expiresAt: t + 4000 }] });
    await waitFor('data-markers 2', 2000, async () => (await mapAttr('data-markers')) === '2');
    const epoch0 = (await okCall('system', { id: JITA })).epoch as string;
    await js(`(() => { if (window.__idleOrig) return; window.__idleOrig = window.setTimeout; const o = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => o(f, ms === 1800000 ? 300 : ms, ...a); })()`);
    const unwrap = (): Promise<unknown> => js(`(() => { if (window.__idleOrig) { window.setTimeout = window.__idleOrig; delete window.__idleOrig; } })()`).catch(() => undefined);
    try {
    const drawState = (): Promise<string | null> => mapAttr('data-draw');
    const canvasW = (): Promise<number> => js<number>(`document.querySelector('[data-t="canvas"]').width`);
    const w0 = await canvasW();
    expect(w0 > 0 && (await drawState()) === 'on', `the shown map: canvas width ${w0}, draw ${await drawState()}`);
    let now = 1_000;
    const shownTracker = new IdleTracker(() => now);
    shownTracker.touch(MAP); now += 31 * 60_000;
    const tickShown = host.idleTick(shownTracker, 0.5);
    await sleep(900);   // longer than the shortened 30 min: a visible page must have no timer running
    expect(!tickShown.idle.includes(MAP) && (await mapAttr('data-state')) === 'ready' && (await drawState()) === 'on' && (await canvasW()) === w0, `a shown map was suspended: ${JSON.stringify(tickShown)}, draw ${await drawState()}`);
    host.setViewVisible(MAP, false);
    const tracker = new IdleTracker(() => now);
    tracker.touch(MAP); now += 31 * 60_000;
    const tick = host.idleTick(tracker, 0.5);
    expect(!tick.idle.includes(MAP), `the host tore the map's page down although it runs in the background: ${JSON.stringify(tick)}`);
    await waitFor('the drawing to be suspended', 3000, async () => (await drawState()) === 'suspended', 25).catch(async e => { throw new Error(`${(e as Error).message} (visibility ${await js<string>('document.visibilityState')}, draw ${await drawState()}, wrapped ${await js<boolean>('!!window.__idleOrig')})`); });
    const cw = await canvasW(), ch = await js<number>(`document.querySelector('[data-t="canvas"]').height`);
    expect(cw === 0 && ch === 0 && (await attr('canvas', 'data-suspended')) === '1', `the canvas keeps its backing store while suspended: ${cw} x ${ch}`);
    expect((await mapAttr('data-state')) === 'ready', 'the page was torn down');
    const up = await okCall('updateMarkers', { layerId: 'idle', markers: [{ id: 'i1', system: JITA, kind: 'hostile' }] });
    expect(up.layerKnown === true && up.epoch === epoch0, `updateMarkers while suspended: layerKnown ${up.layerKnown}, epoch ${up.epoch === epoch0 ? 'the same' : 'new'}`);
    expect((await mapAttr('data-epoch')) === epoch0, 'the page epoch changed');
    await waitFor('the marker that expires while suspended to be gone (data-markers 1)', 6000, async () => (await mapAttr('data-markers')) === '1', 100);
    expect((await drawState()) === 'suspended' && (await canvasW()) === 0, 'the expiry woke the drawing');
    host.setViewVisible(MAP, true);
    const t1 = Date.now();
    await waitFor('the drawing back', 1500, async () => (await drawState()) === 'on' && (await canvasW()) > 0, 20);
    await ringed(JITA, 1500);
    const back = Date.now() - t1;
    expect((await mapAttr('data-epoch')) === epoch0, 'the epoch changed over the suspend');
    await okCall('clearLayer', { layerId: 'idle' });
    await waitFor('data-markers 0', 3000, async () => (await mapAttr('data-markers')) === '0');
    // Hit-testing is back too (the HitGrid is rebuilt by resume): hovering Jita opens its card.
    const jp = await screenOf(JITA);
    move({ x: 2, y: 2 }); move(jp);
    await waitFor('the hover card after the resume', 3000, async () => /Jita/.test((await cardText()) ?? ''));
    move({ x: 2, y: 2 });
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);   // the page is no longer reloaded by the suspend, so the card MPL-hidden-restore pinned is still there: unpin it for the next check
    return `shown: kept; hidden: host keeps the page, drawing suspended (canvas ${cw} x ${ch}), layerKnown true, same epoch, expiry ran; shown: rings back ${back} ms, hover works`;
    } finally { await unwrap(); }
  });
  check('MPL-pressure-suspend', async () => {
    // The map opts in with `suspendUnderPressure`: under low memory the host suspends it once its view has been hidden for 30 min (host clock, injected here), although the map
    // holds a windows subscription and answers service calls; a shown map and a calm machine are left alone; the next service call starts it again with a new epoch.
    host.viewOf(CLIENT)!.setVisible(false);
    host.placeView(MAP, { win, bounds: host.viewOf(MAP)!.getBounds() });
    host.setViewVisible(MAP, true);
    await mapReady();
    let now = 5_000_000;
    const squeeze = async (frac: number, at: number): Promise<void> => { host.suspendUnderPressure(frac, at); if (!host.isReady(CLIENT)) { await host.restart(CLIENT); await sleep(300); host.viewOf(CLIENT)!.setVisible(false); } };   // the client page is an ordinary victim too, and okCall goes through it
    // Other plugins (the hidden client page) are ordinary victims of every low-memory call: the assertions read the map's own state.
    await squeeze(0.05, now); await squeeze(0.05, now + 31 * 60_000);
    expect(host.isReady(MAP), 'a shown map was suspended');
    host.setViewVisible(MAP, false);
    await squeeze(0.5, now);
    expect(host.isReady(MAP), 'the clock start on a calm machine suspended the map');
    now += 29 * 60_000;
    await squeeze(0.05, now);
    expect(host.isReady(MAP), 'suspended after 29 min hidden');
    now += 2 * 60_000;
    await squeeze(0.5, now);
    expect(host.isReady(MAP), 'suspended on a calm machine');
    const epoch0 = (await okCall('system', { id: JITA })).epoch as string;   // the service answers: API traffic does not keep the map alive
    host.setViewVisible(MAP, true); host.setViewVisible(MAP, false);   // a look at the map between two ticks restarts the 30 minutes
    await squeeze(0.05, now);
    expect(host.isReady(MAP), 'a short look did not restart the clock');
    now += 31 * 60_000;
    host.noteShown();   // the window hook (main.ts syncHostRects) clears the clock only for views on screen: the hidden map keeps its 31 minutes
    await squeeze(0.05, now);
    expect(!host.isReady(MAP), 'not suspended after 31 min hidden under pressure');
    const epoch1 = (await okCall('system', { id: JITA })).epoch as string;
    await mapReady();
    expect(epoch1 !== epoch0, 'the epoch did not change over the restart');
    host.setViewVisible(MAP, true);
    return `suspended after 31 min hidden at 5 % free; restarted by the next call, epoch changed`;
  });
  check('MPL-hidden-window', async () => {
    // What the page sees when the whole window goes away (tray mode, a minimised window): measured, not assumed. With the map's page throttled by default, a hidden window must read
    // `hidden` (the drawing could then be released) and the page must read `visible` again after the show. The values are printed; all five states are asserted (the Xvfb + openbox run; a platform that reads otherwise would fail here and the notes say so).
    host.viewOf(CLIENT)!.setVisible(false);
    host.placeView(MAP, { win, bounds: host.viewOf(MAP)!.getBounds() });
    host.setViewVisible(MAP, true);
    await mapReady();
    const vis = (): Promise<string> => js<string>('document.visibilityState');
    const out: string[] = [], bad: string[] = [];
    const seen = async (what: string, want: string): Promise<void> => { const v = await vis(); out.push(`${what} ${v}`); if (v !== want) bad.push(`${what}: ${v}, want ${want}`); };
    const until = async (want: string, ms: number, nudge?: () => void): Promise<boolean> => {   // polls the page; `nudge` is issued again once a second
      const end = Date.now(); let lastNudge = 0;
      for (;;) {
        if ((await vis()) === want) return true;
        if (Date.now() - end >= ms) return false;
        if (nudge && Date.now() - lastNudge >= 1000) { lastNudge = Date.now(); nudge(); }
        await sleep(100);
      }
    };
    await seen('shown', 'visible');
    win.hide(); await until('hidden', 5000); await seen('window hidden', 'hidden');
    win.show(); await until('visible', 5000, () => win.show()); await seen('window shown', 'visible');
    win.minimize(); await until('hidden', 5000); await seen('minimised', 'hidden');
    // The restore of a minimised window is the window manager's to honour (Xvfb + openbox: timing dependent, sometimes not at all). Bounded wait, the request re-issued each second; the three
    // states above stay asserted. A restore that never lands is reported, not failed, and the window is brought back by hide/show so the next checks see a shown map.
    const restore = (): void => { win.restore(); win.show(); win.focus(); };
    restore();
    let restored = await until('visible', 10_000, restore);
    if (!restored) {
      console.log('INFO MPL-hidden-window: restore not honoured by the window manager');
      win.hide(); await sleep(300); win.show(); win.restore(); restored = await until('visible', 5000, restore);
      if (!restored) bad.push(`the window could not be brought back: ${await vis()}`);
    } else out.push('restored visible');
    console.log(`INFO MPL-hidden-window ${out.join(', ')}`);
    expect(bad.length === 0, `the page's visibility: ${bad.join('; ')}`);
    expect((await mapAttr('data-draw')) === 'on', `after the window came back: draw ${await mapAttr('data-draw')}`);
    return out.join(', ');
  });
  check('MPL-card-edges', async () => {
    // The hover card stays inside the stage, EDGE (8 px) from every side, whichever corner of the map the node is in.
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    const u = await universe(), r = await canvasRect(), cam = (await attr('canvas', 'data-camera'))!.split(' ').map(Number);
    const at = (i: number) => ({ x: r.left + u.x2[i] * cam[0] + cam[1], y: r.top - u.y2[i] * cam[0] + cam[2] });
    const corners = [['top-left', r.left, r.top], ['top-right', r.left + r.width, r.top], ['bottom-left', r.left, r.top + r.height], ['bottom-right', r.left + r.width, r.top + r.height]] as const;
    const out: string[] = [];
    const nearest = (cx: number, cy: number): number => {
      let best = -1, bd = Infinity;
      for (let i = 0; i < u.names.length; i++) {
        if (u.drawn[i] !== 1) continue;
        const p = at(i);
        if (p.x < r.left + 1 || p.x > r.left + r.width - 1 || p.y < r.top + 1 || p.y > r.top + r.height - 1) continue;
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    };
    // Six markers with text on each corner node make the card tall, so the bottom corners need the card to flip up as well as left.
    const picks = corners.map(([, cx, cy]) => nearest(cx, cy));
    expect(picks.every(i => i >= 0), 'no node near a corner');
    await okCall('setLayer', { layerId: 'edges', label: 'Edges', markers: picks.flatMap((i, k) => Array.from({ length: 6 }, (_, m) => ({ id: `e${k}-${m}`, system: u.ids[i], kind: 'report', text: `Marker ${m} with some text to wrap` }))) });
    await waitFor('the corner markers', 3000, async () => Number(await mapAttr('data-markers')) === 24);
    for (const [k, [name]] of corners.entries()) {
      const best = picks[k];
      const p = at(best);
      move({ x: 2, y: 2 });
      await waitFor('the card to go', 2000, async () => (await cardText()) === null);
      move({ x: Math.round(p.x), y: Math.round(p.y) });
      await waitFor(`the card at the ${name} corner`, 3000, async () => (await cardText()) !== null);
      await sleep(100);
      const g = await js<{ c: number[]; s: number[] }>(`(() => { const c = document.querySelector('[data-t="card"]').getBoundingClientRect(), s = document.querySelector('.map-stage').getBoundingClientRect(); return { c: [c.left, c.top, c.right, c.bottom], s: [s.left, s.top, s.right, s.bottom] }; })()`);
      const E = 8, tol = 0.5;
      const inside = g.c[0] >= g.s[0] + E - tol && g.c[1] >= g.s[1] + E - tol && g.c[2] <= g.s[2] - E + tol && g.c[3] <= g.s[3] - E + tol;
      expect(inside, `${name}: card [${g.c.map(v => v.toFixed(1))}] is not inside the stage [${g.s.map(v => v.toFixed(1))}] minus ${E} px (node ${u.names[best]} at ${p.x.toFixed(0)},${p.y.toFixed(0)})`);
      out.push(`${name} ok`);
    }
    move({ x: 2, y: 2 });
    await okCall('clearLayer', { layerId: 'edges' });
    return out.join(', ');
  });
  check('MPL-tiny-windows', async () => {
    // 400 x 300 with the Layers panel open, then 40 x 40, then back: nothing throws, the map stays ready, the camera is the fit again and the canvas draws.
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    await js(`window.__errs = []; addEventListener('error', e => window.__errs.push(String(e.message))); addEventListener('unhandledrejection', e => window.__errs.push(String(e.reason && e.reason.message || e.reason))); true`);
    if ((await attr('btn-layers', 'aria-pressed')) !== 'true') await click('btn-layers');
    await waitFor('the layers panel', 2000, async () => (await attr('btn-layers', 'aria-pressed')) === 'true');
    await click('tab-regions'); await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    await click('tab-universe'); await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(300);
    const b0 = mapBounds();
    const fit0 = (await attr('canvas', 'data-camera'))!;
    const size = async (w: number, h: number): Promise<void> => {
      placeMap({ x: 0, y: 0, width: w, height: h });
      await waitFor(`a view of ${w} px`, 5000, async () => Math.abs(mapBounds().width - w) < 1 && (await js<number>(`innerWidth`)) === w, 25);
      await sleep(300);
    };
    const scaleOf = async (): Promise<number> => Number((await attr('canvas', 'data-camera'))!.split(' ')[0]);
    const s0 = await scaleOf();
    await size(400, 300);
    expect((await mapAttr('data-state')) === 'ready', 'the map left ready at 400 x 300');
    const s1 = await scaleOf();
    expect(Number.isFinite(s1) && s1 > 0 && s1 < 0.8 * s0, `the camera was not refitted to 400 x 300: scale ${s1} against ${s0} at the full size`);
    const small = await inked(GROUND[(await attr('map', 'data-scheme')) as 'dark' | 'light'], 'tiny-400x300');
    expect(small > 0.02, `the 400 x 300 canvas is ${(small * 100).toFixed(1)} % drawn`);
    await size(40, 40);
    expect((await mapAttr('data-state')) === 'ready', 'the map left ready at 40 x 40');
    const s2 = await scaleOf();
    expect(Number.isFinite(s2) && s2 >= 0, `the camera at 40 x 40 has scale ${s2}`);   // 0 is allowed: a canvas with no area is not drawable (isDrawable), never NaN
    await size(b0.width, b0.height);
    await waitFor('the fit camera again', 3000, async () => (await attr('canvas', 'data-camera')) === fit0, 25)
      .catch(async e => { throw new Error(`${(e as Error).message} (was ${fit0}, now ${await attr('canvas', 'data-camera')})`); });
    const errs = await js<string[]>(`window.__errs`);
    expect(errs.length === 0, `page errors: ${errs.join(' | ').slice(0, 300)}`);
    const back = await inked(GROUND[(await attr('map', 'data-scheme')) as 'dark' | 'light'], 'tiny-restored');
    expect(back > 0.02, `the restored canvas is ${(back * 100).toFixed(1)} % drawn`);
    await click('btn-layers');
    return `400x300 ${(small * 100).toFixed(1)} %, 40x40 ok, restored to the fit, no page error`;
  });

  check('MPL-os-input', async () => {
    // Real input from the OS (xdotool on the private Xvfb of scripts/headless.sh) with another view holding the focus: the hover card, a zoom anchored at the cursor, a
    // drag, a pick; then real key events into the page (sendInputEvent): search by typing, ArrowDown, Enter, and Tab through every control. At the dpr of this run.
    const xd = spawnSync('xdotool', ['version'], { encoding: 'utf8' });
    if (xd.error || xd.status !== 0 || !process.env.DISPLAY || !process.env.EVECYNO_HEADLESS) {
      console.log(`SKIP MPL-os-input: ${xd.error || xd.status !== 0 ? 'xdotool is not installed' : 'not on the private display of scripts/headless.sh (real input is never sent to a desktop)'}`);
      return 'skipped';
    }
    const xdo = (...a: string[]): void => { const r = spawnSync('xdotool', a, { encoding: 'utf8', timeout: 5000 }); if (r.status !== 0) throw new Error(`xdotool ${a.join(' ')}: ${r.stderr || r.error}`); };
    host.placeView(CLIENT, { win, bounds: { x: 950, y: 650, width: 40, height: 40 } });
    host.viewOf(CLIENT)!.setVisible(true);
    host.viewOf(CLIENT)!.webContents.focus();   // another view holds the keyboard focus: the map must still hover, zoom, drag and pick
    // Real input needs the view on the screen (the private Xvfb is 2560 x 1440 device px): the view is 800 x 600 DIP here at any text size, not viewRect, and goes back to
    // the suite's css size at the end. The page's css px are the view's DIP over the zoom factor f (innerWidth * f within 1 px of the bounds); a screen point is
    // DIP times the OS scale (dpr / f).
    host.placeView(MAP, { win, bounds: { x: 0, y: 0, width: 800, height: 600 } });
    await mapReady();
    const f = host.viewOf(MAP)!.webContents.getZoomFactor();
    await waitFor('an 800 px view', 5000, async () => { const iw = await js<number>(`innerWidth`); return f === 1 ? iw === 800 : Math.abs(iw * f - 800) <= 1; }, 25);
    await sleep(300);
    const dpr = (await canvasRect()).dpr, cb = win.getContentBounds();
    const px = (p: { x: number; y: number }): [string, string] => [String(Math.round((cb.x + p.x * f) * dpr / f)), String(Math.round((cb.y + p.y * f) * dpr / f))];
    const osMove = (p: { x: number; y: number }): void => xdo('mousemove', ...px(p));
    const cam = async (): Promise<number[]> => (await attr('canvas', 'data-camera'))!.split(' ').map(Number);
    const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;

    osMove({ x: 4, y: 4 }); await sleep(100);
    const quiet = await emptySpot(); // measured, not a fixed corner point: the camera depends on the canvas height, which the legal footer changed (a fixed point was a system hit)
    osMove(quiet); await sleep(100);
    expect((await cardText()) === null, 'a card is up before the pointer reached a system');
    // hover
    const j0 = await screenOf(JITA);
    osMove(j0);
    await waitFor('the hover card from a real pointer', 3000, async () => /Jita/.test((await cardText()) ?? ''))
      .catch(async e => { throw new Error(`${(e as Error).message} (pointer at ${px(j0)}, window content ${cb.x},${cb.y}, dpr ${dpr})`); });
    // zoom: two wheel notches at the cursor keep Jita under it
    const c0 = await cam();
    xdo('click', '4'); await sleep(120); xdo('click', '4');
    await waitFor('the camera to zoom', 3000, async () => (await cam())[0] > c0[0] * 1.2, 50);
    await sleep(400);
    const j1 = await screenOf(JITA), c1 = await cam();
    expect(near(j1.x, j0.x, 2) && near(j1.y, j0.y, 2), `Jita moved from ${j0.x},${j0.y} to ${j1.x},${j1.y} under a wheel at the cursor`);
    // drag
    const cr0 = await canvasRect(), d0 = { x: Math.round(cr0.left + cr0.width * 0.62), y: Math.round(cr0.top + cr0.height * 0.7) }; // a point of the canvas from its measured rect; the drag needs 60 x 30 px of room, not an empty spot
    osMove(d0); await sleep(100);
    xdo('mousedown', '1');
    for (let k = 1; k <= 6; k++) { osMove({ x: d0.x + k * 10, y: d0.y + k * 5 }); await sleep(30); }
    xdo('mouseup', '1');
    await sleep(300);
    const c2 = await cam();
    expect(near(c2[1] - c1[1], 60, 2.5) && near(c2[2] - c1[2], 30, 2.5), `a 60 x 30 drag moved the camera by ${(c2[1] - c1[1]).toFixed(1)} x ${(c2[2] - c1[2]).toFixed(1)}`);
    // pick
    const j2 = await screenOf(JITA);
    osMove(j2); await sleep(150);
    xdo('click', '1');
    await waitFor('the region view of the pick', 3000, async () => (await attr('map', 'data-view')) === 'region');
    osMove(await emptySpot()); // park the pointer on ground (the camera moved since `quiet`)
    await sleep(400);
    expect(/Jita/.test((await cardText()) ?? ''), 'the card of the picked system is not pinned');
    // a pick on nothing lets go of the pin
    // a point with no system near it, measured now
    osMove(await emptySpot()); xdo('click', '1'); await sleep(300); // measured again: the drag and the zoom moved the camera since `quiet`
    expect((await cardText()) === null, 'the pin stayed after a click on empty canvas');

    // keyboard, real key events into the page
    const wc = host.viewOf(MAP)!.webContents;
    wc.focus();
    await js(`document.querySelector('[data-t="search"]').focus()`);
    const press = (keyCode: string): void => { wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); };
    const typeText = (text: string): void => { for (const ch of text) { wc.sendInputEvent({ type: 'keyDown', keyCode: ch }); wc.sendInputEvent({ type: 'char', keyCode: ch }); wc.sendInputEvent({ type: 'keyUp', keyCode: ch }); } };
    const u = await universe();
    /** Types `text` into the search box, presses Down `downs` times and Enter; the system picked must be the one centred and pinned. */
    const searchBy = async (text: string, downs: number): Promise<string> => {
      await js(`(() => { const i = document.querySelector('[data-t="search"]'); i.value = ''; i.focus(); })()`);
      typeText(text);
      await waitFor(`the search options for "${text}"`, 3000, async () => (await count('search-option')) >= downs + 1)
        .catch(async e => { throw new Error(`${(e as Error).message} (input "${await js<string>(`document.querySelector('[data-t="search"]').value`)}", options ${await count('search-option')}, focused ${wc.isFocused()})`); });
      const opts = await js<string[]>(`[...document.querySelectorAll('[data-t="search-option"] b')].map(b => b.textContent)`);
      for (let k = 0; k < downs; k++) { press('Down'); await sleep(50); }
      press('Enter');
      await waitFor(`${opts[downs]} pinned`, 3000, async () => ((await cardText()) ?? '').includes(opts[downs]));
      await sleep(500);
      const r = await canvasRect(), pos = await place(u, u.names.indexOf(opts[downs]));
      expect(near(pos.x, r.left + r.width / 2, 2) && near(pos.y, r.top + r.height / 2, 2), `"${text}" Down x${downs} Enter: ${opts[downs]} is at ${pos.x.toFixed(1)},${pos.y.toFixed(1)}, the canvas centre is ${(r.left + r.width / 2).toFixed(1)},${(r.top + r.height / 2).toFixed(1)}`);
      return opts[downs];
    };
    const first = await searchBy('jit', 0);
    const second = await searchBy('am', 1);   // "jit" matches Jita alone: a second prefix with many matches proves Down moves the selection
    expect(first === 'Jita' && second !== first, `picked ${first}, then ${second}`);
    // Tab visits every control
    await js(`(() => { const all = [...document.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')].filter(e => !e.disabled && !e.closest('[hidden]') && e.tabIndex >= 0 && e.getClientRects().length > 0); all[0].focus(); window.__seen = new Set([all[0]]); window.__order = []; document.addEventListener('focusin', e => { window.__seen.add(e.target); window.__order.push(e.target.getAttribute('data-t') || e.target.id || e.target.tagName); }); })()`);
    const controls = await js<number>(`[...document.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')].filter(e => !e.disabled && !e.closest('[hidden]') && e.tabIndex >= 0 && e.getClientRects().length > 0).length`);
    for (let k = 0; k < controls + 3; k++) { press('Tab'); await sleep(30); }
    const missed = await js<string[]>(`[...document.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')].filter(e => !e.disabled && !e.closest('[hidden]') && e.tabIndex >= 0 && e.getClientRects().length > 0 && !window.__seen.has(e)).map(e => e.getAttribute('data-t') || e.id || e.tagName)`);
    const order = await js<string[]>(`window.__order`);
    expect(missed.length === 0, `Tab did not reach ${missed.join(', ')} (${controls} controls; order ${order.join(' > ')})`);
    host.viewOf(CLIENT)!.setVisible(false);
    if (f !== 1) { placeMap(bounds); await waitFor('the suite\'s css size again', 5000, async () => (await js<number>(`innerWidth`)) === bounds.width, 25); }
    return `dpr ${dpr}: hover, wheel anchor within 2 px, drag ${(c2[1] - c1[1]).toFixed(1)} x ${(c2[2] - c1[2]).toFixed(1)}, pick, "jit" Down Enter -> ${first}, "am" Down Enter -> ${second}, both centred, Tab reached ${controls} controls`;
  });

  // ---- a hide just before the app quits: two processes on one profile (scripts/test-map-persist.mjs) --------------------------------------------------
  // The map writes its state 500 ms after a change and when the page goes away. Phase a hides the layer and quits within 100 ms of the click; phase b is the next start.
  check('MPL-persist-quit-a', async () => {
    host.viewOf(CLIENT)!.setVisible(false);   // the client's view sits over the map's: a covered map page has its timers throttled to 1/s, which would stretch the 500 ms write delay
    await mapReady();
    await okCall('setLayer', { layerId: 'intel', label: 'Intel', markers: [{ id: 'h1', system: JITA, kind: 'hostile' }, { id: 'r1', system: AMARR, kind: 'report' }] });
    await waitFor('one layer row', 3000, async () => (await rows()).length === 1);
    await ringed(JITA);
    await sleep(800);   // the state of the checks before (the debounced write of the tab change) has landed: only the hide is in flight
    const what = process.argv.find(a => a.startsWith('--persist='))?.slice(10) ?? 'hide';   // 'route': the change is a route search, not a hidden layer
    const t0 = Date.now();
    if (what === 'route') { await js(`(() => { for (const [h, v] of [['route-from', 'Jita'], ['route-to', 'Amarr']]) { const i = document.querySelector('[data-t="' + h + '"]'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } document.querySelector('[data-t="route-go"]').click(); })()`); }
    else await hideRow('Intel');
    const t1 = Date.now();
    const delay = Number(process.argv.find(a => a.startsWith('--quit-delay='))?.slice(13) ?? 0);   // the driver's control run waits past the 500 ms write delay
    if (delay) await sleep(delay);
    console.log(`MPL-persist-quit-a ok hidden, quitting ${Date.now() - t1} ms after the click (the click itself took ${t1 - t0} ms)`);
    expect(t1 - t0 < 100, `the click took ${t1 - t0} ms: the quit would fall outside the 500 ms write delay's first 100 ms`);
    app.quit();
    await new Promise<void>(() => undefined);   // the process ends here; a hang is the driver's timeout
    return '';
  });
  check('MPL-persist-quit-b', async () => {
    host.viewOf(CLIENT)!.setVisible(false);   // as in phase a: a covered map page draws no frames and has throttled timers
    await mapReady();
    await okCall('setLayer', { layerId: 'intel', label: 'Intel', markers: [{ id: 'h1', system: JITA, kind: 'hostile' }, { id: 'r1', system: AMARR, kind: 'report' }] });
    await waitFor('one layer row', 3000, async () => (await rows()).length === 1);
    if (process.argv.includes('--persist=route')) {
      const stored = await js<{ route?: { from: number | null; to: number | null } }>(`eveCyno.storage.get({ key: 'ui:v1' })`);
      expect(stored?.route?.from === JITA && stored?.route?.to === AMARR, `the route searched just before the quit is not stored: ${JSON.stringify(stored?.route)}`);
      return 'route stored after the restart';
    }
    const hidden = (await rows())[0].hidden;
    // The positive control: a layer the user never hid is ringed on the same canvas, so a missing ring is not a blank canvas.
    await okCall('setLayer', { layerId: 'ctl', label: 'Control', markers: [{ id: 'c1', system: AMARR, kind: 'info' }] });
    await ringed(AMARR, 8000).catch(async e => { throw new Error(`${(e as Error).message} (view ${await attr('map', 'data-view')}, nodes ${await attr('map', 'data-nodes')}, markers ${await mapAttr('data-markers')}, rows ${JSON.stringify(await rows())}, camera ${await attr('canvas', 'data-camera')}, filter ${await attr('btn-layers', 'data-filter')})`); });
    expect(hidden === '1', 'the layer hidden just before the quit is shown after the restart: the hide was lost with the quit');
    await unringed(JITA);
    return 'hidden after the restart, no ring at Jita, control ringed';
  });

  // ---- system search and the route panel ----------------------------------------------------------------------------------------------------------------
  // Kuharah (30000021) is Pochven: in the pack, not drawn, no gate to the main graph.
  const setValue = (hook: string, text: string): Promise<unknown> =>
    js(`(() => { const i = document.querySelector('[data-t="${hook}"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const keyIn = (hook: string, key: string): Promise<unknown> => js(`document.querySelector('[data-t="${hook}"]').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);
  const count = (hook: string): Promise<number> => js<number>(`document.querySelectorAll('[data-t="${hook}"]').length`);
  const routeNames = (): Promise<string[]> => js<string[]>(`[...document.querySelectorAll('[data-t="route-row"]')].map(r => r.querySelectorAll('span')[0].textContent)`);
  const routeKeys = (): Promise<string[]> => js<string[]>(`[...document.querySelectorAll('[data-t="route-row"]')].map(r => r.querySelector('.map-sec').getAttribute('data-s'))`);
  const yourRoute = async (): Promise<number> => (await rows()).filter(r => r.text.includes('Your route')).length;
  const find = async (from: string, to: string, mode: 'fastest' | 'safest'): Promise<void> => {
    await setValue('route-from', from); await setValue('route-to', to);
    await js(`document.querySelector('[data-t="route-mode"] [data-mode="${mode}"]').click()`);
    await click('route-go');
  };

  check('MPL-search-centres', async () => {
    await mapReady();
    await setValue('search', 'jit');
    await waitFor('search options', 2000, async () => (await count('search-option')) > 0);
    const first = await js<string>(`document.querySelector('[data-t="search-option"] b').textContent`);
    expect(first === 'Jita', `the first option is ${first}`);
    await keyIn('search', 'Enter');
    await waitFor('the canvas centred on Jita', 3000, async () => {
      const p = await screenOf(JITA), r = await canvasRect();
      return Math.abs(p.x - (r.left + r.width / 2)) <= 2 && Math.abs(p.y - (r.top + r.height / 2)) <= 2;
    }, 50);
    await waitFor('the pinned card', 3000, async () => /Jita/.test((await cardText()) ?? ''));
    return 'Jita centred and pinned';
  });
  check('MPL-route-fastest', async () => {
    await click('btn-route');
    await find('Jita', 'Amarr', 'fastest');
    await waitFor('12 route rows', 3000, async () => (await count('route-row')) === 12);
    const names = await routeNames();
    expect(names[0] === 'Jita' && names[11] === 'Amarr', `rows run ${names[0]} to ${names[11]}`);
    expect((await js<string>(`document.querySelector('[data-t="route-jumps"]').textContent`)) === '11', 'the jump count is not 11');
    await waitFor('the Your route layer row', 3000, async () => (await yourRoute()) === 1);
    return '12 rows, Your route listed';
  });
  check('MPL-route-safest', async () => {
    await find('Jita', 'Amarr', 'safest');
    await waitFor('35 route rows', 3000, async () => (await count('route-row')) === 35);
    // The band of each row is its data-s (the display security x 10), not the rounded text: high-sec is 05 and up.
    const keys = await routeKeys();
    expect(keys.length === 35 && keys.every(k => /^\d\d$/.test(k) && Number(k) >= 5), `a row below high-sec: ${keys.filter(k => !(Number(k) >= 5)).join(',') || 'bad key'}`);
    expect((await yourRoute()) === 1, 'the route layer was not replaced');
    return '35 rows, all high-sec';
  });
  check('MPL-route-avoid', async () => {
    await find('Jita', 'Amarr', 'fastest');
    await waitFor('12 route rows', 3000, async () => (await count('route-row')) === 12);
    const fifth = (await routeNames())[4];
    // The current from and to are refused; an unknown name is not added.
    await setValue('route-avoid-add', 'Jita'); await keyIn('route-avoid-add', 'Enter');
    await setValue('route-avoid-add', 'Amarr'); await keyIn('route-avoid-add', 'Enter');
    await setValue('route-avoid-add', 'Nowhereville'); await keyIn('route-avoid-add', 'Enter');
    expect((await count('route-avoid-chip')) === 0, 'from, to or an unknown name was added to the avoid list');
    await setValue('route-avoid-add', fifth); await keyIn('route-avoid-add', 'Enter');
    await setValue('route-avoid-add', fifth); await keyIn('route-avoid-add', 'Enter');
    expect((await count('route-avoid-chip')) === 1, 'the avoid chip is missing or duplicated');
    await click('route-go');
    await waitFor('a route without the fifth system', 3000, async () => { const n = await routeNames(); return n.length > 0 && !n.includes(fifth); });
    expect((await yourRoute()) === 1, 'no Your route row');
    return `${fifth} avoided, ${(await count('route-row'))} rows`;
  });
  check('MPL-route-none', async () => {
    await js(`document.querySelector('[data-t="route-avoid-remove"]').click()`);
    expect((await count('route-avoid-chip')) === 0, 'the chip stayed');
    await find('Jita', 'Kuharah', 'fastest');
    await waitFor('the No route state', 3000, async () => (await js<boolean>(`!document.querySelector('[data-t="route-none"]').hidden`)));
    expect((await count('route-row')) === 0, 'rows are still listed');
    await waitFor('the Your route row to go', 3000, async () => (await yourRoute()) === 0);
    return 'route-none, no Your route row';
  });

  // ---- the busy layer: a consumer renewing markers while the user pans ---------------------------------------------------------------------------------
  /** The consumer of the busy layer: `updateMarkers` 4/s of 25 markers (60 s expiry) from the client page for `ms`; its tally is window.__busy there. */
  const busyClient = (pool: number[], ms: number): Promise<unknown> => host.evalIn(CLIENT, `(() => {
      const S = window.__busy = { calls: 0, codes: {}, done: false }, pool = ${JSON.stringify(pool)}, kinds = ['hostile', 'friendly', 'ping', 'status'];
      let n = 0; const t0 = Date.now();
      const one = async () => {
        const k = n++ % 4, at = Date.now(), markers = [];
        for (let j = 0; j < 25; j++) { const i = k * 25 + j; markers.push({ id: 'u' + i, system: pool[i], kind: kinds[i % 4], count: 1 + (n % 5), text: 'busy ' + i, tags: ['busy'], at, expiresAt: at + 60000 }); }
        S.calls++;
        try { await eveCyno.services.call({ interface: 'evecyno.map', method: 'updateMarkers', params: { layerId: 'busy', markers } }); S.codes.ok = (S.codes.ok || 0) + 1; }
        catch (e) { const c = (e && e.code) || 'other'; S.codes[c] = (S.codes[c] || 0) + 1; }
      };
      const timer = setInterval(() => { if (Date.now() - t0 >= ${ms}) { clearInterval(timer); S.done = true; return; } void one(); }, 250);
      return 'started';
    })()`);
  check('MPL-busy-layer', async () => {
    // 25 s (the follow jump before the drag takes some of it). The client sends updateMarkers 4/s of 25 markers (60 s expiry) over 300 live markers (200 from a setLayer, 100 renewed in rotation); none may be rate_limited.
    // Meanwhile the host pans the map by dragging (sendInputEvent). The numbers are the renderer's own draw WORK per frame (data-frame, blit + overlay), not rAF intervals: FRAME_BUDGET_MS is a draw-work budget.
    // Judged by the canvas's metric (frameBudgetMetric): field 2 minus field 4 on a hardware canvas (the probe's readback is a GPU flush and sync there), field 2 on a software canvas (the readback forces the raster). Frames that rebuilt the cache are excluded (MPL-rebuild-ms records those).
    await mapReady();
    // Back to New Eden at fit (an earlier check left the camera zoomed on Jita, where almost no marker ring is in view): leaving the scene and coming back refits.
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(300);
    // A hidden view has its timers throttled to 1/s, so the client's 4/s loop would not run. The client view goes back, small and visible, in the corner the map does not cover.
    host.placeView(CLIENT, { win, bounds: { x: 950, y: 650, width: 40, height: 40 } });
    host.viewOf(CLIENT)!.setVisible(true);
    const FRAME_BUDGET_MS = (await (new Function('u', 'return import(u)') as (u: string) => Promise<{ FRAME_BUDGET_MS: number }>)(pathToFileURL(path.join(src, 'render', 'engine.js')).href)).FRAME_BUDGET_MS;
    const u = await universe();
    const drawnIds: number[] = [];
    for (const [id, i] of u.byId) if (u.drawn[i] === 1) drawnIds.push(id);
    drawnIds.sort((a, b) => a - b);
    const pick = (n: number, off: number): number[] => Array.from({ length: n }, (_, k) => drawnIds[(off + k * Math.floor(drawnIds.length / n)) % drawnIds.length]);
    const base = pick(200, 1), pool = pick(100, 17);
    const now = Date.now();
    const r0 = await okCall('setLayer', { layerId: 'busy', label: 'Busy', markers: base.map((system, i) => ({ id: `b${i}`, system, kind: 'report', at: now, expiresAt: now + 300_000 })) });
    expect(r0.accepted.markers === 200, `base layer accepted ${r0.accepted.markers}`);
    await waitFor('data-markers 200', 3000, async () => (await mapAttr('data-markers')) === '200');
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
    const started = await busyClient(pool, 25_000);
    expect(started === 'started', 'the client loop did not start');
    // With the layer renewing 4/s, a wheel at a system keeps that system under the cursor (+-2 px), in and out, three times.
    const jita = await screenOf(JITA);
    let wheelDrift = 0;
    for (let k = 0; k < 6; k++) {
      const s0 = Number((await attr('canvas', 'data-camera'))!.split(' ')[0]);
      wheel(jita, k % 2 === 0 ? 200 : -200);
      await waitFor('the wheel to move the camera', 3000, async () => Number((await attr('canvas', 'data-camera'))!.split(' ')[0]) !== s0, 20);
      await sleep(60);
      const q = await screenOf(JITA);
      wheelDrift = Math.max(wheelDrift, Math.abs(q.x - jita.x), Math.abs(q.y - jita.y));
      expect(Math.abs(q.x - jita.x) <= 2 && Math.abs(q.y - jita.y) <= 2, `wheel ${k}: Jita moved from ${jita.x},${jita.y} to ${q.x},${q.y} while the layer was busy`);
    }
    // The camera and the follow ring while the layer renews 4 times a second: one follow jump (a search pick, which centres like a follow does, and the follow ring through the map-test-ring seam, as the fake character is
    // not on in this check). It is one run of the camera, the renewals start none, and the map is idle again.
    await setLvl('full');
    try {
      await probeOn();
      const a0 = (await animNow())?.n ?? 0;
      const jump = await runOf(async () => { await searchPick('Jita', null); await startRing(); }, { still: 600 });
      expect(jump.start !== null && jump.starts === 1 && (await animNow())?.n === a0 + 1, `the follow jump started ${jump.starts} runs (data-anim ${a0} -> ${(await animNow())?.n}) while the layer renewed`);
    } finally { await setLvl('full').catch(() => undefined); }
    // Back to the fit of New Eden for the drag (the wheel left the camera near it, but rings must be in view).
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    await click('tab-universe');
    await waitFor('the universe view', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(300);
    // The rAF interval of the page during the drag: recorded as information only (a headless software raster says little about a real display).
    await js(`window.__raf = { t: [], stop: false }; (function f(ts) { if (window.__raf.stop) return; window.__raf.t.push(ts); requestAnimationFrame(f); })(performance.now()); 0`);
    // Pan by dragging: down, 16 moves of 4 px away, 16 back (every move is a frame), up; repeat for 20 s. Each move polls the frame counter.
    const cr = await canvasRect();
    const cx = Math.round(cr.left + cr.width / 2), cy = Math.round(cr.top + cr.height / 2);
    const wc = host.viewOf(MAP)!.webContents;
    if (!wc.isFocused()) wc.focus();
    expect(METRIC !== null, `the frame metric's inputs are not usable: ${metricIn}`);
    const busyMetric = METRIC!;
    const samples: number[] = [], ringsSeen: number[] = [];   // judged draw ms per frame (busyMetric); marker rings drawn in that frame
    let seen = Number(((await attr('canvas', 'data-frame')) ?? '0 0 0').split(' ')[0]), steps = 0;
    const sample = async (): Promise<void> => {
      const [n, ms, rings, rb] = ((await attr('canvas', 'data-frame')) ?? '0 0 0').split(' ').map(Number);
      if (n > seen) { seen = n; samples.push(judgedMs(busyMetric, ms, rb)); ringsSeen.push(rings); }
    };
    const t0 = Date.now(), cam0 = await attr('canvas', 'data-camera');
    let camMid: string | null = null;
    const camOf = async (): Promise<number[]> => (await attr('canvas', 'data-camera'))!.split(' ').map(Number);
    let trackErr = 0, tracked = 0;
    while (Date.now() - t0 < 20_000) {
      const camDown = await camOf();
      mapInput({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
      for (let k = 1; k <= 32; k++) {
        const d = k <= 16 ? k : 32 - k;
        const prev = (await attr('canvas', 'data-camera'))!;
        mapInput({ type: 'mouseMove', x: cx + d * 4, y: cy + d * 2, globalX: cx + d * 4, globalY: cy + d * 2, movementX: k <= 16 ? 4 : -4, movementY: k <= 16 ? 2 : -2, modifiers: ['leftbuttondown'] });
        steps++;
        await waitFor('the camera to follow the cursor', 500, async () => (await attr('canvas', 'data-camera')) !== prev, 2).catch(() => undefined);
        // The point grabbed at mouse-down stays under the cursor: the camera has moved by exactly the cursor's offset.
        const cam = await camOf();
        trackErr = Math.max(trackErr, Math.abs(cam[1] - camDown[1] - d * 4), Math.abs(cam[2] - camDown[2] - d * 2), Math.abs(cam[0] - camDown[0]) * 1e3);
        tracked++;
        await sample();
        if (k === 16 && camMid === null) camMid = await attr('canvas', 'data-camera');
      }
      mapInput({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
      await sample();
    }
    await waitFor('the client loop to end', 12_000, async () => (await host.evalIn(CLIENT, `window.__busy.done`)) === true);
    await waitFor('every call answered', 5000, async () => { const b = await host.evalIn(CLIENT, `window.__busy`) as { calls: number; codes: Record<string, number> }; return Object.values(b.codes).reduce((a, c) => a + c, 0) === b.calls; });
    const busy = await host.evalIn(CLIENT, `window.__busy`) as { calls: number; codes: Record<string, number> };
    await js(`document.querySelector('[data-t="canvas"]').removeAttribute('data-probe')`);
    const limited = busy.codes.rate_limited ?? 0, okCalls = busy.codes.ok ?? 0;
    expect(camMid !== null && camMid !== cam0, 'the drag did not move the camera: the pans were not real');
    expect(tracked >= 600 && trackErr <= 2, `the grabbed point left the cursor by up to ${trackErr.toFixed(2)} px over ${tracked} moves`);
    const raf = await js<number[]>(`(() => { window.__raf.stop = true; const t = window.__raf.t, d = []; for (let i = 1; i < t.length; i++) d.push(t[i] - t[i - 1]); return d; })()`);
    raf.sort((a, b) => a - b);
    console.log(`INFO MPL-busy-layer rAF interval during the drag: p50 ${raf[raf.length >> 1]?.toFixed(1)} ms, p95 ${raf[Math.min(raf.length - 1, Math.ceil(raf.length * 0.95) - 1)]?.toFixed(1)} ms, max ${raf[raf.length - 1]?.toFixed(1)} ms (n ${raf.length}, information only)`);
    expect(limited === 0, `${limited} of ${busy.calls} calls were rate_limited`);
    expect(busy.calls >= 75 && okCalls === busy.calls, `${busy.calls} calls, ${okCalls} ok, codes ${JSON.stringify(busy.codes)}`);
    const live = await mapAttr('data-markers');
    expect(live === '300', `${live} live markers, want 300`);
    expect(samples.length >= 100, `only ${samples.length} frames sampled from ${steps} drag steps`);
    // The frames must have had work to do: most of the 300 markers' rings are in view at fit (the renderer counts the rings it drew).
    ringsSeen.sort((a, b) => a - b);
    const ringsP50 = ringsSeen[ringsSeen.length >> 1], ringsMin = ringsSeen[0];
    expect(ringsP50 >= 100, `only ${ringsP50} marker rings drawn per frame (min ${ringsMin}): the measured view is nearly empty`);
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)];
    const dpr = await js<number>(`devicePixelRatio`);
    if (dpr > 1) expect(p95 <= FRAME_BUDGET_MS, `${busyMetric} p95 ${p95} ms, budget ${FRAME_BUDGET_MS} (n ${samples.length}, ${metricIn})`);
    await okCall('clearLayer', { layerId: 'busy' });
    await waitFor('data-markers 0', 3000, async () => (await mapAttr('data-markers')) === '0');
    return `wheel drift <= ${wheelDrift} px, grabbed point <= ${trackErr.toFixed(2)} px, ${busy.calls} calls, rate_limited ${limited}, 300 live markers, ${busyMetric} p50 ${samples[samples.length >> 1]} ms p95 ${p95} ms max ${samples[samples.length - 1]} ms of ${FRAME_BUDGET_MS}${dpr > 1 ? '' : ' (no budget at dpr 1)'} (n ${samples.length}, ${steps} drag steps), rings drawn p50 ${ringsP50} min ${ringsMin}`;
  });

  // ---- memory: information, with loose sanity bounds -----------------------------------------------------------------------------------------------------
  const MIB = 1024;   // Electron reports KiB
  const mapMem = (): { ws: number; priv: number | null } => {
    const pid = host.pids().get(MAP), m = app.getAppMetrics().find(x => x.pid === pid);
    if (!m) throw new Error('no process metrics for the map renderer');
    let priv: number | null = m.memory.privateBytes === undefined ? null : Math.round(m.memory.privateBytes / MIB);   // Electron reports it on Windows only
    if (priv === null && process.platform === 'linux') {   // the kernel's own figure: private clean + private dirty pages of the process
      try { const kb = (k: string): number => Number(new RegExp(`^${k}:\\s+(\\d+) kB`, 'm').exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? NaN); priv = Math.round((kb('Private_Clean') + kb('Private_Dirty')) / MIB); if (!Number.isFinite(priv)) priv = null; } catch { priv = null; }
    }
    return { ws: Math.round(m.memory.workingSetSize / MIB), priv };
  };
  const fmtMem = (m: { ws: number; priv: number | null }): string => `working set ${m.ws} MiB, private ${m.priv === null ? 'n/a' : `${m.priv} MiB`}`;
  const pickDrawn = async (n: number, off: number): Promise<number[]> => {
    const u = await universe(), ids: number[] = [];
    for (const [id, i] of u.byId) if (u.drawn[i] === 1) ids.push(id);
    ids.sort((a, b) => a - b);
    return Array.from({ length: n }, (_, k) => ids[(off + k * Math.floor(ids.length / n)) % ids.length]);
  };
  check('MPL-memory', async () => {
    // The map renderer's memory with the 200-marker layer drawn, at dpr 1 and (through the DevTools protocol) at dpr 1.5: printed as INFO lines for the record; the only bounds are sanity
    // (a number was read; under 1.5 GiB). The spike's figure is 17 MiB of heap for the decoded universe; the canvases add about 2 x 25.6 MB at dpr 2.
    await mapReady();
    const now = Date.now();
    await okCall('setLayer', { layerId: 'mem', label: 'Mem', markers: (await pickDrawn(200, 3)).map((system, i) => ({ id: `m${i}`, system, kind: 'report', at: now, expiresAt: now + 600_000 })) });
    await waitFor('data-markers 200', 3000, async () => (await mapAttr('data-markers')) === '200');
    await sleep(1500);
    const r0 = await canvasRect(), a = mapMem();
    expect(a.ws > 20 && a.ws < 1536, `the map renderer's working set reads ${a.ws} MiB`);
    console.log(`INFO MPL-memory dpr ${r0.dpr}, 200 markers: ${fmtMem(a)} (information only)`);
    let b: { ws: number; priv: number | null } | null = null;
    if (r0.dpr === 1) {
      const dbg = host.viewOf(MAP)!.webContents.debugger;
      dbg.attach('1.3');
      try {
        const size = await js<{ w: number; h: number }>(`({ w: innerWidth, h: innerHeight })`);
        await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 1.5, mobile: false });
        await waitFor('the page at dpr 1.5', 3000, async () => (await canvasRect()).dpr === 1.5, 20);
        await sleep(1500);
        b = mapMem();
        expect(b.ws > 20 && b.ws < 1536, `the map renderer's working set reads ${b.ws} MiB at dpr 1.5`);
        console.log(`INFO MPL-memory dpr 1.5, 200 markers: ${fmtMem(b)} (information only)`);
        await dbg.sendCommand('Emulation.clearDeviceMetricsOverride');
        await waitFor('the page back at dpr 1', 3000, async () => (await canvasRect()).dpr === 1, 20);
      } finally { try { dbg.detach(); } catch { /* gone */ } }
    }
    // The widened cache of an ease (its size is data-anim's area, capped at 2x the normal cache), the second bitmap of a fade (about 26 MB at 1600x1000 and dpr 2), and both released afterwards.
    let note = '';
    await setLvl('full');
    try {
      const t = await prepareNear(), cr = await canvasRect(), normal = (cr.width + 128) * (cr.height + 128) * cr.dpr * cr.dpr;
      let during: { ws: number; priv: number | null } | null = null, fadeMem: { ws: number; priv: number | null } | null = null;
      const e = await runOf(() => searchPick(t.near), { still: 400, onStart: () => { during = mapMem(); } });
      await expectMove(e, 'full', 'memory ease');
      const area = Number(e.start!.kv.area);
      expect(e.start!.mode === 'ease' && area <= 2 * normal, `the ease's cache is ${area} device px, the cap is 2 x ${Math.round(normal)}`);
      console.log(`INFO MPL-memory ease: cache ${area} device px (${(area * 4 / 1e6).toFixed(1)} MB at 4 B per px; normal ${Math.round(normal)} px, cap ${2 * Math.round(normal)} px; the longest side is capped at 8192 device px too): ${fmtMem(during!)} at the start of the ease (information only)`);
      await home();
      const f = await runOf(() => searchPick(t.far), { still: 400, onStart: () => { fadeMem = mapMem(); } });
      const bmp = cr.backing * cr.backingH * 4 / 1e6;
      console.log(`INFO MPL-memory cross-fade: second bitmap ${cr.backing} x ${cr.backingH} = ${bmp.toFixed(1)} MB: ${fmtMem(fadeMem!)} at the start of the fade (information only)`);
      expect(f.start?.mode === 'fade', `the memory cross-fade is ${JSON.stringify(f.start)}`);
      await home();
      await sleep(1500);
      const rel = mapMem();
      console.log(`INFO MPL-memory after the ease and the fade (bitmaps released): ${fmtMem(rel)} (information only)`);
      note = `; ease cache ${(area * 4 / 1e6).toFixed(1)} MB, fade bitmap ${bmp.toFixed(1)} MB, after ${fmtMem(rel)}`;
    } finally { await probeOff().catch(() => undefined); await refit().catch(() => undefined); await setLvl('full').catch(() => undefined); }
    await okCall('clearLayer', { layerId: 'mem' });
    await waitFor('data-markers 0', 3000, async () => (await mapAttr('data-markers')) === '0');
    return `dpr ${r0.dpr}: ${fmtMem(a)}${b ? `; dpr 1.5: ${fmtMem(b)}` : ''}${note}`;
  });
  check('MPL-soak', async () => {
    // Not part of the default run (the driver is `npm run test:map-soak`): MPL_SOAK_S seconds (default 300) of the busy consumer plus a drag every 2 s over a 200-marker layer, with a
    // forced GC (DevTools HeapProfiler.collectGarbage) before the first and after each 30 s sample. The JS heap growth over the run is INFO with a loose bound (64 MiB): a leak in
    // the store, the card or the redraw path grows without end, a steady state does not.
    await mapReady();
    host.placeView(CLIENT, { win, bounds: { x: 950, y: 650, width: 40, height: 40 } });
    host.viewOf(CLIENT)!.setVisible(true);
    const soakS = Number(process.env.MPL_SOAK_S ?? 300), now = Date.now();
    const pool = await pickDrawn(100, 17);
    await okCall('setLayer', { layerId: 'busy', label: 'Busy', markers: (await pickDrawn(200, 1)).map((system, i) => ({ id: `b${i}`, system, kind: 'report', at: now, expiresAt: now + 3_600_000 })) });
    await waitFor('data-markers 200', 3000, async () => (await mapAttr('data-markers')) === '200');
    const dbg = host.viewOf(MAP)!.webContents.debugger;
    dbg.attach('1.3');
    try {
      await dbg.sendCommand('HeapProfiler.enable');
      const heap = async (): Promise<number> => {
        await dbg.sendCommand('HeapProfiler.collectGarbage');
        const h = await dbg.sendCommand('Runtime.getHeapUsage') as { usedSize: number };
        return Math.round(h.usedSize / MIB / MIB * 10) / 10;
      };
      const universeNames = new Map<number, string>();
      { const u0 = await universe(); for (const [id, i] of u0.byId) universeNames.set(id, u0.names[i]); }
      const h0 = await heap(), m0 = mapMem();
      expect(h0 > 1, `the map's JS heap reads ${h0} MiB`);
      expect((await busyClient(pool, soakS * 1000)) === 'started', 'the client loop did not start');
      const cr = await canvasRect(), cx = Math.round(cr.left + cr.width / 2), cy = Math.round(cr.top + cr.height / 2), series: number[] = [];
      if (!host.viewOf(MAP)!.webContents.isFocused()) host.viewOf(MAP)!.webContents.focus();
      await setLvl('full');   // test builds run at Off: the picks below must ease and fade
      await refit();
      await probeOn();   // data-anim: the modes of the picks are recorded below
      await js(REC_INSTALL);
      await searchPick('Jita', null);
      const targets = ['Jita', ((await okCall('systemsWithin', { id: JITA, jumps: 1 })) as { systems: { id: number; jumps: number }[] }).systems.filter(x => x.jumps === 1).map(x => (universeNames.get(x.id) ?? ''))[0]];
      let pickN = 0;
      const t0 = Date.now();
      let nextSample = t0 + 30_000;
      while (Date.now() - t0 < soakS * 1000) {
        mapInput({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
        for (let k = 1; k <= 16; k++) { mapInput({ type: 'mouseMove', x: cx + k * 4, y: cy + k * 2, globalX: cx + k * 4, globalY: cy + k * 2, movementX: 4, movementY: 2, modifiers: ['leftbuttondown'] }); await sleep(15); }
        mapInput({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
        wheel({ x: cx, y: cy }, 120);
        await sleep(100);
        wheel({ x: cx, y: cy }, -120);
        if (targets[1]) await searchPick(targets[pickN++ % 2], null);   // a near search pick every ~2 s: the drag above is where it drags today 
        await sleep(1500);
        if (Date.now() >= nextSample) { series.push(await heap()); nextSample += 30_000; }
      }
      await waitFor('the client loop to end', 5000, async () => (await host.evalIn(CLIENT, `window.__busy.done`)) === true);
      const busy = await host.evalIn(CLIENT, `window.__busy`) as { calls: number; codes: Record<string, number> };
      const soakRec = await recRead(), modes: Record<string, number> = {};
      for (const [, v] of soakRec.a) { const a = parseAnim(v); if (a && !a.idle) modes[a.mode] = (modes[a.mode] ?? 0) + 1; }
      await js(`window.__rec.obs.disconnect(); 0`).catch(() => undefined);
      console.log(`INFO MPL-soak camera runs of the picks: ${JSON.stringify(modes)}`);
      const h1 = await heap(), m1 = mapMem(), growth = Math.round((h1 - h0) * 10) / 10;
      console.log(`INFO MPL-soak ${soakS} s busy, ${busy.calls} calls ${JSON.stringify(busy.codes)}: JS heap ${h0} MiB -> ${h1} MiB after a forced GC (growth ${growth} MiB; samples every 30 s: ${series.join(' ')}); start ${fmtMem(m0)}, end ${fmtMem(m1)}`);
      expect((busy.codes.ok ?? 0) === busy.calls, `the consumer's calls: ${JSON.stringify(busy.codes)}`);
      expect(growth <= 64, `the JS heap grew ${growth} MiB over ${soakS} s of the busy layer after a forced GC (loose bound 64 MiB)`);
      return `heap growth ${growth} MiB over ${soakS} s`;
    } finally { try { dbg.detach(); } catch { /* gone */ } await setLvl('full').catch(() => undefined); }
  });

  check('MPL-route-undrawn', async () => {
    // Pochven (Kuharah 30000021 and its neighbours) is in the pack and not drawn: a route between two of its systems has no place on the map, so the panel
    // says No route and draws nothing (it used to list rows, and the Your route layer then dropped the route as not_drawn).
    const u = await universe();
    const pochven = [...u.byId].filter(([id, i]) => id < 31000000 && u.drawn[i] === 0).map(([, i]) => u.names[i]);
    expect(pochven.length >= 2 && pochven.includes('Kuharah'), `${pochven.length} undrawn systems`);
    const other = pochven.find(n => n !== 'Kuharah')!;
    await find('Kuharah', other, 'fastest');
    await waitFor('the No route state', 3000, async () => (await js<boolean>(`!document.querySelector('[data-t="route-none"]').hidden`)));
    expect((await count('route-row')) === 0, 'rows are listed for a route between undrawn systems');
    expect((await yourRoute()) === 0, 'a Your route row exists for undrawn systems');
    return 'route-none, no Your route row';
  });
  check('MPL-typeahead', async () => {
    // From, To and Avoid (and the top box) drop a list after the first character: at most 8 rows, the best match first, security and region on each row.
    await mapReady();
    const names = (box: string): Promise<string[]> => js<string[]>(`[...document.querySelectorAll('[data-for="${box}"] [role="option"] b')].map(b => b.textContent)`);
    const listed = (box: string): Promise<boolean> => js<boolean>(`!document.querySelector('[data-for="${box}"]').hidden`);
    for (const box of ['route-from', 'route-to']) {
      await setValue(box, 'C-N');
      await waitFor(`${box} options`, 2000, async () => (await names(box)).length > 0);
      const n = await names(box);
      expect(n.length <= 8 && n[0] === 'C-N4OD', `${box}: first row ${n[0]} of ${n.length}`);
      expect((await js<string>(`document.querySelector('[data-t="${box}"]').getAttribute('aria-expanded')`)) === 'true', `${box}: aria-expanded is not true`);
      const row = await js<{ sec: string; key: string | null; reg: string }>(`(() => { const li = document.querySelector('[data-for="${box}"] [role="option"]'); return { sec: li.querySelector('.map-sec').textContent, key: li.querySelector('.map-sec').getAttribute('data-s'), reg: li.querySelector('.map-reg').textContent }; })()`);
      expect(/^-?\d\.\d$/.test(row.sec) && /^\d\d$/.test(row.key ?? '') && row.reg.length > 0, `${box}: the first row lacks security or region: ${JSON.stringify(row)}`);
      await keyIn(box, 'ArrowDown');
      const act = await js<string | null>(`document.querySelector('[data-t="${box}"]').getAttribute('aria-activedescendant')`);
      const first = await js<string>(`document.querySelector('[data-for="${box}"] [role="option"]').id`);
      expect(act === first, `${box}: aria-activedescendant ${act} is not the first row ${first}`);
      await keyIn(box, 'Enter');
      expect((await js<string>(`document.querySelector('[data-t="${box}"]').value`)) === 'C-N4OD' && !(await listed(box)), `${box}: ArrowDown+Enter did not fill C-N4OD and close the list`);
    }
    // Escape closes, a blur closes, a click picks, no match is one row that cannot be picked.
    await setValue('route-from', 'jit');
    await waitFor('options for jit', 2000, async () => (await names('route-from')).length > 0);
    await keyIn('route-from', 'Escape');
    expect(!(await listed('route-from')), 'Escape did not close the list');
    await setValue('route-from', 'jit');
    await js(`document.querySelector('[data-t="route-from"]').dispatchEvent(new Event('blur'))`);
    expect(!(await listed('route-from')), 'blur did not close the list');
    await setValue('route-from', 'jit');
    await js(`document.querySelector('[data-for="route-from"] [role="option"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
    expect((await js<string>(`document.querySelector('[data-t="route-from"]').value`)) === 'Jita', 'a click on the first row did not fill Jita');
    await setValue('route-from', 'Zzzzq');
    expect((await js<number>(`document.querySelectorAll('[data-for="route-from"] [role="option"]:not([aria-disabled])').length`)) === 0 && (await js<string>(`document.querySelector('[data-for="route-from"] .map-opt-none').textContent`)).startsWith('No system named'), 'the no-match row is missing');
    await keyIn('route-from', 'Enter');
    expect((await js<string>(`document.querySelector('[data-t="route-from"]').value`)) === 'Zzzzq' && !(await listed('route-from')), 'Enter on the no-match row changed the box or left the list open');
    // an exact name and Enter (no row highlighted): the page reads the name, the list closes and does not cover the form
    await setValue('route-from', 'Jita');
    await waitFor('options for Jita', 2000, async () => (await names('route-from')).length > 0);
    await keyIn('route-from', 'Enter');
    expect(!(await listed('route-from')), 'the list stayed open after Enter on an exact name');
    // Avoid: the same list; a picked row is added as a chip.
    await setValue('route-from', 'Jita'); await setValue('route-to', 'Amarr');
    await setValue('route-avoid-add', 'Perim');
    await waitFor('avoid options', 2000, async () => (await names('route-avoid-add')).length > 0);
    expect((await names('route-avoid-add'))[0] === 'Perimeter', `avoid: first row ${(await names('route-avoid-add'))[0]}`);
    await keyIn('route-avoid-add', 'ArrowDown'); await keyIn('route-avoid-add', 'Enter');
    expect((await count('route-avoid-chip')) === 1, 'the avoid pick did not add a chip');
    await js(`document.querySelector('[data-t="route-avoid-remove"]').click()`);
    // an exact name and Enter in Avoid adds the chip, empties the box and leaves no stale list
    await setValue('route-avoid-add', 'Perimeter');
    await waitFor('avoid options for Perimeter', 2000, async () => (await names('route-avoid-add')).length > 0);
    await keyIn('route-avoid-add', 'Enter');
    expect((await count('route-avoid-chip')) === 1 && !(await listed('route-avoid-add')) && (await js<number>(`document.querySelectorAll('[data-for="route-avoid-add"] [role="option"]').length`)) === 0, 'Enter on an exact name left a stale list in Avoid');
    await js(`document.querySelector('[data-t="route-avoid-remove"]').click()`);
    // The top box keeps its own list.
    await setValue('search', 'C-N');
    await waitFor('search options', 2000, async () => (await count('search-option')) > 0);
    expect((await js<string>(`document.querySelector('[data-t="search-option"] b').textContent`)) === 'C-N4OD', 'the top box lost its first row');
    await keyIn('search', 'Escape');
    return 'From, To, Avoid and the top box: 8 rows at most, C-N4OD first, keys and clicks work';
  });
  check('MPL-universe-legible', async () => {
    // New Eden at fit on a 900 x 600 stage: 5228 stars must not fuse into blobs. System ink = pixels that are mostly one of the three band colours (labels are off at fit, so the
    // node colours are the band tokens); gates (--map-gate) and the ground are not ink. Measured on a real capture: the share of canvas pixels that is ink, the connected components
    // of the ink mask (4-connected, device pixels) and the largest one. Before the radius scaled with the zoom (r = 3 px at a 2.8 px star spacing): see the report.
    await mapReady();
    console.log(`INFO MPL-universe-legible bar ${await js<string>(`(() => { const b = document.querySelector('.map-bar').getBoundingClientRect(); const t = document.querySelector('.map-tools').getBoundingClientRect(); return b.width + ' x ' + b.height + ', tools ' + t.width + ' at y ' + t.top; })()`)}`);
    await js(`(() => { const c = document.querySelector('[data-t="canvas"]'); c.style.removeProperty('--map-gate'); c.style.removeProperty('--map-stub'); })()`);
    host.themeFor = () => ({ ...theme('dark'), name: `Cyno ${++themeSeq}` });   // the dark theme, whatever an earlier theme check left (the counts differ by theme); the page may find nothing to rebuild
    host.broadcast('theme.changed', id => host.themeOf(id));
    await sleep(600);
    for (const b of ['btn-route', 'btn-layers']) if ((await attr(b, 'aria-pressed')) === 'true') await click(b);   // a side panel takes 260 px of the stage
    placeMap({ x: 0, y: 0, width: 900, height: 600 });
    await waitFor('the 900 px canvas', 5000, async () => (await canvasRect()).width > 850);
    await click('tab-universe');   // a fresh fit on the new size
    // A floor kept on purpose: it also guards against an early blank-but-stable canvas; the settle loop below confirms stability after it.
    await sleep(700);
    const ground = rgbOf(await token('--map-ground'));   // an earlier theme check may have left another ground
    const bands = (await Promise.all(['--map-node-high', '--map-node-low', '--map-node-null'].map(token))).map(rgbOf);
    // The measurement needs the settled frame, and the stars must be projected with the camera of that frame. The old check took one capture 700 ms after the fit and read the
    // camera after the analysis: one Windows run measured 4043 components, largest 29 px, 431 missing and 1 fused star where every other run there measured 4042, 37 px, 441 and 0,
    // and without the 700 ms wait it measured an empty canvas in 3 of 4 Linux runs. So the camera and the page's rebuild count (data-rebuild) are read on both sides of each
    // capture, and a capture counts only when the next one, 250 ms later, is the same pixels under the same camera.
    const uni2 = await universe();
    const starsFor = new Map<string, { stars: { x: number; y: number }[]; lonely: boolean[] }>();   // per data-camera: the O(n^2) neighbour scan runs once per camera
    const measure = async () => {
      const camA = `${await attr('canvas', 'data-camera')} | ${await attr('canvas', 'data-rebuild')}`;   // the camera and the page's rebuild count and time
      const img = await captureView(), r = await canvasRect();
      const camB = `${await attr('canvas', 'data-camera')} | ${await attr('canvas', 'data-rebuild')}`;
      const f = img.getSize().width / r.view, { width, height } = img.getSize(), bmp = img.toBitmap();
      const x0 = Math.floor(r.left * f), x1 = Math.min(width, Math.ceil((r.left + r.width) * f)), y0 = Math.floor(r.top * f), y1 = Math.min(height, Math.ceil((r.top + r.height) * f));
      const h = crypto.createHash('sha256');
      for (let y = y0; y < y1; y++) h.update(bmp.subarray((y * width + x0) * 4, (y * width + x1) * 4));
      const pixels = h.digest('hex');
      const W = x1 - x0, H = y1 - y0, mask = new Uint8Array(W * H);
      let ink = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = ((y0 + y) * width + x0 + x) * 4, px = [bmp[o + 2], bmp[o + 1], bmp[o]];
        if (bands.some(b => { const { t, resid } = tint(px, b, ground); return t >= 0.5 && resid <= 40; })) { mask[y * W + x] = 1; ink++; }
      }
      let comps = 0, largest = 0;
      const comp = new Int32Array(W * H), stack: number[] = [];   // component number per ink pixel, 0 for none
      for (let i = 0; i < mask.length; i++) {
        if (mask[i] !== 1) continue;
        comps++; let size = 0; mask[i] = 2; comp[i] = comps; stack.push(i);
        while (stack.length) {
          const k = stack.pop()!; size++;
          const x = k % W, y = (k - x) / W;
          for (const j of [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, y > 0 ? k - W : -1, y < H - 1 ? k + W : -1]) if (j >= 0 && mask[j] === 1) { mask[j] = 2; comp[j] = comps; stack.push(j); }
        }
        if (size > largest) largest = size;
      }
      // The requirement that can be met: a star with no other star within 3 css px must never share a blob with another star. Each star is looked up at its projected place (the 3 x 3
      // device pixels around it); a star whose own pixels are not ink at all is "missing" (too faint to see), and a minority is allowed (0 alone, 9 % after the other checks: leftover layers dim some stars below the ink threshold); the fused count is the assertion.
      const camera = camB.split(' | ')[0];
      let sl = starsFor.get(camera);
      if (!sl) {
        const cam = camera.split(' ').map(Number), stars: { x: number; y: number }[] = [];
        for (let i = 0; i < uni2.drawn.length; i++) if (uni2.drawn[i]) stars.push({ x: uni2.x2[i] * cam[0] + cam[1], y: -uni2.y2[i] * cam[0] + cam[2] });   // canvas css px
        sl = { stars, lonely: stars.map((a, i) => { for (let j = 0; j < stars.length; j++) if (j !== i && Math.hypot(a.x - stars[j].x, a.y - stars[j].y) < 3) return false; return true; }) };
        starsFor.set(camera, sl);
      }
      const { stars, lonely } = sl;
      const owner = new Map<number, number>();   // blob -> stars in it
      const blobOf = stars.map(a => {
        const cx = Math.round(a.x * r.dpr), cy = Math.round(a.y * r.dpr);
        for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const x = cx + dx, y = cy + dy;
          if (x >= 0 && y >= 0 && x < W && y < H && comp[y * W + x] > 0) return comp[y * W + x];
        }
        return 0;
      });
      for (const b of blobOf) if (b > 0) owner.set(b, (owner.get(b) ?? 0) + 1);
      const lonelyN = lonely.filter(Boolean).length;
      // A star counts as fused only when its OWN centre pixel is ink: a faint lonely star can otherwise be put in a neighbour's blob by the 3 x 3 lookup (a measurement artefact, 1 of 130 on one Windows run).
      const ownInk = stars.map(a => { const x = Math.round(a.x * r.dpr), y = Math.round(a.y * r.dpr); return x >= 0 && y >= 0 && x < W && y < H && comp[y * W + x] > 0; });
      // A lonely star with no ink at its own centre is too faint to see even when the 3 x 3 lookup landed in a neighbour's blob: it is missing, not fused and not found.
      const missing = blobOf.filter((b, i) => b === 0 || (lonely[i] && !ownInk[i])).length;
      const fusedIdx = blobOf.flatMap((b, i) => lonely[i] && ownInk[i] && b > 0 && (owner.get(b) ?? 0) > 1 ? [i] : []);
      const fused = fusedIdx.length;
      const fusedInfo = fusedIdx.slice(0, 5).map(i => { let nn = Infinity; for (let j = 0; j < stars.length; j++) if (j !== i) nn = Math.min(nn, Math.hypot(stars[i].x - stars[j].x, stars[i].y - stars[j].y)); return `star ${i} nearest neighbour ${nn.toFixed(2)} css px, blob ${blobOf[i]} of ${owner.get(blobOf[i])} stars`; }).join('; ');
      const share = ink / (W * H);
      return { r, camA, camB, pixels, ink, share, comps, largest, lonelyN, fused, missing, starN: stars.length, line: `ink ${(share * 100).toFixed(2)} % of the canvas, ${comps} ink components, largest ${largest} px (5228 stars; ${lonelyN} with no neighbour within 3 css px, ${fused} of them fused${fusedInfo ? ` (${fusedInfo})` : ''}, ${missing} stars not found as ink)` };
    };
    let m = await measure(), settled = false;
    for (let i = 0; i < 8 && !settled; i++) {
      await sleep(250);
      const next = await measure();
      settled = next.pixels === m.pixels && next.camA === next.camB && next.camA === m.camB;
      if (!settled) console.log(`INFO MPL-universe-legible capture ${i + 1} not settled (${next.pixels === m.pixels ? 'same' : 'other'} pixels, camera | rebuild ${m.camB} then ${next.camA} / ${next.camB}, page ${await js<string>('document.visibilityState')}): before it ${m.line}`);
      m = next;
    }
    expect(settled, `the canvas did not settle in 9 captures 250 ms apart (last: ${m.line})`);
    const { r, share, comps, largest, lonelyN, fused, missing, starN } = m;
    console.log(`INFO MPL-universe-legible ${r.width} x ${r.height} css px at dpr ${r.dpr}, ${await mapAttr('data-markers')} markers live: ${m.line}`);
    placeMap(bounds);
    // Measured on this stage: before 12.67 % ink, 30 components, largest 12388 px; after 2.71 %, 4169, 29 px (dpr 1). The bounds leave room for the anti-aliasing at other scales.
    expect(share < 0.05, `${(share * 100).toFixed(2)} % of the canvas is star ink at fit (bound 5 %)`);
    const minComps = r.dpr >= 2 ? 4000 : 3500;   // about 85 % of the dark-theme measurements (4169 at dpr 1, 4761 at dpr 2)
    expect(comps >= minComps, `only ${comps} separate star blobs for 5228 stars (bound ${minComps})`);
    expect(lonelyN >= 50, `only ${lonelyN} stars have no neighbour within 3 css px: the measurement is off`);
    expect(fused === 0, `${fused} of ${lonelyN} stars that are 3 css px or more from every other star share a blob with another star`);
    expect(missing <= starN * 0.15, `${missing} of ${starN} stars are not ink at their place (the lookup or the drawing is off)`);
    expect(largest <= 200 * r.dpr * r.dpr, `the largest blob is ${largest} px (bound ${200 * r.dpr * r.dpr})`);
    return `ink ${(share * 100).toFixed(2)} %, ${comps} components, largest ${largest} px`;
  });
  check('MPL-start-region', async () => {
    // The map opens on the last viewed region (saved in the prefs); a first run (the defaults) opens New Eden. The reload is the restart.
    await mapReady();
    await sleep(700);
    const prefs = await (new Function('u', 'return import(u)') as (u: string) => Promise<{ defaultPrefs(): Record<string, unknown>; PREFS_KEY: string }>)(pathToFileURL(path.join(src, 'app', 'prefs.js')).href);
    const reopen = async (value: unknown): Promise<void> => {
      await js(`eveCyno.storage.set({ key: ${JSON.stringify(prefs.PREFS_KEY)}, value: ${JSON.stringify(value)} })`);
      const epoch0 = await mapAttr('data-epoch');
      void host.evalIn(MAP, `location.reload()`).catch(() => undefined);
      await waitFor('the reloaded map', 15_000, async () => { const e = await mapAttr('data-epoch'); return (await mapAttr('data-state')) === 'ready' && !!e && e !== epoch0; });
      await sleep(300);
    };
    const FORGE_ID = 10000002;
    await reopen({ ...prefs.defaultPrefs(), view: 'universe', regionId: FORGE_ID });
    await waitFor('the map to open on a region', 5000, async () => (await attr('map', 'data-view')) === 'region');
    expect((await js<string>(`document.querySelector('[data-t="tab-region"]').textContent`)) === 'The Forge', 'the region tab is not The Forge');
    expect((await js<string>(`document.querySelector('[data-t="tab-region"]').getAttribute('aria-selected')`)) === 'true', 'the region tab is not selected');
    await click('tab-universe');
    await waitFor('New Eden by hand', 3000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    await sleep(700);
    const kept = await js<{ view: string; regionId: number | null }>(`eveCyno.storage.get({ key: ${JSON.stringify(prefs.PREFS_KEY)} })`);
    expect(kept.view === 'universe' && kept.regionId === FORGE_ID, `the New Eden tab dropped the last region: ${JSON.stringify(kept)}`);
    await reopen(prefs.defaultPrefs());
    await waitFor('New Eden on a first run', 5000, async () => (await attr('map', 'data-view')) === 'universe' && (await attr('map', 'data-nodes')) === '5228');
    return 'a saved region opens, the New Eden tab keeps it, the defaults open New Eden';
  });
  check('MPL-jump-bridges', async () => {
    // The Jump bridge network setting (set through the host's own settings store, as the Settings page does): a bridge shortens C-N4OD to Jita from 30 jumps to 2, the row it
    // enters by is badged JB, the hop is drawn on the network's arc in --map-route-user on the canvas; the switch off restores the gate route; the service route follows only when asked.
    host.viewOf(CLIENT)!.setVisible(false);   // a covered map page draws no frames
    await mapReady();
    const text = (hook: string): Promise<string> => js<string>(`document.querySelector('[data-t="${hook}"]').textContent`);
    const hidden = (hook: string): Promise<boolean> => js<boolean>(`document.querySelector('[data-t="${hook}"]').hidden`);
    expect((await text('route-jb-count')) === '0 loaded' && !(await hidden('route-jb-hint')) && (await attr('route-jb', 'aria-disabled')) === 'true', 'with no bridges the switch is disabled with the hint');
    await host.contributions.setSettings(MAP, { jumpBridges: '1047005323995 C-N4OD --> Perimeter\nBadName --> Jita\n# comment' });
    await waitFor('1 loaded', 3000, async () => (await text('route-jb-count')) === '1 loaded');
    expect((await attr('route-jb', 'aria-disabled')) === 'false' && (await hidden('route-jb-hint')), 'the switch is enabled and the hint gone');
    expect((await text('route-jb-skipped')) === '1 line skipped' && ((await attr('route-jb-skipped', 'title')) ?? '').includes('line 2'), `skipped note: ${await text('route-jb-skipped')}`);
    expect((await attr('route-jb', 'aria-checked')) === 'true', 'the switch is on by default');
    const jbHits = (tok = '--map-jb', box?: { x0: number; y0: number; x1: number; y1: number }): Promise<number> => colourHits(tok, box);
    await find('C-N4OD', 'Jita', 'fastest');
    await waitFor('the 3 rows of the bridged route', 3000, async () => (await count('route-row')) === 3);
    expect((await text('route-jumps')) === '2' && (await text('route-bridges')).includes('1 by bridge'), `header ${await text('route-jumps')} ${await text('route-bridges')}`);
    expect((await count('route-jb-badge')) === 1 && (await routeNames()).join() === 'C-N4OD,Perimeter,Jita', 'one JB badge, on Perimeter');
    expect((await js<boolean>(`document.querySelectorAll('[data-t="route-row"]')[1].querySelector('[data-t="route-jb-badge"]') !== null`)), 'the badge is on the row the bridge enters');
    // the skipped note opens a list of the lines for the keyboard (a button, not only a tooltip)
    await click('route-jb-skipped');
    expect((await attr('route-jb-detail', 'hidden')) === null && (await text('route-jb-detail')).includes('line 2: BadName --> Jita'), `skipped detail: ${await text('route-jb-detail')}`);
    // a half-typed name in From must not break the shown route when the network changes
    await setValue('route-from', 'C-N');
    await host.contributions.setSettings(MAP, { jumpBridges: '1047005323995 C-N4OD --> Perimeter\nBadName --> Jita\n# comment\n1047005323995 Jita --> Amarr' });
    await waitFor('2 loaded', 3000, async () => (await text('route-jb-count')) === '2 loaded');
    await sleep(300);
    expect((await count('route-row')) === 3 && (await hidden('route-none')), 'the shown route was cleared by a network change while From held half a name');
    await js(`document.querySelector('[data-t="route-from"]').blur()`);
    await setValue('route-from', 'C-N4OD');
    // Only the C-N4OD bridge from here: the Jita - Amarr arc would cross the box the hop is measured in.
    await host.contributions.setSettings(MAP, { jumpBridges: '1047005323995 C-N4OD --> Perimeter' });
    await waitFor('1 loaded again', 3000, async () => (await text('route-jb-count')) === '1 loaded');
    await waitFor('the bridged route again', 3000, async () => (await count('route-row')) === 3);
    await sleep(400);
    const on = await jbHits();   // the only bridge is the route's: its arc is in the route colour, so little is left in the network colour (checked on the hop below)
    // The route's own hop: the route colour between the two ends of the bridge C-N4OD - Perimeter (the gate route over the same stretch is elsewhere), switch on against off.
    const hopPixels = async (tok: string): Promise<number> => {   // the camera follows the route, so the ends are looked up at each state
      const ends = [await screenOf((await okCall('system', { name: 'C-N4OD' })).id), await screenOf((await okCall('system', { name: 'Perimeter' })).id)];
      return jbHits(tok, { x0: Math.min(ends[0].x, ends[1].x) + 6, x1: Math.max(ends[0].x, ends[1].x) - 6, y0: Math.min(ends[0].y, ends[1].y) - 40, y1: Math.max(ends[0].y, ends[1].y) + 40 });
    };
    const [hopRoute, hopNet] = [await hopPixels('--map-route-user'), await hopPixels('--map-jb')];
    const gateJumps = Number((await okCall('route', { from: 'C-N4OD', to: 'Jita', type: 'gate' })).jumps), bridgedJumps = Number((await okCall('route', { from: 'C-N4OD', to: 'Jita', type: 'gate', useJumpBridges: true })).jumps);
    expect(gateJumps === 30 && bridgedJumps === 2, `service route: ${gateJumps} jumps by default, ${bridgedJumps} with useJumpBridges`);
    await click('route-jb');
    await waitFor('the gate route with the switch off', 3000, async () => (await count('route-row')) === 31);
    expect((await text('route-jumps')) === '30' && (await hidden('route-bridges')) && (await count('route-jb-badge')) === 0, 'switch off: 30 jumps, no badge');
    await sleep(400);
    const off = await jbHits();
    const hopNetOff = await hopPixels('--map-jb');
    expect(hopRoute > 20 && hopNetOff > 20 && hopNet * 3 < hopNetOff, `between the bridge's ends: the route colour ${hopRoute} px and the network colour ${hopNet} px with the route over the bridge, the network colour ${hopNetOff} px with the switch off`);
    // The network itself is on the map whatever the switch says (2026-11-02): a dashed arc per bridge; the route through a bridge adds its own, heavier hop.
    expect(off > 20 && on < off, `${off} jump bridge pixels with the switch off (the network's arcs), ${on} with the route over the bridge (its arc turns into the route's)`);
    await click('route-jb');
    await waitFor('the bridged route again', 3000, async () => (await count('route-row')) === 3);
    await host.contributions.setSettings(MAP, { jumpBridges: '' });
    await waitFor('0 loaded and the gate route', 3000, async () => (await text('route-jb-count')) === '0 loaded' && (await count('route-row')) === 31);
    return `30 -> 2 jumps, JB badge, ${on} dashed pixels (${off} with the switch off: the network's arcs), service opt-in`;
  });
  check('MPL-regions-graph', async () => {
    // The Regions tab's Graph mode (2026-11-02; pages/regiongraph-view.ts, logic/regiongraph.ts) at 1100 x 900: the List | Graph switch, one pill per row of the list,
    // no pill over another and every name inside its pill in the page's real font, a real click and a real Tab + Enter open the region, the choice holds when the tab
    // comes back and is saved. MPL_PNG_DIR gets the graph in the dark and the light theme, and a pill with the keyboard focus, for the human eye. Ends on List.
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    for (const b of ['btn-route', 'btn-layers', 'btn-links', 'btn-chars']) if ((await attr(b, 'aria-pressed')) === 'true') await click(b);   // a side panel takes a slice of the stage
    const size0 = win.getContentSize();
    const prefs = await (new Function('u', 'return import(u)') as (u: string) => Promise<{ PREFS_KEY: string }>)(pathToFileURL(path.join(src, 'app', 'prefs.js')).href);
    const wc = host.viewOf(MAP)!.webContents;
    const press = (keyCode: string): void => { wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); };
    const useTheme = async (scheme: 'dark' | 'light'): Promise<void> => {
      host.themeFor = () => ({ ...theme(scheme), name: `Cyno ${++themeSeq}` });   // a new name each time: the host does not resend an identical theme
      host.broadcast('theme.changed', id => host.themeOf(id));
      await waitFor(`the ${scheme} scheme`, 3000, async () => (await attr('map', 'data-scheme')) === scheme);
      await sleep(300);
    };
    const modeChecked = (m: string): Promise<string | null> => js<string | null>(`document.querySelector('[data-t="regions-mode"] [data-mode="${m}"]').getAttribute('aria-checked')`);
    const graphShown = async (): Promise<boolean> => (await attr('map', 'data-view')) === 'regions' && (await attr('region-graph', 'hidden')) === null && (await count('region-node')) > 0;
    const regionTab = (): Promise<string> => js<string>(`document.querySelector('[data-t="tab-region"]').textContent`);
    // The share of the graph's box in the colour of a kind's token (within 40 a channel), from a real capture; the PNG goes to MPL_PNG_DIR.
    const kindPixels = async (png: string): Promise<Record<'high' | 'low' | 'null', number>> => {
      const img = await captureView(), f = img.getSize().width / (await js<number>('innerWidth')), { width, height } = img.getSize(), bmp = img.toBitmap();
      if (process.env.MPL_PNG_DIR) fs.writeFileSync(path.join(process.env.MPL_PNG_DIR, `${png}.png`), img.toPNG());
      const box = await js<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('[data-t="region-graph"]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const out = { high: 0, low: 0, null: 0 };
      const want = { high: rgbOf(await token('--map-node-high')), low: rgbOf(await token('--map-node-low')), null: rgbOf(await token('--map-node-null')) };
      for (let y = Math.floor(box.y * f); y < Math.min(height, Math.ceil((box.y + box.h) * f)); y++) for (let x = Math.floor(box.x * f); x < Math.min(width, Math.ceil((box.x + box.w) * f)); x++) {
        const o = (y * width + x) * 4, p = [bmp[o + 2], bmp[o + 1], bmp[o]];
        for (const k of ['high', 'low', 'null'] as const) if (p.every((v, i) => Math.abs(v - want[k][i]) <= 40)) out[k]++;
      }
      return out;
    };
    // The pills as the browser lays them out: a button each, labelled, inside the graph's box, the name inside the pill, none over another.
    type Box = { name: string; x: number; y: number; w: number; h: number; tw: number; role: string | null; tab: number; label: string | null };
    const pillBoxes = async (): Promise<Box[]> => {
      const boxes = await js<Box[]>(`[...document.querySelectorAll('[data-t="region-node"]')].map(g => { const r = g.querySelector('.map-rg-pill').getBoundingClientRect(), t = g.querySelector('text'); return { name: t.textContent, x: r.left, y: r.top, w: r.width, h: r.height, tw: t.getBoundingClientRect().width, role: g.getAttribute('role'), tab: g.tabIndex, label: g.getAttribute('aria-label') }; })`);
      const stage = await js<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('[data-t="region-graph"]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const bad: string[] = [];
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i];
        if (a.role !== 'button' || a.tab !== 0 || !a.label?.startsWith(`${a.name}, `) || !/-sec region$/.test(a.label)) bad.push(`${a.name}: role ${a.role}, tabIndex ${a.tab}, label ${a.label}`);
        if (a.tw > a.w - 3) bad.push(`${a.name}: ${a.tw.toFixed(1)} px of text in a ${a.w.toFixed(1)} px pill`);
        if (a.x < stage.x - 0.5 || a.y < stage.y - 0.5 || a.x + a.w > stage.x + stage.w + 0.5 || a.y + a.h > stage.y + stage.h + 0.5) bad.push(`${a.name}: outside the graph's box`);
        for (let j = i + 1; j < boxes.length; j++) { const b = boxes[j]; if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) bad.push(`${a.name} over ${b.name}`); }
      }
      expect(bad.length === 0, `${(await attr('region-graph', 'data-fit'))}: ${bad.slice(0, 6).join('; ')}`);
      return boxes;
    };
    const away = (): void => move({ x: 400, y: 70 });   // the mouse over the switch's strip: no pill is hovered for a capture
    let result = '';
    try {
      await useTheme('dark');
      await click('tab-regions');
      await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions' && (await count('region-item')) > 0);
      const listed = await count('region-item');
      expect((await attr('regions-mode', 'hidden')) === null && (await modeChecked('list')) === 'true' && (await modeChecked('graph')) === 'false', 'the switch is not shown on List, or List is not checked');
      expect((await attr('region-graph', 'hidden')) !== null, 'the graph is shown on List');
      await js(`document.querySelector('[data-t="regions-mode"] [data-mode="graph"]').click()`);
      await waitFor('the graph', 3000, graphShown);
      expect((await attr('region-list', 'hidden')) !== null && (await modeChecked('graph')) === 'true', 'the list is still shown, or Graph is not checked');
      const pills = await count('region-node');
      expect(pills === listed && pills >= 60, `${pills} pills for ${listed} rows of the list`);
      // The test's own 800 x 600 view: the stage is smaller than the smallest layout, which is shown scaled down.
      away(); await sleep(300);
      await pillBoxes();
      const fitSmall = (await attr('region-graph', 'data-fit')) ?? '', scale = Number(fitSmall.split(' ')[2]);
      expect(scale > 0.7 && scale < 1, `at 800 x 600 the smallest layout is shown scaled: data-fit "${fitSmall}"`);   // 0.79 to 0.86 (0.74 to 0.81 with two lines): the bar and the legal footer take the height
      await kindPixels('regions-graph-800x600');
      // The size of a typical window (about 1100 x 900): laid out again for the bigger box, at full size.
      { const r = viewRect({ x: 0, y: 0, width: 1100, height: 900 }); win.setContentSize(r.width, r.height); }
      placeMap({ x: 0, y: 0, width: 1100, height: 900 });
      await waitFor('an 1100 x 900 view', 5000, async () => (await js<number>('innerWidth')) === 1100 && (await js<number>('innerHeight')) === 900, 25);
      await waitFor('the graph laid out for 1100 x 900', 3000, async () => / 1$/.test((await attr('region-graph', 'data-fit')) ?? ''));
      away(); await sleep(300);
      const boxes = await pillBoxes();
      const fit = (await attr('region-graph', 'data-fit')) ?? '', fontPx = await js<number>(`parseFloat(getComputedStyle(document.querySelector('[data-t="region-node"] text')).fontSize)`);
      expect(fontPx === 12, `names at ${fontPx} px`);
      const dark = await kindPixels('regions-graph-dark');
      expect(dark.high > 200 && dark.low > 50 && dark.null > 200, `the dark graph's kind colours: ${JSON.stringify(dark)} pixels`);
      // A real click on a pill opens its region, as a row of the list does.
      const forge = boxes.find(b => b.name === 'The Forge')!, p = { x: forge.x + forge.w / 2, y: forge.y + forge.h / 2 };
      move(p); await sleep(50);
      mapInput({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      mapInput({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await waitFor('The Forge from its pill', 3000, async () => (await attr('map', 'data-view')) === 'region' && (await regionTab()) === 'The Forge');
      // The tab again: still the graph, The Forge marked. Tab from the switch reaches the first pill by name (with the focus ring: the PNG), Enter opens it.
      await click('tab-regions');
      await waitFor('the graph again', 3000, graphShown);
      expect((await js<string | null>(`document.querySelector('[data-t="region-node"][data-sel="1"] text')?.textContent ?? null`)) === 'The Forge', 'the pill of the region last opened is not marked');
      expect((await js<string>(`[...document.querySelectorAll('[data-t="region-node"][aria-current="true"] text')].map(t => t.textContent).join()`)) === 'The Forge', 'aria-current is not on the pill of The Forge alone');
      expect((await js<string>(`[...document.querySelectorAll('[data-t="regions-mode"] [data-mode]')].map(b => b.getAttribute('data-mode') + b.tabIndex).join()`)) === 'list-1,graph0', 'the switch has not one Tab stop, on the checked button');
      away();
      wc.focus();
      await js(`document.querySelector('[data-t="regions-mode"] [data-mode="graph"]').focus()`);
      press('Tab');
      const first = boxes.map(b => b.name).sort((a, b) => a.localeCompare(b))[0];
      await waitFor(`the focus on ${first}`, 3000, async () => (await js<string | null>(`document.activeElement && document.activeElement.getAttribute('data-t') === 'region-node' ? document.activeElement.querySelector('text').textContent : null`)) === first);
      expect(await js<boolean>(`document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement.querySelector('.map-rg-ring')).display !== 'none'`), 'no focus ring on the pill reached by Tab');
      await sleep(150);
      if (process.env.MPL_PNG_DIR) fs.writeFileSync(path.join(process.env.MPL_PNG_DIR, 'regions-graph-focus.png'), (await captureView()).toPNG());
      press('Enter');
      await waitFor(`${first} by Enter`, 3000, async () => (await attr('map', 'data-view')) === 'region' && (await regionTab()) === first);
      await sleep(700);
      const stored = await js<{ regionsMode?: string }>(`eveCyno.storage.get({ key: ${JSON.stringify(prefs.PREFS_KEY)} })`);
      expect(stored.regionsMode === 'graph', `the saved state holds regionsMode ${stored.regionsMode}`);
      // The light theme: the same graph in the light tokens.
      await useTheme('light');
      await click('tab-regions');
      await waitFor('the light graph', 3000, graphShown);
      away(); await sleep(300);
      const light = await kindPixels('regions-graph-light');
      expect(light.high > 200 && light.low > 50 && light.null > 200, `the light graph's kind colours: ${JSON.stringify(light)} pixels`);
      // Back to List, which the other checks expect.
      await js(`document.querySelector('[data-t="regions-mode"] [data-mode="list"]').click()`);
      await waitFor('the list again', 3000, async () => (await attr('region-list', 'hidden')) === null && (await attr('region-graph', 'hidden')) !== null);
      result = `${pills} pills = ${listed} rows, no overlap and names inside at 800 x 600 (scale ${scale}) and 1100 x 900 (${fit}, ${fontPx} px), click and Tab + Enter open (${first}), kept and saved; kind pixels dark ${dark.high}/${dark.low}/${dark.null}, light ${light.high}/${light.low}/${light.null}`;
    } finally {   // whatever failed above, the checks after this one start on List and the dark theme
      win.setContentSize(size0[0], size0[1]);
      placeMap(bounds);
      await js(`document.querySelector('[data-t="regions-mode"] [data-mode="list"]').click()`).catch(() => undefined);
      await useTheme('dark').catch(() => undefined);
    }
    return result;
  });
  check('MPL-route-clear', async () => {
    // Clear route: the button shows with a route, and the click removes the route from the list and the map (the ends stay in the boxes).
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    const hid = (hook: string): Promise<boolean> => js<boolean>(`document.querySelector('[data-t="${hook}"]').hidden`);
    await setValue('route-from', 'C-N4OD'); await setValue('route-to', 'Jita');
    await find('C-N4OD', 'Jita', 'fastest');
    await waitFor('a route', 3000, async () => (await count('route-row')) > 0);
    expect(!(await hid('route-clear')), 'Clear route is shown while a route is listed');
    const routePx = (): Promise<number> => colourHits('--map-route-user');   // pixels of the canvas in the route colour
    await sleep(300);
    const before = await routePx();
    await click('route-clear');
    await waitFor('the route cleared', 3000, async () => (await hid('route-rows')) && (await hid('route-clear')));
    await sleep(300);
    const after = await routePx();
    // Other things of this blue (a security colour) stay on the canvas: the route is the difference.
    expect(before - after > 300, `the route is still on the map: ${after} route-coloured pixels after the click, ${before} before`);
    expect((await count('route-row')) === 0 && (await js<string>(`document.querySelector('[data-t="route-from"]').value`)) === 'C-N4OD', 'the rows are gone and From keeps its name');
    return `shown with a route, gone after the click (list and map: ${before} -> ${after} route pixels)`;
  });
  // Send to EVE. This host has no signed-in character, so the send itself is the logic's unit test (plugins/map/test/sendflow.test.ts) and the host's
  // D-waypoints-* selftests; these checks are the page: the panel appears with a route and goes with it, the switch, and the states with and without characters.
  check('MPL-send-panel', async () => {
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    const hid = (hook: string): Promise<boolean> => js<boolean>(`document.querySelector('[data-t="${hook}"]').hidden`);
    if (!(await hid('route-clear'))) await click('route-clear');
    expect(await hid('send'), 'no Send to EVE without a route');
    await setValue('route-from', 'C-N4OD'); await setValue('route-to', 'Jita');
    await find('C-N4OD', 'Jita', 'fastest');
    await waitFor('the send panel', 3000, async () => !(await hid('send')));
    const label = await js<string>(`document.querySelector('[data-t="send-go"]').textContent`);
    expect(label.startsWith('Send to EVE'), `the button reads ${label}`);
    const hint = await js<string>(`document.querySelector('[data-t="send-hint"]').textContent`);
    const off = await js<boolean>(`document.querySelector('[data-t="send-go"]').disabled`);
    expect(/^Sends Jita to the autopilot|^Add a character/.test(hint), `the hint says ${hint}`);   // never "cannot set waypoints": the host grants the scope and API 1.8.0 here
    // with nobody ticked the button opens the picker (or is off with no characters at all)
    if (!off) { await click('send-go'); await waitFor('the picker', 2000, async () => !(await hid('send-picker'))); }
    await click('route-clear');
    await waitFor('the panel gone with the route', 3000, async () => await hid('send'));
    return off ? `shown with a route (${hint}), gone with it` : 'shown with a route, opens the picker, gone with it';
  });
  check('MPL-send-every', async () => {
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    await find('C-N4OD', 'Jita', 'fastest');
    await waitFor('the send panel', 3000, async () => !(await js<boolean>(`document.querySelector('[data-t="send"]').hidden`)));
    const state = (): Promise<string | null> => attr('send-every', 'aria-checked');
    const was = await state();
    expect(was === 'false', `the switch starts off, it is ${was}`);
    expect((await attr('send-every', 'aria-disabled')) !== 'true', 'the switch is usable: this host has esi.setWaypoints');
    await click('send-every');
    await waitFor('the switch on', 2000, async () => (await state()) === 'true');
    const hint = await js<string>(`document.querySelector('[data-t="send-hint"]').textContent`);
    expect(/^Sends \d+ waypoints in order: /.test(hint) || /^Add a character/.test(hint), `the hint says ${hint}`);
    await click('send-every');
    await waitFor('the switch off', 2000, async () => (await state()) === 'false');
    await click('route-clear');
    return 'the switch turns on and off';
  });
  // ---- the route menu, the click shortcuts and the toast  ------------------------------------------------------
  // Real input only (sendInputEvent earns the gesture credit; a page-made event earns none). Every position comes from the page (a system's screen point, an element's rect, in css px of the
  // view), never from device pixels, so the suite holds at dpr 1.25, 1.5 and 2. This host has no signed-in character and no test double of esi.setWaypoints, so the calls that need them print SKIP
  // (the sends are covered by sendflow.test.ts and menuactions.test.ts and by the host's D-waypoints-* selftests); the page part of each step is proven here.
  const mwc = (): Electron.WebContents => host.viewOf(MAP)!.webContents;
  const mkey = (keyCode: string, modifiers: ('shift' | 'control')[] = []): void => {
    const wc = mwc();
    if (!wc.isFocused()) wc.focus();
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  /** A real press and release of `button` at `p` with the modifiers held. No pointer move first: the menu must hit-test the press itself. */
  const mpress = (p: { x: number; y: number }, button: 'left' | 'right', modifiers: ('shift' | 'control')[] = []): void => {
    const wc = mwc();
    if (!wc.isFocused()) wc.focus();
    mapInput({ type: 'mouseDown', x: p.x, y: p.y, button, clickCount: 1, modifiers });
    mapInput({ type: 'mouseUp', x: p.x, y: p.y, button, clickCount: 1, modifiers });
  };
  const mclick = async (p: { x: number; y: number }, modifiers: ('shift' | 'control')[] = []): Promise<void> => { move(p); await sleep(50); mpress(p, 'left', modifiers); };
  type MRow = { id: string; label: string; dis: boolean; kbd: string | null };
  const menuRows = (): Promise<MRow[]> => js<MRow[]>(`[...document.querySelectorAll('[data-t="menu"] [data-t="menu-row"]')].map(b => ({ id: b.getAttribute('data-id'), label: b.firstElementChild.textContent, dis: b.getAttribute('aria-disabled') === 'true', kbd: b.querySelector('kbd.map-key') ? b.querySelector('kbd.map-key').textContent : null }))`);
  const menuFocus = (): Promise<string | null> => js<string | null>(`(() => { const a = document.activeElement; return a && a.closest('[data-t="menu"]') ? a.getAttribute('data-id') : null; })()`);
  const focusedHook = (): Promise<string | null> => js<string | null>(`document.activeElement ? document.activeElement.getAttribute('data-t') : null`);
  const menuIs = async (n: number, why: string): Promise<void> => { await waitFor(why, 3000, async () => (await count('menu')) === n, 25); };
  const toastText = (): Promise<string | null> => js<string | null>(`(() => { const t = document.querySelector('[data-t="toast"]'); return t ? t.querySelector('p').firstChild.textContent : null; })()`);
  const rectOf = (sel: string): Promise<{ left: number; top: number; right: number; bottom: number; width: number; height: number }> =>
    js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; })()`);
  /** The view as a check starts it: universe view, no menu, no toast, the start (From) as given ('' = none), the canvas holding the keyboard. */
  const menuPrep = async (from: string): Promise<void> => {
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    if (!(await js<boolean>(`document.querySelector('[data-t="route-clear"]').hidden`))) await click('route-clear');
    await setValue('route-from', from);
    if ((await count('toast')) > 0) await click('toast-close');
    // an open Route panel suppresses the routed toast (routePanelOpen), and a side panel takes a slice of the stage
    for (const b of ['btn-route', 'btn-layers', 'btn-links', 'btn-chars']) if ((await attr(b, 'aria-pressed')) === 'true') await click(b);
    await waitFor('the side panels closed', 2000, async () => {
      for (const b of ['btn-route', 'btn-layers', 'btn-links', 'btn-chars']) if ((await attr(b, 'aria-pressed')) === 'true') return false;
      return true;
    }, 25);
    await js(`document.querySelector('[data-t="canvas"]').focus()`);
    mwc().focus();
    await sleep(100);
  };
  /** A point of the canvas with no system near it (at least 30 css px) and nothing but the canvas under it. */
  const emptySpot = async (): Promise<{ x: number; y: number }> => {
    const u = await universe(), r = await canvasRect(), cam = (await attr('canvas', 'data-camera'))!.split(' ').map(Number);
    const pts: [number, number][] = [];
    for (let i = 0; i < u.names.length; i++) if (u.drawn[i]) pts.push([r.left + u.x2[i] * cam[0] + cam[1], r.top - u.y2[i] * cam[0] + cam[2]]);
    const cand: { x: number; y: number; d: number }[] = [];
    for (let x = r.left + 20; x < r.left + r.width - 20; x += 20) for (let y = r.top + 20; y < r.top + r.height - 20; y += 20) {
      let d = Infinity;
      for (const q of pts) { const dd = Math.hypot(q[0] - x, q[1] - y); if (dd < d) d = dd; }
      if (d >= 30) cand.push({ x: Math.round(x), y: Math.round(y), d });
    }
    cand.sort((a, b) => b.d - a.d);
    for (const c of cand.slice(0, 30)) if (await js<boolean>(`document.elementFromPoint(${c.x}, ${c.y}) === document.querySelector('[data-t="canvas"]')`)) return { x: c.x, y: c.y };
    throw new Error(`no empty ground on the canvas (${cand.length} candidates)`);
  };
  const pinBySearch = async (name: string): Promise<void> => {
    await setValue('search', name.slice(0, 3));
    await waitFor('search options', 2000, async () => (await count('search-option')) > 0);
    await keyIn('search', 'Enter');
    await waitFor(`${name} pinned`, 3000, async () => ((await cardText()) ?? '').includes(name));
    await sleep(300);
  };
  const logCtx = (): Promise<unknown> => js(`(() => { if (!window.__ctx) { window.__ctx = []; document.addEventListener('contextmenu', e => window.__ctx.push(e.button), true); } window.__ctx.length = 0; })()`);
  /** A real right press at `p` that must reach the page: `window.__ctx` (reset by logCtx) grows by one contextmenu. */
  const rightPressReaches = async (p: { x: number; y: number }, what: string): Promise<void> => {
    await logCtx();
    mpress(p, 'right');
    await waitFor(`the ${what} press to reach the page`, 2000, async () => (await js<number>(`window.__ctx.length`)) === 1, 25);
  };
  const SUBLINE = /^From C-N4OD · \d+ jumps · destination only$/;

  // Zarzakh and the avoid list. The page wiring the unit tests cannot reach (pages/main.ts and tabs-view.ts): the send model reads the panel's switch and list
  // (`rules:`), and the canvas draws the barred ring. One character (the follow fixture) so the send hint speaks about the route; nothing is sent.
  const ZARZAKH = 30100000, TURNUR = 30002086;
  const SHOTS = process.argv.find(a => a.startsWith('--zarzakh-shots='))?.slice(16);
  const shot = async (name: string): Promise<void> => {
    if (!SHOTS) return;
    await js(`['route-from', 'route-to'].forEach(h => document.querySelector('[data-t="' + h + '"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))`);   // the suggestion lists a typed value leaves open
    await sleep(400);
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await captureView()).toPNG());
  };
  const hintText = (): Promise<string> => js<string>(`document.querySelector('[data-t="send-hint"]').textContent`);
  const FORCED = 'Sends every jump: your avoid list or Zarzakh changes this route.';
  /** Pixels in the dim text colour in the square around system `id` that holds the barred ring (radius: node 3 + 4). */
  const barredHits = async (id: number): Promise<number> => {
    await sleep(400);   // a frame after the last change
    const p = await screenOf(id);
    return colourHits('--map-text-dim', { x0: p.x - 9, y0: p.y - 9, x1: p.x + 9, y1: p.y + 9 });
  };
  const openRoute = async (): Promise<void> => { if ((await attr('btn-route', 'aria-pressed')) !== 'true') await click('btn-route'); };
  const zzState = (): Promise<string | null> => attr('route-zarzakh', 'aria-checked');
  check('MPL-zarzakh', async () => {
    host.viewOf(CLIENT)!.setVisible(false);
    follow.on = true; follow.system = JITA;
    try {
      await reloadMap();
      await mapReady();
      await openRoute();
      if (!(await js<boolean>(`document.querySelector('[data-t="route-clear"]').hidden`))) await click('route-clear');
      for (let n = await count('route-avoid-chip'); n > 0; n--) await click('route-avoid-remove');
      expect((await zzState()) === 'false', `Fly through Zarzakh starts off, it is ${await zzState()}`);
      const ringOff = await barredHits(ZARZAKH);
      // a neighbour pair of Zarzakh: through it is two jumps
      const u = await universe();
      expect(u.byId.has(ZARZAKH) && u.byId.has(TURNUR), 'Zarzakh or Turnur is not in the pack');
      await find('Turnur', 'G-0Q86', 'fastest');
      await waitFor('the route around Zarzakh', 5000, async () => (await count('route-row')) > 3);
      expect(!(await routeNames()).includes('Zarzakh'), `the route passes Zarzakh with the switch off: ${(await routeNames()).join(' > ')}`);
      await waitFor('the forced send hint', 8000, async () => (await hintText()) === FORCED).catch(async e => { throw new Error(`${(e as Error).message}: the hint says ${await hintText()}`); });
      expect((await attr('send-every', 'aria-checked')) === 'true' && (await attr('send-every', 'aria-disabled')) === 'true', 'the every-jump switch is not shown on and disabled');
      // a long route overflows the side panel: its children scroll, they are not squeezed
      const segHeight = await js<number>(`document.querySelector('[data-t="route-mode"]').getBoundingClientRect().height`);
      expect(segHeight >= 28, `the Fastest/Safest segment is ${segHeight} px tall with ${await count('route-row')} rows shown`);
      if (SHOTS) { await js(`document.querySelector('[data-t="route-mode"]').closest('.map-side').scrollTop = 0`); await shot('panel-long-route'); }
      await shot('route-zarzakh-off');
      if (SHOTS) { await js(`document.querySelector('[data-t="send-hint"]').scrollIntoView({ block: 'center' })`); await shot('route-zarzakh-off-send'); await js(`document.querySelector('[data-t="route-zarzakh"]').scrollIntoView({ block: 'center' })`); }
      const around = await count('route-row');
      await click('route-zarzakh');
      await waitFor('the route through Zarzakh', 5000, async () => (await routeNames()).includes('Zarzakh'));
      const through = await count('route-row');
      expect(through < around, `through Zarzakh ${through} rows, around it ${around}`);
      await waitFor('the send hint of a plain route', 5000, async () => (await hintText()) !== FORCED);
      expect((await attr('send-every', 'aria-disabled')) === 'false', 'the every-jump switch stayed disabled');
      await shot('route-zarzakh-on');
      // the switch is saved, and the service follows it
      await waitFor('the service route through Zarzakh', 5000, async () => ((await okCall('route', { from: 'Turnur', to: 'G-0Q86', type: 'gate' })) as { jumps: number }).jumps === 2);
      await reloadMap();
      await mapReady();
      expect((await zzState()) === 'true', 'the switch did not survive the reload');
      await openRoute();
      const ringOn = await barredHits(ZARZAKH);
      await click('route-zarzakh');
      await waitFor('the service route around Zarzakh', 5000, async () => ((await okCall('route', { from: 'Turnur', to: 'G-0Q86', type: 'gate' })) as { jumps: number }).jumps > 2);
      const ringBack = await barredHits(ZARZAKH);
      expect(ringBack - ringOn >= 8 && ringOff - ringOn >= 8, `barred ring pixels at Zarzakh: ${ringOff} at the start (off), ${ringOn} with the switch on, ${ringBack} off again`);
      return `${around} rows around, ${through} through; ring pixels off ${ringBack}, on ${ringOn}; hint and switch follow the rules; saved over a reload`;
    } finally {
      follow.on = false;
      await reloadMap();
    }
  });
  // The system menu's Avoid row: the chip, the mark, the label back, and the mark gone.
  check('MPL-menu-avoid', async () => {
    await menuPrep('C-N4OD');
    const before = await barredHits(JITA);
    await js(`document.querySelector('[data-t="canvas"]').focus()`);
    const open = async (): Promise<MRow> => {
      mpress(await screenOf(JITA), 'right');
      await menuIs(1, 'the menu');
      return (await menuRows()).find(x => x.id === 'route.avoid')!;
    };
    expect((await open()).label === 'Avoid Jita', 'the row does not say Avoid Jita');
    await shot('menu-avoid-row');
    await js(`document.querySelector('[data-t="menu-row"][data-id="route.avoid"]').click()`);
    await menuIs(0, 'the menu to close');
    await waitFor('the avoid chip', 3000, async () => (await count('route-avoid-chip')) === 1);
    const marked = await barredHits(JITA);
    expect(marked - before >= 8, `barred ring pixels at Jita: ${before} before, ${marked} avoided`);
    await click('btn-route');
    await shot('avoid-list-mark');
    await click('btn-route');
    await sleep(300);
    expect((await open()).label === 'Stop avoiding Jita', 'the row does not say Stop avoiding Jita');
    await js(`document.querySelector('[data-t="menu-row"][data-id="route.avoid"]').click()`);
    await waitFor('the chip gone', 3000, async () => (await count('route-avoid-chip')) === 0);
    const gone = await barredHits(JITA);
    expect(marked - gone >= 8, `barred ring pixels at Jita: ${marked} avoided, ${gone} after Stop avoiding`);
    return `row toggles both ways, chip and ring follow (${before}/${marked}/${gone})`;
  });
  check('MPL-menu-open', async () => {
    // A real right press on a drawn system, with no pointer move first, opens the menu: header, the four route rows in order with their hints, focus inside, the sub-line; Escape closes it,
    // focus goes back to the canvas and the pinned card stays (Escape closes the menu and does not unpin).
    await menuPrep('C-N4OD');
    await pinBySearch('Jita');
    await logCtx();
    const r = await canvasRect();
    move({ x: r.left + 4, y: r.top + 4 });   // the tracked hover is somewhere else: the press itself decides
    await sleep(100);
    mpress(await screenOf(JITA), 'right');
    await menuIs(1, 'the menu');
    expect((await js<string>(`document.querySelector('[data-t="menu-head"] .map-cm-name').textContent`)) === 'Jita', 'the header does not name Jita');
    const sec = await js<string>(`document.querySelector('[data-t="menu-head"] .map-sec').textContent`), reg = await js<string>(`document.querySelector('[data-t="menu-head"] .map-cm-reg').textContent`);
    expect(/^\d\.\d$/.test(sec) && reg === 'The Forge', `the header chip ${sec} and region ${reg}`);
    const label = await js<string>(`document.querySelector('[data-t="menu"]').getAttribute('aria-label')`);
    expect(label.startsWith('Actions for Jita, ') && label.endsWith(', The Forge'), `aria-label ${label}`);
    const rows = await menuRows();
    expect(rows.map(x => x.id).join() === 'route.to,route.send.char,route.send.group,route.send.all,route.avoid', `rows ${rows.map(x => x.id).join()}`);
    expect(rows[0].label === 'Route to Jita' && rows[1].label === 'Route and send to a character' && rows[2].label === 'Route and send to a group' && /^Route and send to all( online)? \(\d+\)$/.test(rows[3].label), `labels ${rows.map(x => x.label).join(' | ')}`);
    expect(rows[0].kbd === 'Shift+click' && rows[3].kbd === 'Ctrl+Shift+click' && rows[1].kbd === null && rows[2].kbd === null, `hints ${rows.map(x => x.kbd).join(' | ')}`);
    expect(!rows[0].dis, 'Route to Jita is disabled with a start set');
    expect(rows[4].label === 'Avoid Jita' && !rows[4].dis, `the last row is ${rows[4].label}`);
    const sub = await js<string>(`document.querySelector('[data-t="menu-subline"]').textContent`);
    expect(SUBLINE.test(sub), `the sub-line says ${sub}`);
    expect((await menuFocus()) === 'route.to', `the focus is on ${await menuFocus()}, not on the first row`);
    const m = await rectOf('[data-t="menu"]'), st = await rectOf('[data-t="canvas"]');
    expect(m.left >= st.left - 1 && m.top >= st.top - 1 && m.right <= st.right + 1 && m.bottom <= st.bottom + 1, 'the menu is not inside the stage');
    const ctx = await js<number[]>(`window.__ctx.slice()`);
    expect(ctx.length >= 1 && ctx[0] === 2, `contextmenu button values ${ctx}`);
    mkey('Escape');
    await menuIs(0, 'the menu to close on Escape');
    await waitFor('the focus back on the canvas', 2000, async () => (await focusedHook()) === 'canvas');
    await waitFor('the pinned card after Escape', 2000, async () => ((await cardText()) ?? '').includes('Jita'));
    return `5 rows, hints ${rows[0].kbd} / ${rows[3].kbd}, "${sub}", contextmenu button ${ctx[0]}, Escape closes and keeps the pin`;
  });
  check('MPL-menu-empty', async () => {
    await menuPrep('C-N4OD');
    const e = await emptySpot();
    await rightPressReaches(e, 'empty-ground');
    await sleep(500);
    expect((await count('menu')) === 0, 'a menu opened on empty ground');
    await click('tab-regions');
    await waitFor('the regions list', 3000, async () => (await attr('map', 'data-view')) === 'regions');
    if ((await attr('region-list', 'hidden')) !== null) await js(`document.querySelector('[data-t="regions-mode"] [data-mode="list"]').click()`);
    await waitFor('the list shown', 2000, async () => (await attr('region-list', 'hidden')) === null);
    const row = await rectOf('[data-t="region-item"]');
    await rightPressReaches({ x: Math.round(row.left + row.width / 2), y: Math.round(row.top + row.height / 2) }, 'Regions row');
    await sleep(500);
    expect((await count('menu')) === 0, 'a menu opened on a Regions list row');
    await mapReady();
    return 'none on empty ground, none on a Regions row';
  });
  check('MPL-menu-keys', async () => {
    // Shift+F10 on the canvas and in the search box, the ContextMenu key, the arrows, Home/End, type-ahead, Enter on Route to. The canvas keeps the focus after a click. Without a signed-in
    // character the send rows are disabled and have no submenu, so the Right/Left into the character list prints SKIP.
    await menuPrep('C-N4OD');
    const e = await emptySpot();
    await mclick(e);   // a click on empty ground unpins; the canvas keeps the focus
    await waitFor('the card unpinned', 2000, async () => (await cardText()) === null);
    expect((await focusedHook()) === 'canvas', `after a click the focus is on ${await focusedHook()}`);
    mkey('F10', ['shift']);
    await waitFor('the nothing-pinned toast', 2000, async () => (await toastText()) === 'Find a system first, then press Shift+F10.');
    expect((await count('menu')) === 0, 'a menu opened with nothing pinned');
    await click('toast-close');
    await logCtx();
    // in the search box: the box holds the keyboard from the start (focusing a box with a value opens its list again, and the key then belongs to the list), a real Enter picks Jita
    await js(`(() => { const i = document.querySelector('[data-t="search"]'); i.value = ''; i.focus(); })()`);
    await setValue('search', 'jit');
    await waitFor('search options', 2000, async () => (await count('search-option')) > 0);
    mkey('Enter');
    await waitFor('Jita pinned', 3000, async () => ((await cardText()) ?? '').includes('Jita'));
    expect((await focusedHook()) === 'search', `the focus is on ${await focusedHook()}, not in the search box`);
    mkey('F10', ['shift']);
    await menuIs(1, 'the menu from the search box');
    expect((await js<string>(`document.querySelector('[data-t="menu-head"] .map-cm-name').textContent`)) === 'Jita', 'the search-box menu is not for Jita');
    mkey('Escape');
    await menuIs(0, 'the menu to close');
    await waitFor('the focus back in the search box', 2000, async () => (await focusedHook()) === 'search');
    expect(((await cardText()) ?? '').includes('Jita'), 'Escape unpinned Jita');
    // the menu gave the focus back: the search list stays closed, and a second Shift+F10 opens the menu again
    expect((await js<boolean>(`document.getElementById('map-q-list').hidden`)) && (await count('search-option')) === 0 && (await attr('search', 'aria-expanded')) === 'false', 'the search list reopened over the map when the menu gave the focus back');
    mkey('F10', ['shift']);
    await menuIs(1, 'the second menu from the search box');
    mkey('Escape');
    await menuIs(0, 'the second menu to close');
    await waitFor('the focus back in the search box again', 2000, async () => (await focusedHook()) === 'search');
    expect((await count('search-option')) === 0, 'the search list reopened after the second close');
    // on the canvas
    await js(`document.querySelector('[data-t="canvas"]').focus()`);
    mkey('F10', ['shift']);
    await menuIs(1, 'the menu from the canvas');
    const ids = (await menuRows()).map(x => x.id);
    expect((await menuFocus()) === ids[0], `the first focus is ${await menuFocus()}`);
    mkey('Down'); await waitFor('Down', 1000, async () => (await menuFocus()) === ids[1]);
    mkey('Up'); await waitFor('Up', 1000, async () => (await menuFocus()) === ids[0]);
    mkey('Up'); await waitFor('Up wraps', 1000, async () => (await menuFocus()) === ids.at(-1));
    mkey('Home'); await waitFor('Home', 1000, async () => (await menuFocus()) === ids[0]);
    mkey('End'); await waitFor('End', 1000, async () => (await menuFocus()) === ids.at(-1));
    mkey('Tab'); await waitFor('Tab wraps like Down', 1000, async () => (await menuFocus()) === ids[0]);
    mkey('R'); await waitFor('type-ahead R', 1000, async () => (await menuFocus()) === ids[1]);
    mkey('Right');
    await sleep(200);
    expect((await count('menu-submenu')) === 0 && (await menuFocus()) === ids[1], 'Right opened a submenu on a disabled row');
    console.log('SKIP MPL-menu-keys (Right into the character list, Left back): no signed-in character on this host, so the send rows are disabled and have no submenu');
    mkey('Home');
    await waitFor('Home again', 1000, async () => (await menuFocus()) === ids[0]);
    mkey('Enter');
    await menuIs(0, 'the menu to close on Enter');
    await waitFor('the route toast', 3000, async () => /^Route to Jita: \d+ jumps from C-N4OD\.$/.test((await toastText()) ?? ''));
    await waitFor('route rows', 3000, async () => (await count('route-row')) > 0);
    expect((await js<string>(`document.querySelector('[data-t="route-to"]').value`)) === 'Jita', 'To is not Jita');
    await waitFor('the focus back on the canvas', 2000, async () => (await focusedHook()) === 'canvas');
    await click('toast-close');
    await click('route-clear');
    // the ContextMenu key (the key code may not exist in Electron's table: a visible SKIP then)
    let ctxKey = '';
    await js(`document.querySelector('[data-t="canvas"]').focus()`);
    const tried: string[] = [];
    for (const code of ['Menu', 'Apps', 'ContextMenu']) {   // Electron's key table has no documented name for it: the first that reaches the page wins
      try { mkey(code); } catch (err) { tried.push(`${code}: ${(err as Error).message.slice(0, 40)}`); continue; }
      const got = await waitFor('the ContextMenu key', 1000, async () => (await count('menu')) === 1, 50).then(() => true, () => false);
      if (got) { ctxKey = `opens the menu (keyCode ${code})`; mkey('Escape'); await menuIs(0, 'the menu to close'); break; }
      tried.push(code);
    }
    if (!ctxKey.startsWith('opens')) ctxKey = `not delivered (tried ${tried.join(', ')})`;
    if (!ctxKey.startsWith('opens')) console.log(`SKIP MPL-menu-keys (ContextMenu key): ${ctxKey}`);
    const ctx = await js<number[]>(`window.__ctx.slice()`);
    return `Shift+F10 on the canvas and in the search box, arrows, Home/End, Tab, type-ahead, Enter draws the route; ContextMenu key ${ctxKey}; page contextmenu buttons [${ctx}]`;
  });
  check('MPL-menu-edge', async () => {
    // A system at the bottom right of the stage: the menu flips and stays inside. A short pane: it stays inside and scrolls. The narrow pane's drill-in needs a submenu: SKIP (no character).
    await menuPrep('C-N4OD');
    const inside = async (what: string): Promise<{ m: Awaited<ReturnType<typeof rectOf>>; st: Awaited<ReturnType<typeof rectOf>> }> => {
      const m = await rectOf('[data-t="menu"]'), st = await rectOf('[data-t="canvas"]');
      expect(m.left >= st.left - 1 && m.top >= st.top - 1 && m.right <= st.right + 1 && m.bottom <= st.bottom + 1, `${what}: the menu ${JSON.stringify(m)} leaves the stage ${JSON.stringify(st)}`);
      return { m, st };
    };
    const corner = async (): Promise<{ x: number; y: number; id: number }> => {
      const u = await universe(), r = await canvasRect(), cam = (await attr('canvas', 'data-camera'))!.split(' ').map(Number);
      let best: { x: number; y: number; id: number } | null = null, score = -Infinity;
      for (let i = 0; i < u.names.length; i++) {
        if (!u.drawn[i]) continue;
        const x = r.left + u.x2[i] * cam[0] + cam[1], y = r.top - u.y2[i] * cam[0] + cam[2];
        if (x > r.left + r.width - 6 || y > r.top + r.height - 6 || x < r.left || y < r.top) continue;
        if (x + y > score && await js<boolean>(`document.elementFromPoint(${Math.round(x)}, ${Math.round(y)}) === document.querySelector('[data-t="canvas"]')`)) { score = x + y; best = { x: Math.round(x), y: Math.round(y), id: u.ids[i] }; }
      }
      if (!best) throw new Error('no system near the bottom right');
      return best;
    };
    // The universe is narrower than the stage: a real drag (it picks nothing) puts the system 24 px from the stage's bottom right.
    const c0 = await corner(), cr = await canvasRect(), goal = { x: Math.round(cr.left + cr.width - 24), y: Math.round(cr.top + cr.height - 24) };
    move(c0); await sleep(50);
    mapInput({ type: 'mouseDown', x: c0.x, y: c0.y, button: 'left', clickCount: 1 });
    for (let k = 1; k <= 8; k++) { const x = Math.round(c0.x + (goal.x - c0.x) * k / 8), y = Math.round(c0.y + (goal.y - c0.y) * k / 8); mapInput({ type: 'mouseMove', x, y, globalX: x, globalY: y, movementX: Math.round((goal.x - c0.x) / 8), movementY: Math.round((goal.y - c0.y) / 8), modifiers: ['leftbuttondown'] }); }
    mapInput({ type: 'mouseUp', x: goal.x, y: goal.y, button: 'left', clickCount: 1 });
    await sleep(500);
    const p = await screenOf(c0.id);
    expect(Math.abs(p.x - goal.x) <= 3 && Math.abs(p.y - goal.y) <= 3, `the drag left the system at ${p.x},${p.y}, wanted ${goal.x},${goal.y}`);
    mpress(p, 'right');
    await menuIs(1, 'the menu at the corner');
    const { m: m0, st } = await inside('bottom right');
    const full = await js<{ client: number; scroll: number }>(`(() => { const b = document.querySelector('[data-t="menu"] .map-cm-body'); return { client: b.clientHeight, scroll: b.scrollHeight }; })()`);
    expect(m0.right <= p.x + 2 && m0.bottom <= p.y + 2, `at the corner the menu was not flipped to the left and up: menu ${JSON.stringify(m0)}, press ${p.x},${p.y}`);
    mkey('Escape'); await menuIs(0, 'the menu to close');
    // a short pane
    await mapReady();
    const cam0 = await attr('canvas', 'data-camera'), b0 = mapBounds();
    const size = async (w: number, h: number): Promise<void> => {
      placeMap({ x: 0, y: 0, width: w, height: h });
      await waitFor(`a view of ${w} x ${h}`, 5000, async () => (await js<number>(`innerWidth`)) === w && (await js<number>(`innerHeight`)) === h, 25)
        .catch(async e => { throw new Error(`${(e as Error).message} (page ${await js<string>(`innerWidth + ' x ' + innerHeight + ' at dpr ' + devicePixelRatio + ', visualViewport ' + visualViewport.width + ' x ' + visualViewport.height`)}, view ${JSON.stringify(host.viewOf(MAP)!.getBounds())})`); });
      await sleep(400);
    };
    let scrolled = '';
    // The stage cannot get shorter than its 200 px min-height (main.css .map-stage), and the menu is capped at the stage minus 16 px. So the shortest pane that still shows the whole stage
    // (the bar above it plus 200 px) is the one to use, and the menu measured in the full pane must be taller than the cap, or no short pane can force scrolling.
    // The view is laid out in whole device pixels, so innerHeight reads paneH only when paneH * dpr is whole (dpr 1.25 and a 289 px pane = 361.25 device px reads 290). Step up from the minimum to the next whole one.
    // The view's bounds are whole DIP too: at a text size factor f the pane is placed at paneH * f DIP (viewRect), so that must be whole as well.
    const dpr = await js<number>(`devicePixelRatio`), zf = textZoom.factor();
    const chromeH = b0.height - cr.height;   // everything around the canvas: the bar above it and the legal footer below it
    let paneH = Math.ceil(chromeH) + 200 + 2;
    for (let i = 0; Math.abs(paneH * dpr - Math.round(paneH * dpr)) > 1e-6 || Math.abs(paneH * zf - Math.round(paneH * zf)) > 1e-6; i++) {
      expect(i < 200, `no whole device-pixel pane height found within 200 px of ${Math.ceil(chromeH) + 202} at dpr ${dpr}`);
      paneH++;
    }
    expect(m0.height > paneH - chromeH - 16, `the menu is only ${m0.height} px in the full pane: it fits the ${Math.round(paneH - chromeH)} px stage of the ${paneH} px pane and cannot scroll`);
    try {
      await size(b0.width, paneH);
      const jp = await screenOf(JITA), sr = await canvasRect();
      expect(jp.x > sr.left && jp.x < sr.left + sr.width && jp.y > sr.top && jp.y < sr.top + sr.height, `Jita ${jp.x},${jp.y} is outside the ${paneH} px stage`);
      const top = await js<string>(`(() => { const e = document.elementFromPoint(${jp.x}, ${jp.y}); return e ? e.tagName + ' ' + (e.getAttribute('data-t') || e.className) : 'none'; })()`);
      mpress(jp, 'right');
      await menuIs(1, `the menu in a short pane (pane ${paneH} px, full-pane menu ${Math.round(m0.height)} px, Jita ${jp.x},${jp.y}, stage ${JSON.stringify(sr)}, element there: ${top})`);
      const { m, st: s2 } = await inside('short pane');
      const sc = await js<{ client: number; scroll: number }>(`(() => { const b = document.querySelector('[data-t="menu"] .map-cm-body'); return { client: b.clientHeight, scroll: b.scrollHeight }; })()`);
      expect(m.height <= s2.height - 15, `the menu is ${m.height} px in a ${s2.height} px stage`);
      expect(sc.scroll > sc.client, `the menu does not scroll in the short pane: scrollHeight ${sc.scroll}, clientHeight ${sc.client}, menu ${m.height} px in a ${s2.height} px stage (full pane: menu ${m0.height} px, body ${full.scroll}/${full.client})`);
      scrolled = `scrolls (body ${sc.scroll} px in ${sc.client}; menu ${m.height} px in a ${s2.height} px pane, full pane menu ${Math.round(m0.height)} px)`;
      mkey('Escape'); await menuIs(0, 'the menu to close');
    } finally {
      await size(b0.width, b0.height);
      await waitFor('the fit camera again', 3000, async () => (await attr('canvas', 'data-camera')) === cam0, 25).catch(() => undefined);
      await sleep(300);
    }
    console.log('SKIP MPL-menu-edge (narrow pane drill-in): it needs a submenu, and this host has no signed-in character');
    return `system 24 px from the bottom right: menu flipped, ${Math.round(st.right - m0.right)} px inside the right edge, ${Math.round(st.bottom - m0.bottom)} px above the bottom; short pane ${scrolled}`;
  });
  check('MPL-shift-click', async () => {
    // Shift+click on a system draws the route and shows the toast with Show list and Close; the click navigates nothing and pins nothing; no send (no Undo, no host call). The Route panel tip is the last child of .map-send.
    await menuPrep('C-N4OD');
    const before = await colourHits('--map-route-user');
    await mclick(await screenOf(JITA), ['shift']);
    await waitFor('the route toast', 3000, async () => /^Route to Jita: \d+ jumps from C-N4OD\.$/.test((await toastText()) ?? ''));
    expect((await attr('map', 'data-view')) === 'universe', 'a Shift+click opened the region');
    expect((await focusedHook()) === 'canvas', `after the click the focus is on ${await focusedHook()}`);
    expect((await js<string>(`document.querySelector('[data-t="route-to"]').value`)) === 'Jita', 'To is not Jita');
    await waitFor('route rows', 3000, async () => (await count('route-row')) > 0);
    await sleep(500);
    const after = await colourHits('--map-route-user');
    expect(after - before > 100, `no route on the canvas: ${before} route pixels before, ${after} after`);
    const hooks = await js<string>(`[...document.querySelectorAll('[data-t="toast"] [data-t^="toast-"]')].map(b => b.getAttribute('data-t')).join()`);
    expect(hooks === 'toast-close,toast-show', `toast buttons ${hooks}`);
    await click('toast-show');
    await waitFor('the Route panel', 2000, async () => (await attr('btn-route', 'aria-pressed')) === 'true');
    const tip = await js<{ last: string | null; tag: string; cls: string; text: string; hidden: boolean }>(`(() => { const s = document.querySelector('[data-t="send"]'), t = s.lastElementChild; return { last: t.getAttribute('data-t'), tag: t.tagName, cls: t.className, text: t.textContent, hidden: s.hidden }; })()`);
    expect(tip.last === 'send-tip' && tip.tag === 'P' && tip.cls === 'map-hint2' && tip.text === 'Right-click a system on the map to route and send without this panel.', `the panel tip: ${JSON.stringify(tip)}`);
    expect(!tip.hidden && (await js<boolean>(`document.querySelector('[data-t="send-undo"]').hidden`)), 'the Send panel is hidden, or Undo shows before any send');
    await click('toast-close');
    await waitFor('the toast closed', 2000, async () => (await count('toast')) === 0);
    await waitFor('the focus back on the canvas', 2000, async () => (await focusedHook()) === 'canvas');
    await click('route-clear');
    await click('btn-route');
    return `route drawn (${before} -> ${after} px), toast Show list / Close, no navigation, tip last in .map-send; no host send (none possible here)`;
  });
  /** The host has no signed-in character: the menu's three send rows are disabled with the no-character reason (R_NO_CHAR in logic/menu.ts). Fails before any click otherwise. */
  const noCharacter = async (): Promise<void> => {
    await rightPressReaches(await screenOf(JITA), 'precondition');
    await menuIs(1, 'the precondition menu');
    const rows = (await menuRows()).filter(x => x.id.startsWith('route.send.'));
    const why = await js<string[]>(`[...document.querySelectorAll('[data-t="menu"] [data-t="menu-row"][data-id^="route.send."]')].map(b => { const e = document.getElementById((b.getAttribute('aria-describedby') || '').split(' ')[0]); return e ? e.textContent : ''; })`);
    mkey('Escape');
    await menuIs(0, 'the precondition menu to close');
    expect(rows.length === 3 && rows.every(x => x.dis) && why.every(x => x === 'Add a character in Characters'), `precondition: a character exists or the reason differs: rows ${JSON.stringify(rows.map(x => [x.id, x.dis]))}, reasons ${JSON.stringify(why)}`);
    await waitFor('the focus back on the canvas', 2000, async () => (await focusedHook()) === 'canvas');
  };
  const sentToast = async (mods: ('shift' | 'control')[], what: string): Promise<string> => {
    await menuPrep('C-N4OD');
    await noCharacter();
    await mclick(await screenOf(JITA), mods);
    await waitFor(`the ${what} toast`, 3000, async () => (await toastText()) !== null);
    const text = (await toastText())!;
    expect((await attr('map', 'data-view')) === 'universe', `${what} opened the region`);
    expect((await js<string>(`document.querySelector('[data-t="toast"]').getAttribute('role')`)) === 'alert' && (await js<string>(`document.querySelector('[data-t="toast"]').getAttribute('data-kind')`)) === 'failed', 'the toast is not an alert');
    expect((await count('toast-undo')) === 0, 'Undo on a toast of a send that never started');
    await click('toast-close');
    await waitFor('the toast closed', 2000, async () => (await count('toast')) === 0);
    return text;
  };
  check('MPL-ctrl-click', async () => {
    const text = await sentToast(['control'], 'Ctrl+click');
    expect(text === 'Add a character in Characters', `the toast says ${text}`);
    console.log('SKIP MPL-ctrl-click (the host call): no signed-in character and no test double of esi.setWaypoints on this host; the page part is proven (the disabled entry gives its reason as the toast, no call)');
    return `toast "${text}", no navigation (call SKIP)`;
  });
  check('MPL-ctrl-shift-click', async () => {
    const text = await sentToast(['control', 'shift'], 'Ctrl+Shift+click');
    expect(text === 'Add a character in Characters', `the toast says ${text}`);
    // empty ground does nothing: decidePick gives 'none' for a shortcut click that hits no system (with the setting on), so it does not even unpin. A system is pinned first to prove it.
    await pinBySearch('Jita');
    expect(((await cardText()) ?? '').includes('Jita'), 'Jita is not pinned before the click');
    const e = await emptySpot();
    move(e); await sleep(50);
    await js(`(() => { if (!window.__clk) { window.__clk = []; document.addEventListener('click', ev => window.__clk.push(ev.ctrlKey && ev.shiftKey), true); } window.__clk.length = 0; })()`);
    mpress(e, 'left', ['control', 'shift']);
    await waitFor('the Ctrl+Shift click to reach the page', 3000, async () => (await js<boolean[]>(`window.__clk`)).filter(Boolean).length === 1);   // a dropped press would leave the same state as a click that does nothing
    await sleep(500);   // a click that does nothing leaves no signal to poll for: a fixed settle, then the state is compared
    expect((await count('toast')) === 0 && (await attr('map', 'data-view')) === 'universe' && ((await cardText()) ?? '').includes('Jita'), 'Ctrl+Shift+click on empty ground did something (a toast, a navigation or an unpin)');
    console.log('SKIP MPL-ctrl-shift-click (the host call): no signed-in character and no test double of esi.setWaypoints on this host; the page part is proven');
    return `toast "${text}", empty ground does nothing and keeps the pin (call SKIP)`;
  });
  check('MPL-ctrl-drag', async () => {
    await menuPrep('C-N4OD');
    const p = await screenOf(JITA), cam0 = await attr('canvas', 'data-camera');
    move(p); await sleep(50);
    mapInput({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers: ['control'] });
    for (let k = 1; k <= 8; k++) mapInput({ type: 'mouseMove', x: p.x + k * 5, y: p.y + k * 3, globalX: p.x + k * 5, globalY: p.y + k * 3, movementX: 5, movementY: 3, modifiers: ['control', 'leftbuttondown'] });
    mapInput({ type: 'mouseUp', x: p.x + 40, y: p.y + 24, button: 'left', clickCount: 1, modifiers: ['control'] });
    await waitFor('the pan', 2000, async () => (await attr('canvas', 'data-camera')) !== cam0);
    await sleep(400);
    expect((await count('toast')) === 0 && (await count('menu')) === 0 && (await attr('map', 'data-view')) === 'universe', 'a Ctrl+drag sent, opened a menu or navigated');
    return 'Ctrl+drag pans, no toast, no navigation, no send';
  });
  check('MPL-shortcuts-off', async () => {
    // clickShortcuts off (the host's settings store, as the Settings page writes it): Ctrl+click is a plain pick (opens the region), no toast, and the menu hides the shortcut hints.
    await menuPrep('C-N4OD');
    let hints = -1;
    try {
      await host.contributions.setSettings(MAP, { clickShortcuts: false });
      await waitFor('a menu without shortcut hints', 6000, async () => {
        mpress(await screenOf(JITA), 'right');
        await sleep(250);
        const ok = (await count('menu')) === 1 && (hints = await js<number>(`document.querySelectorAll('[data-t="menu"] kbd.map-key').length`)) === 0 && (await js<number>(`document.querySelectorAll('[data-t="menu"] [id*="-key-"]').length`)) === 0;
        if ((await count('menu')) > 0) { mkey('Escape'); await sleep(100); }
        return ok;
      }, 100);
      await menuIs(0, 'the menu to close');
      await mclick(await screenOf(JITA), ['control']);
      await waitFor('a plain pick', 3000, async () => (await attr('map', 'data-view')) === 'region');
      expect((await count('toast')) === 0, 'a toast after a Ctrl+click with the shortcuts off');
    } finally {
      await host.contributions.setSettings(MAP, { clickShortcuts: true });
    }
    await mapReady();
    await waitFor('the hints back', 6000, async () => {
      mpress(await screenOf(JITA), 'right');
      await sleep(250);
      const ok = (await count('menu')) === 1 && (await js<number>(`document.querySelectorAll('[data-t="menu"] kbd.map-key').length`)) === 2;
      if ((await count('menu')) > 0) { mkey('Escape'); await sleep(100); }
      return ok;
    }, 100);
    return 'off: no kbd.map-key in the menu, Ctrl+click opens the region and sends nothing; on again: the hints are back';
  });
  check('MPL-toast-undo', async () => {
    // Undo needs a send. Without a signed-in character and a test double of esi.setWaypoints the page part is proven: the panel's Undo button is hidden before any send, a toast with no send has no Undo.
    await menuPrep('C-N4OD');
    expect(await js<boolean>(`document.querySelector('[data-t="send-undo"]').hidden`), 'the panel Undo shows before any send');
    await mclick(await screenOf(JITA), ['shift']);
    await waitFor('the toast', 3000, async () => (await toastText()) !== null);
    expect((await count('toast-undo')) === 0, 'a route toast has an Undo');
    await click('toast-close'); await click('route-clear');
    console.log('SKIP MPL-toast-undo (the call): no signed-in character and no test double of esi.setWaypoints on this host; the page part is proven');
    return 'no Undo before a send (call SKIP)';
  });
  check('MPL-menu-theme', async () => {
    // The menu and the toast draw in both themes with the theme's tokens: computed colours and real pixels, dark and light; MPL_PNG_DIR gets both.
    const near = (a: number[], b: number[], tol = 6): boolean => a.every((v, i) => Math.abs(v - b[i]) <= tol);
    const seen: string[] = [];
    try {
      for (const scheme of ['dark', 'light'] as const) {
        host.themeFor = () => ({ ...theme(scheme), name: `Cyno ${++themeSeq}` });
        host.broadcast('theme.changed', id => host.themeOf(id));
        await waitFor(`the ${scheme} scheme`, 3000, async () => (await attr('map', 'data-scheme')) === scheme);
        await menuPrep('C-N4OD');
        await sleep(300);
        await mclick(await screenOf(JITA), ['control']);   // a toast (no character: the reason)
        await waitFor('the toast', 3000, async () => (await toastText()) !== null);
        mpress(await screenOf(JITA), 'right');
        await menuIs(1, 'the menu');
        await sleep(300);
        const raised = rgbOf(await token('--map-raised')), text = rgbOf(await token('--map-text'));
        const css = (sel: string, prop: string): Promise<number[]> => js<number[]>(`getComputedStyle(document.querySelector(${JSON.stringify(sel)})).${prop}.match(/\\d+/g).slice(0, 3).map(Number)`);
        expect(near(await css('[data-t="menu"]', 'backgroundColor'), raised, 1) && near(await css('[data-t="toast"]', 'backgroundColor'), raised, 1), `${scheme}: the menu or the toast is not --map-raised ${raised}`);
        expect(near(await css('[data-t="menu"] [data-t="menu-row"]', 'color'), text, 1), `${scheme}: the row text is not --map-text`);
        const s = await snap(), m = await rectOf('[data-t="menu"]'), t = await rectOf('[data-t="toast"]');
        const pm = s.at(m.left + m.width / 2, m.bottom - 3), pt = s.at(t.right - 5, t.bottom - 4);
        expect(near(pm, raised) && near(pt, raised), `${scheme}: pixels of the menu ${pm} and of the toast ${pt}, --map-raised ${raised}`);
        if (process.env.MPL_PNG_DIR) fs.writeFileSync(path.join(process.env.MPL_PNG_DIR, `route-menu-${scheme}.png`), (await captureView()).toPNG());
        seen.push(`${scheme} ${raised.join(',')}`);
        mkey('Escape'); await menuIs(0, 'the menu to close');
        await click('toast-close');
      }
      expect(seen[0] !== seen[1].replace('light', 'dark'), 'both themes drew the same surface colour');
    } finally {
      host.themeFor = () => ({ ...theme('dark'), name: `Cyno ${++themeSeq}` });
      host.broadcast('theme.changed', id => host.themeOf(id));
      await waitFor('the dark scheme', 3000, async () => (await attr('map', 'data-scheme')) === 'dark').catch(() => undefined);
      await sleep(300);
    }
    return `menu and toast on --map-raised in both themes (${seen.join('; ')})`;
  });
  const gpuReset = async (): Promise<string> => {
    // The GPU process dies (a driver reset, a sleep/resume): the canvas loses its 2d context, gets it back, and the map must draw again. Only the GPU child of this app is
    // killed (type GPU in app.getAppMetrics()). On the software path of a headless display no context is lost: a visible SKIP then. Runs last: the GPU is restarted.
    host.viewOf(CLIENT)!.setVisible(false);
    await mapReady();
    await js(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1'); window.__gpu = { lost: 0, restored: 0 }; const c = document.querySelector('[data-t="canvas"]'); c.addEventListener('contextlost', () => window.__gpu.lost++); c.addEventListener('contextrestored', () => window.__gpu.restored++); true`);
    const gpus = app.getAppMetrics().filter(m => m.type === 'GPU');
    if (gpus.length !== 1) { console.log(`SKIP MPL-gpu-reset: ${gpus.length} GPU processes in app.getAppMetrics(), want exactly 1`); return 'skipped'; }
    const frames = async (): Promise<number> => Number(((await attr('canvas', 'data-frame')) ?? '0 0').split(' ')[0]) + (await rebuilds()).n;
    const f0 = await frames();
    process.kill(gpus[0].pid, 'SIGKILL');
    const seen = await waitFor('a context loss', 10_000, async () => (await js<{ lost: number }>(`window.__gpu`)).lost > 0, 100).then(() => true, () => false);
    if (!seen) { console.log('SKIP MPL-gpu-reset: the GPU process was killed and no contextlost reached the page within 10 s (software canvas on this display)'); return 'skipped'; }
    await waitFor('the context restored', 15_000, async () => (await js<{ restored: number }>(`window.__gpu`)).restored > 0, 100);
    await waitFor('a frame after the restore', 5000, async () => (await frames()) > f0, 50);
    await sleep(300);
    const share = await inked(GROUND[(await attr('map', 'data-scheme')) as 'dark' | 'light']);
    expect(share > 0.02, `the canvas is ${(share * 100).toFixed(1)} % drawn after the GPU reset`);
    const g = await js<{ lost: number; restored: number }>(`window.__gpu`);
    return `lost ${g.lost}, restored ${g.restored}, redrawn, ${(share * 100).toFixed(1)} % drawn`;
  };
  // Bounded: on Windows (3 of 3 runs on the test machine, 2026-10-31) the page never answers executeJavaScript again after the GPU child is killed, so every wait above
  // hangs behind it. That is Electron's state after the kill, not a map defect we can see from here: a visible SKIP there, a failure anywhere else.
  check('MPL-gpu-reset', async () => {
    const limit = 60_000;
    const r = await Promise.race([gpuReset(), sleep(limit).then(() => 'deadline')]);
    if (r !== 'deadline') return r;
    if (process.platform !== 'win32') throw new Error(`no result within ${limit / 1000} s after the GPU process was killed`);
    console.log(`SKIP MPL-gpu-reset: no answer from the page within ${limit / 1000} s after the GPU process was killed (Windows; see the comment at the check)`);
    return 'skipped';
  });
  const took: string[] = [];
  for (const [name, fn] of checks) {
    if (packaged ? !PACKAGED_CHECKS.includes(name) : onlyChecks ? name !== 'MPL-ready' && !onlyChecks.includes(name) : PHASED.has(name)) continue;
    const t0c = Date.now();
    try { console.log(`${name} ok ${await fn()}`); } catch (e) { return done(false, `${name}: ${(e as Error).message}`); }
    if (Date.now() - t0c >= 2000) took.push(`${name} ${((Date.now() - t0c) / 1000).toFixed(1)}`);
  }
  console.log(`INFO MPL-times (checks of 2 s or more, seconds): ${took.join(', ')}`);
  done(true);
}

// --test=map-demo (`npm --prefix host run test:map-demo`): the map plus a client publishing a demo layer of about 200 markers around Fountain, Delve and The Forge,
// renewed every 30 s with a 90 s expiry, so the layer never lapses while the window is open. It runs until it is closed or killed; the look is checked by hand
// The client's view is hidden. Output carries counts only.
export async function runMapDemo(cynod: Cynod) {
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'map', 'dist', MAP);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/map/scripts/build.mjs)');
  const win = new BaseWindow({ width: 1100, height: 760, title: 'EVE-Cyno map demo' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll(), isBuiltIn: id => id === MAP });
  host.themeFor = () => theme('dark');
  const bounds = { x: 0, y: 0, width: 1100, height: 760 };
  if ((await host.open(copyPlugin(src, MAP), bounds)) === null) return done(false, 'the map did not load');
  await waitFor('the map to be ready', 20_000, async () => { try { return (await host.evalIn(MAP, `document.querySelector('[data-t="map"]').getAttribute('data-state')`)) === 'ready'; } catch { return false; } }, 50)
    .catch(e => done(false, (e as Error).message));
  if ((await host.open(copyPlugin(sharedPlugin(CLIENT), CLIENT), bounds)) === null) return done(false, 'the client did not load');
  await waitFor('the client page', 15_000, () => host.isReady(CLIENT));
  host.viewOf(CLIENT)!.setVisible(false);   // the map is what the user looks at, and it takes the mouse
  const esm = new Function('u', 'return import(u)') as (u: string) => Promise<{ decodePack(b: Uint8Array, v: string): { names: string[]; ids: Int32Array; drawn: Uint8Array; regions: Map<number, { name: string; systems: number[] }> } }>;
  const u = (await esm(pathToFileURL(path.join(src, 'data', 'pack.js')).href)).decodePack(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'sde.universe', 'universe.json')), 'demo');
  const markers: { id: string; system: number; kind: string; count: number; label?: string; text: string; tags: string[]; age: number }[] = [];
  const kinds = ['hostile', 'report', 'friendly', 'ping', 'status', 'info'], tagSets = [['red'], ['solo', 'red'], ['blue'], ['gate'], ['camp'], []];
  for (const [region, n] of [['Fountain', 67], ['Delve', 67], ['The Forge', 66]] as const) {
    const r = [...u.regions.values()].find(x => x.name === region);
    if (!r) return done(false, `region ${region} not in the pack`);
    const drawn = r.systems.filter(i => u.drawn[i] === 1);
    for (let k = 0; k < n; k++) {
      const i = drawn[Math.floor((k * drawn.length) / n)], j = markers.length;
      markers.push({ id: `demo${j}`, system: u.ids[i], kind: kinds[j % kinds.length], count: j % 7, ...(j % 5 === 0 ? { label: u.names[i].slice(0, 24) } : {}), text: `Demo marker ${j}`, tags: tagSets[j % tagSets.length], age: (j * 37) % 600 });
    }
  }
  // The client renews the whole layer every 30 s: `at` back-dated by the marker's age, `expiresAt` 90 s ahead of each send.
  const started = await host.evalIn(CLIENT, `(() => {
    const ms = ${JSON.stringify(markers)}, send = async () => {
      const now = Date.now();
      try { await eveCyno.services.call({ interface: 'evecyno.map', method: 'setLayer', params: { layerId: 'demo', label: 'Demo layer',
        markers: ms.map(m => ({ id: m.id, system: m.system, kind: m.kind, count: m.count, ...(m.label ? { label: m.label } : {}), text: m.text, tags: m.tags, at: now - m.age * 1000, expiresAt: now + 90000 })) } }); }
      catch (e) { window.__demoErr = e && e.code; }
    };
    void send(); setInterval(send, 30000); return 'started';
  })()`);
  if (started !== 'started') return done(false, 'the client loop did not start');
  await waitFor('the demo layer', 10_000, async () => { try { return Number(await host.evalIn(MAP, `document.querySelector('[data-t="map"]').getAttribute('data-markers')`)) >= markers.length - 3; } catch { return false; } }, 100)
    .catch(e => done(false, (e as Error).message));
  console.log(`DEMO_READY markers=${markers.length}`);
  await new Promise<void>(() => undefined);   // until the window is closed or the process is killed
}
