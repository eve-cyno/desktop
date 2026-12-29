// --test=intel-plugin: the Intel plugin's page (an extended plugin loaded from its own built folder, not shipped in the package) in the real host, headless, with the real map plugin as its only output. The plugins are the built
// folders plugins/intel/dist/dev.evecyno.intel and plugins/map/dist/dev.evecyno.map (their scripts/build.mjs). The grants come from the test seam (allowAll), and this mode runs Intel as a built-in on purpose (isBuiltIn below); intel-market runs the real installed rules.
// Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. No chat text is printed.
import * as cp from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { DataApiBroker } from './ai/dataapi';
import { DatasetBroker } from './ai/datasets';
import type { VaultSecrets } from './ai/secrets';
import type { AiSettingsStore } from './ai/settings';
import type { Cynod } from './cynod';
import { datasetPath, datasetReply, intelDatasetReplies, mcpToolsReply, startFakeAi, toolReply } from './fakeai';
import { revokeGrant, setChatChannels } from './grants';
import type { GrantRecord } from './grants';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { setPluginLevel } from './testmode-motion';
import { startFake, type Fake } from './testmode-updater';
import type { StartProduct } from './testmode-tray';
import { booted, clearUninstallRecords, clearWindowSpots, loaded, page, reporter, until } from './testmode-ui';
import { parseManifest } from './manifest';
import { installRecordsFile } from './market/wire';
import { TEST_BUILD } from './buildinfo';
import { updaterStateDir } from './updater/wire';
import { FakeCynod } from './hostapi/fakecynod';
import { textZoom } from './textzoom';
import esiScopes from './schemas/esi-scopes.json';
import type { PromptView } from '../shared/hostui';

const ID = 'dev.evecyno.intel';
const MAP = 'dev.evecyno.map';
const NET = 'dev.evecyno.intelnet';                      // the same page with a way out, not built in
const CHANNEL = 'Test Intel', CHANNEL2 = 'Test Intel Two';
const HOME = 'G95F-H', NEAR = '00GD-D', FAR = '9-VO0Q';  // NEAR is 2 jumps from HOME, FAR 6
const PILOT = 'Test Pirate', SPEAKER = 'Test Scout';     // names that must stay in the page
// The Gate camps golden (plugins/intel/test/fixtures), read with HOME as the only origin: the text of each gate as the view shows it, sorted.
const CAMP_TEXTS = [
  'Akpivem > 31000001 gate in Akpivem (0.8 high-sec): 6 ship kills and 1 pod in the last 58 min, by Example Alliance One (4), Example Alliance Two (1) and attackers in no alliance (1). Interdictor or HIC seen. Likely camp.',
  'Akpivem > 31000002 gate in Akpivem (0.8 high-sec): 2 structure kills in the last 35 min. A fight, not a camp.',
  'Jark > 31000001 gate in Jark (0.8 high-sec): 1 ship kill in the last 3 min, by Example Alliance Seven (1). Kills, no camp pattern.',
  'Lashesih > 31000001 gate in Lashesih (0.8 high-sec): 2 ship kills in the last 25 min, by an alliance not yet named (2). Kills, no camp pattern.',
  'Lashesih > 31000002 gate in Lashesih (0.8 high-sec): 1 ship kill and 1 pod in the last 90 min. Kills, no camp pattern.',
  'Sasta > 31000001 gate in Sasta (0.8 high-sec): 4 ship kills in the last 18 min, by Example Alliance One (1), Example Alliance Two (1), Example Alliance Three (1) and 1 more alliance. Kills, no camp pattern.',
  'Tanoo > 31000001 gate in Tanoo (0.9 high-sec): 3 ship kills in the last 40 min, by Example Alliance Five (3). Gank pattern (high-sec).',
  'Yuzier > 31000001 gate in Yuzier (0.9 high-sec): 1 ship kill in the last 6 min, by Example Alliance Eight (1). Kills, no camp pattern.',
];
const ROUTE_FROM = 'Tanoo', ROUTE_TO = 'Maspah';        // two gates apart, through Akpivem
const DATASET_ID_NAMES = ['Akpivem', 'Tanoo', 'Maspah', 'Yuzier', 'Lashesih', 'Sasta', 'Jark', 'Jita', HOME, NEAR, FAR, '30000142', '30000001', '30000003', '30000052', '30004598', '90000001', '90000002', 'Test Pilot Alpha', PILOT, SPEAKER]; // what must never leave in a dataset request
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
// The host answers `theme.get` through `themeFor`; this test host has no appearance service, so it hands the page the design's dark theme.
const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 2,
  colors: { window: '#080b11', background: '#0b0f17', surface: '#121a28', raised: '#1b2638', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  fonts: { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' },
};

// What the client writes: UTF-16LE with a BOM before every write.
const u16 = (s: string): Buffer => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);
const stamp = (at: Date): string => at.toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, '.');
function chatFile(dir: string, channel: string, listener: number): string {
  const at = new Date();
  const file = path.join(dir, `${channel}_${at.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_')}_${listener}.txt`);
  fs.appendFileSync(file, u16(`\r\n\r\n  ------\r\n\r\n  Channel ID:      player_0000\r\n  Channel Name:    ${channel}\r\n  Listener:        Test Pilot Alpha\r\n  Session started: ${stamp(at)}\r\n  ------\r\n\r\n`));
  return file;
}
const say = (file: string, speaker: string, text: string, at = new Date()): void => { fs.appendFileSync(file, u16(`[ ${stamp(at)} ] ${speaker} > ${text}\r\n`)); };

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(25);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

export async function runIntelTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 170_000); // armed first: nothing below may hang the run
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'intel', 'dist', ID);
  const mapSrc = path.resolve(__dirname, '..', '..', 'plugins', 'map', 'dist', MAP);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/intel/scripts/build.mjs)');
  if (!fs.existsSync(path.join(mapSrc, 'plugin.json'))) return done(false, 'map plugin not built (node plugins/map/scripts/build.mjs)');

  // The data service on a local server, keyless, as a user with no data key: no run of this step goes to the real one.
  const fake = await startFakeAi();
  const dataApi = new DataApiBroker({ base: fake.base, secrets: {} as VaultSecrets, settings: { get: () => ({ dataKeySet: false }) } as unknown as AiSettingsStore, log: () => undefined });
  // The dataset cache on the same server, in a folder of its own and on a clock the run can move: a file is asked again once its floor has passed on that clock.
  const dsDir = mkTemp('evecyno-intel-datasets-');
  const clock = { skew: 0 };
  const datasets = new DatasetBroker({ base: fake.base, dir: dsDir, now: () => Date.now() + clock.skew, userAgent: 'EVE-Cyno/test' });
  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno Intel plugin' });
  const opened: string[] = [];
  // isBuiltIn on purpose: this mode runs Intel as a built-in; intel-market runs the real installed rules.
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), isBuiltIn: id => id === ID || id === MAP, dataApi, datasets, openLink: async url => { opened.push(url); } });
  host.themeFor = () => THEME;
  host.grants.revoke(ID); // the profile outlives a run
  host.grants.revoke(MAP);
  host.grants.revoke(NET);
  const sentToMap: string[] = [];
  const realCall = host.services.call.bind(host.services);
  // How far the Intel page's clock runs ahead of the host's, in ms (the gate checks pin it to the goldens' date). In the product every page reads the one system clock;
  // the Map's clock here stays the host's (it takes `Date.now` when its page starts), so a Map call from the Intel page gets its times put back on the host clock.
  // Without this, a run later in the day than the pin sent camp markers already expired by the Map's clock, and the Map skipped them (`skipped: expired`).
  let pageAhead = 0;
  const onHostClock = (params: unknown): unknown => {
    if (pageAhead === 0 || params === null || typeof params !== 'object') return params;
    const back = <T extends { at?: number; expiresAt?: number }>(x: T): T => ({ ...x, ...(typeof x.at === 'number' ? { at: x.at - pageAhead } : {}), ...(typeof x.expiresAt === 'number' ? { expiresAt: x.expiresAt - pageAhead } : {}) });
    const p = params as { markers?: unknown; routes?: unknown };
    return { ...p, ...(Array.isArray(p.markers) ? { markers: p.markers.map(back) } : {}), ...(Array.isArray(p.routes) ? { routes: p.routes.map(back) } : {}) };
  };
  host.services.call = (consumer, g, iface, method, params, pageKey) => { sentToMap.push(JSON.stringify(params ?? null)); return realCall(consumer, g, iface, method, consumer === ID && iface === 'evecyno.map' ? onHostClock(params) : params, pageKey); };
  const logsRoot = process.env.EVE_LOGS_DIR;   // main.ts sets it for this step, before cynod starts
  if (!logsRoot || !path.isAbsolute(logsRoot)) return done(false, 'EVE_LOGS_DIR is not an absolute path');
  const chatDir = path.join(logsRoot, 'Chatlogs');
  fs.rmSync(chatDir, { recursive: true, force: true });
  const bounds = { x: 0, y: 0, width: 1000, height: 700 };
  const step = (name: string, why: string): void => { console.log(`IN-E ${name}: ${why}`); };

  try {
    if ((await host.open(copyPlugin(mapSrc, MAP), bounds)) === null) return done(false, 'the map did not load');
    await waitFor('the map page', 15_000, () => host.isReady(MAP));
    // The Gate camps switch starts on, and a page that starts with it on downloads the gate file on the system clock, before this test scripts the file and pins the page clock
    // (the 60 s floor counts on that clock). So the test profile starts with the switch stored off; the Gate camps checks below turn it on by a click.
    const storageFile = path.join(app.getPath('userData'), 'plugins', ID, 'storage.json');
    const before: Record<string, unknown> = fs.existsSync(storageFile) ? JSON.parse(fs.readFileSync(storageFile, 'utf8')) as Record<string, unknown> : {};
    fs.mkdirSync(path.dirname(storageFile), { recursive: true });
    fs.writeFileSync(storageFile, JSON.stringify({ ...before, 'map-camps': false }));
    // Beside the window, as the product parks a view it does not show.
    if ((await host.open(copyPlugin(src, ID), { ...bounds, x: bounds.width + 100 })) === null) return done(false, 'the plugin did not load');
    await waitFor('the page', 15_000, () => host.isReady(ID));
    const js = <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;

    const caps = await js<{ features: Record<string, boolean>; services: Record<string, string> }>(`eveCyno.host.capabilities()`);
    if (caps.features.data !== true) return done(false, 'IN-E-data: the data namespace is missing');
    if (typeof caps.services['evecyno.map'] !== 'string') return done(false, 'IN-E-map: the map service is missing');
    step('IN-E-caps', 'data and the map service are there');
    if (caps.features.chat !== true) return done(false, 'IN-E-chat: the chat namespace is missing');
    for (const n of ['ai', 'account']) if (caps.features[n] === true) return done(false, `IN-E-no-${n}: the plugin got ${n}`);
    if (caps.features.dataapi !== true) return done(false, 'IN-E-dataapi: the data API is missing');
    step('IN-E-narrow', 'the data API, and no ai and no account');

    // The map must stay on top and draw: the plugin's page is the hidden one here, as when a user reads the map and pastes nothing.
    const mapJs = <T>(code: string): Promise<T> => host.evalIn(MAP, code) as Promise<T>;
    host.setViewVisible(ID, false);
    // The alarm's sound has to play while the user looks at the game: view and window are hidden here. What a page in a BaseWindow says about that differs by platform, so the step prints it and does not rest on it.
    win.hide();
    const hiddenSays = await js<boolean>('document.hidden');
    const tone = await js<boolean>(`import('./app/sound.js').then(async m => { for (const id of m.TONE_IDS) if (!await m.playTone(id)) return false; return true; })`);
    win.show();
    if (tone !== true) return done(false, 'IN-E-tone: no tone from a hidden page');
    step('IN-E-tone', `a tone plays with the view and the window hidden (document.hidden ${hiddenSays})`);
    await mapJs(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
    // The map keeps its view in the profile too: a region left by another run would hide the systems these steps use.
    await waitFor('the map to load', 15_000, () => mapJs<boolean>(`!document.querySelector('[data-t="tab-universe"]').disabled`));
    await mapJs(`document.querySelector('[data-t="tab-universe"]').click()`);
    const rings = async (): Promise<number> => Number(((await mapJs<string | null>(`document.querySelector('[data-t="canvas"]').getAttribute('data-frame')`)) ?? '0 0 0').split(' ')[2]);
    const paste = (text: string): Promise<unknown> => js(`(() => {
      const t = document.querySelector('[data-t="paste-text"]');
      t.value = ${JSON.stringify(text)};
      document.querySelector('[data-t="paste"]').requestSubmit();
    })()`);
    const count = (kind: string): Promise<number> => js<number>(`document.querySelectorAll('[data-t="feed-row"][data-kind="${kind}"]').length`);

    // The map keeps its kind filter in the profile, and the profile outlives a run: every step sets the filter it needs.
    const onlyKind = (kind: string | null): Promise<unknown> => mapJs(`(() => {
      for (const b of document.querySelectorAll('[data-t="filter-kind"]')) if ((b.getAttribute('aria-pressed') === 'true') !== (b.getAttribute('data-kind') === ${JSON.stringify(kind)})) b.click();
    })()`);
    await onlyKind(null);

    await waitFor('the feed', 15_000, () => js<boolean>(`document.querySelector('[data-t="feed"]') !== null`));
    const bandState = (t: string): Promise<string | null> => js<string | null>(`document.querySelector('[data-t="${t}"]')?.getAttribute('data-state') ?? null`);
    const bandText = (t: string): Promise<string> => js<string>(`document.querySelector('[data-t="${t}"]')?.textContent ?? ''`);
    await host.contributions.setSetting(ID, 'homeSystems', '');   // settings and storage outlive a run too
    await js(`eveCyno.storage.delete({ key: 'regions' })`);
    await waitFor('the band', 5_000, async () => (await bandState('band-channels')) === 'none' && (await bandState('band-references')) === 'none');
    if (await js<boolean>(`document.querySelector('[data-t="band-channels-pick"]') === null`)) return done(false, 'IN-E-band: no Pick channels button');
    step('IN-E-band', 'no channels and no references: the band says so and offers the picker');
    const look = await js<{ bg: string; scheme: string | null }>(`({ bg: getComputedStyle(document.querySelector('[data-t="intel"]')).backgroundColor, scheme: document.querySelector('[data-t="intel"]').getAttribute('data-scheme') })`);
    if (look.bg !== 'rgb(11, 15, 23)' || look.scheme !== 'dark') return done(false, `IN-E-theme: ${look.bg} ${look.scheme}`);
    step('IN-E-theme', 'the page wears the host theme');

    await paste('G95F-H  Pilot1 +11  3 hurricane 2 sabre gate\nthanks all\nhttps://example.com/page');
    await waitFor('one report row', 5_000, async () => (await count('report')) === 1);
    await waitFor('one ring on the map', 10_000, async () => (await rings()) === 1);
    const result = await js<string>(`document.querySelector('[data-t="paste-result"]').textContent`);
    if (result !== 'Read 3 lines: 1 report, 2 not intel.') return done(false, `IN-E-paste: the result says ${result}`);
    if (await js<string>(`document.querySelector('[data-t="paste-text"]').value`) !== '') return done(false, 'IN-E-paste: the box kept the text');
    if (await js<string>(`document.querySelector('[data-t="open-count"]').textContent`) !== '1 open') return done(false, 'IN-E-open: the open count is wrong');
    step('IN-E-paste', 'three lines: one row, one ring, the rest dropped');
    if (await js<string | null>(`document.querySelector('[data-t="band-map"]').getAttribute('data-state')`) !== 'ok') return done(false, 'IN-E-map-ok: the band does not say the map is there');
    const asked = await js<{ layerKnown: boolean }>(`eveCyno.services.call({ interface: 'evecyno.map', method: 'updateMarkers', params: { layerId: 'reports', markers: [] } })`);
    if (asked.layerKnown !== true) return done(false, 'IN-E-map-check: the map does not answer an empty update');
    step('IN-E-map-check', 'the writer can ask the map how it is');

    await js(`document.querySelector('[data-t="feed-row"] .in-row-main').click()`);
    const shown = await js<string>(`document.querySelector('[data-t="feed-line"]').textContent`);
    if (!shown.includes('3 hurricane')) return done(false, 'IN-E-line: the opened row does not show the line');
    step('IN-E-line', 'the row opens on the line as it was written');

    // Everything starts from a click. The open row has the strip; the report that made the row asked the data service nothing.
    if (fake.requests.length !== 0) return done(false, 'IN-E-click: a report reached the data service');
    if (await js<boolean>(`document.querySelector('[data-t="feed-actions"] [data-t="feed-kills"]') === null || document.querySelector('[data-t="feed-route"]') === null`)) return done(false, 'IN-E-strip: no action strip');
    if (await js<number>(`document.querySelectorAll('[data-t="feed-waypoint"]').length`) !== 0) return done(false, 'IN-E-strip: a waypoint chip with no character online');
    if (!(await js<string>(`document.querySelector('[data-t="feed-note"]').textContent`)).startsWith('No selected character is online')) return done(false, 'IN-E-strip: the strip does not say why');
    step('IN-E-strip', 'an open row has Kills and Route, and says why there is no waypoint');
    fake.script('POST', '/v1/mcp', mcpToolsReply([{ name: 'get_recent_kills', description: 'Recent kills', inputSchema: { type: 'object' } }]));
    fake.script('POST', '/v1/tool/get_recent_kills', toolReply('get_recent_kills', 'two kills', {
      system: HOME, hours: 1, as_of: new Date().toISOString(), count: 2,
      kills: [
        { time: new Date().toISOString(), ship: 'Hurricane', value: 48_200_000, attackers: 6, url: 'https://zkillboard.com/kill/1/' },
        { time: new Date().toISOString(), ship: 'Capsule', value: 10_000, attackers: 1, url: 'https://zkillboard.com/kill/2/' },
      ],
    }, [{ name: 'zKillboard', url: 'https://zkillboard.com/', license: 'test license' }]));
    await js(`document.querySelector('[data-t="feed-kills"]').click()`);
    await waitFor('the kill list', 5_000, () => js<boolean>(`document.querySelector('[data-t="kills"]')?.getAttribute('data-state') === 'ready'`));
    if (await js<number>(`document.querySelectorAll('[data-t="kills-row"]').length`) !== 2) return done(false, 'IN-E-kills: not two rows');
    if (!(await js<string>(`document.querySelector('[data-t="kills-attribution"]').textContent`)).includes('zKillboard')) return done(false, 'IN-E-kills: no attribution');
    await js(`document.querySelector('.in-kill-url').click()`);
    await sleep(300);
    if (opened.length !== 0) return done(false, `IN-E-link: a script click opened ${opened.join(' ')}`);
    // Only a view inside the window takes real input: this page is parked beside it, so it comes in for this click.
    host.setViewVisible(ID, true);
    host.placeView(ID, { win, bounds });
    await waitFor('the page to have a size', 5_000, () => js<boolean>('innerHeight > 0'));
    const link = await js<{ x: number; y: number }>(`(() => { const b = document.querySelector('.in-kill-url'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    host.focusView(ID);
    await sleep(100);
    host.inputIn(ID, { type: 'mouseMove', ...link });
    host.inputIn(ID, { type: 'mouseDown', ...link, button: 'left', clickCount: 1 });
    host.inputIn(ID, { type: 'mouseUp', ...link, button: 'left', clickCount: 1 });
    await waitFor('the kill link', 5_000, () => opened.length === 1);
    host.placeView(ID, null);
    host.setViewVisible(ID, false);
    if (opened[0] !== 'https://zkillboard.com/kill/1/') return done(false, `IN-E-link: opened ${opened.join(' ')}`);
    step('IN-E-link', 'a real click opens the kill in the browser, and a script click does not');
    const askedKills = fake.requests.find(r => r.path === '/v1/tool/get_recent_kills');
    if (JSON.stringify(askedKills?.body) !== JSON.stringify({ system: HOME })) return done(false, `IN-E-kills: the data service got ${JSON.stringify(askedKills?.body)}`);
    step('IN-E-kills', 'a click lists the kills with attribution, and only the system left');
    // The writer sends on its own timer: wait for the call, or the ring below can be counted before the kills arrive.
    await waitFor('the kills marker', 5_000, () => sentToMap.some(s => s.includes('"layerId":"kills"') && s.includes('"label":"2 kills"') && !s.includes('hostile')));
    await onlyKind('report');
    await waitFor('the kills ring', 5_000, async () => (await rings()) === 1);
    await onlyKind(null);
    step('IN-E-kills-map', 'the kills are a report marker in their own sub-layer');
    // No character is online in this run: the map's side of Route, with what App.route sends.
    const way = await js<{ found: boolean; legs: { id: number }[] }>(`eveCyno.services.call({ interface: 'evecyno.map', method: 'route', params: { from: ${JSON.stringify(HOME)}, to: ${JSON.stringify(NEAR)}, type: 'gate', useJumpBridges: true } })`);
    if (way.found !== true || way.legs.length !== 3) return done(false, `IN-E-route: ${JSON.stringify(way)}`);
    const drawn = await js<{ skippedCount: number }>(`eveCyno.services.call({ interface: 'evecyno.map', method: 'setLayer', params: { layerId: 'routes', label: 'Route', routes: [{ id: 'route', type: 'gate', legs: ${JSON.stringify(way.legs.map(l => l.id))}, label: 'To x', expiresAt: Date.now() + 3600000 }] } })`);
    if (drawn.skippedCount !== 0) return done(false, `IN-E-route: the map skipped ${JSON.stringify(drawn)}`);
    await js(`eveCyno.services.call({ interface: 'evecyno.map', method: 'clearLayer', params: { layerId: 'routes' } })`);
    step('IN-E-route', 'the map draws the legs its route answers, with bridges asked for');

    await paste('G95F-H clr');
    await waitFor('the clear row', 5_000, async () => (await count('clear')) === 1);
    await waitFor('the open count', 5_000, async () => (await js<string>(`document.querySelector('[data-t="open-count"]').textContent`)) === '0 open');
    // A clr leaves no marker of its own and takes the report's away. A filter keeps a kills ring of this run out of the count.
    await sleep(700); // past one writer flush
    await onlyKind('status');
    await waitFor('no status ring', 5_000, async () => (await rings()) === 0);
    await onlyKind('hostile');
    await waitFor('no hostile ring', 5_000, async () => (await rings()) === 0);
    step('IN-E-clear', 'clr took the marker off the map');

    await paste('Keba Sabre');
    await waitFor('the uncertain row', 5_000, async () => (await count('ambiguous')) === 1);
    await sleep(700);
    if ((await rings()) !== 0) return done(false, 'IN-E-ambiguous: an uncertain line reached the map');
    await js(`document.querySelector('[data-t="feed-candidate"]').click()`);
    await waitFor('the picked row', 5_000, async () => (await count('ambiguous')) === 0 && (await count('report')) === 2);
    await waitFor('the picked ring', 5_000, async () => (await rings()) === 1);
    step('IN-E-ambiguous', 'nothing on the map before the click, a marker after it');

    const stored = (await js<string[]>(`eveCyno.storage.keys()`)).filter(k => k !== 'map-camps');   // seeded above
    if (stored.length !== 0) return done(false, `IN-E-storage: stored ${stored.join(' ')}`);
    step('IN-E-storage', 'paste keeps nothing');

    // Channels: the picks are the user's, so they go in through the store. Two listeners in one channel, a second channel, a home system.
    await host.contributions.setSetting(ID, 'homeSystems', HOME);
    await waitFor('the home reference', 5_000, async () => (await bandState('band-references')) === 'ok');
    if (!(await bandText('band-references')).includes(`home: ${HOME}`)) return done(false, 'IN-E-home: the band does not name the home');
    step('IN-E-home', 'a settings change applies without a restart');

    fs.mkdirSync(chatDir, { recursive: true });
    const one = chatFile(chatDir, CHANNEL, 90000001), two = chatFile(chatDir, CHANNEL, 90000002), other = chatFile(chatDir, CHANNEL2, 90000001);
    setChatChannels(host.grants, ID, [CHANNEL, CHANNEL2]);
    await waitFor('the channels to show as followed', 15_000, async () => (await bandState('band-channels')) === 'quiet');
    step('IN-E-channels', 'the picks reach the page and a live file is followed');

    const rowsNow = await js<number>(`document.querySelectorAll('[data-t="feed-row"]').length`);
    const line = `${NEAR} ${PILOT} +3 hurricane`;
    const at = new Date();
    say(one, SPEAKER, line, at); say(two, SPEAKER, line, at);
    await waitFor('the channel row', 10_000, async () => (await js<number>(`document.querySelectorAll('[data-t="feed-row"]').length`)) === rowsNow + 1);
    await sleep(1500);   // past the dedupe and two tail polls: a copy would be here by now
    if (await js<number>(`document.querySelectorAll('[data-t="feed-row"]').length`) !== rowsNow + 1) return done(false, 'IN-E-one-row: two listeners gave two rows');
    step('IN-E-one-row', 'two listeners, one line, one row');
    await waitFor('a hostile ring', 10_000, async () => (await rings()) === 2);
    step('IN-E-marker', 'a hostile marker on the real map');
    await waitFor('the alarm', 5_000, () => host.notifications.list().some(n => n.title.includes(NEAR)));
    const alarm = host.notifications.list().find(n => n.title.includes(NEAR));
    if (alarm?.body !== `2 jumps from home: ${HOME}` || alarm.severity !== 'alert') return done(false, `IN-E-alarm: ${alarm?.severity} ${alarm?.body}`);
    step('IN-E-alarm', 'a notification at 2 jumps from a home system');
    await waitFor('the band to say listening', 5_000, async () => (await bandState('band-channels')) === 'listening');

    say(other, SPEAKER, `${FAR} +1`);
    await waitFor('the second row', 10_000, async () => (await js<number>(`document.querySelectorAll('[data-t="feed-row"]').length`)) === rowsNow + 2);
    await waitFor('both listening', 5_000, async () => (await bandState('band-channels')) === 'listening');
    await js(`(() => { const f = document.querySelector('[data-t="filter-channel"]'); f.value = ${JSON.stringify(CHANNEL2)}; f.dispatchEvent(new Event('change')); })()`);
    if (await js<number>(`document.querySelectorAll('[data-t="feed-row"]').length`) !== 1) return done(false, 'IN-E-filter: the filter did not narrow the feed');
    await js(`(() => { const f = document.querySelector('[data-t="filter-channel"]'); f.value = ''; f.dispatchEvent(new Event('change')); })()`);
    step('IN-E-filter', 'the channel filter narrows the feed');
    if (host.notifications.list().some(n => n.title.includes(FAR))) return done(false, 'IN-E-far: an alarm at 6 jumps');
    step('IN-E-far', 'nothing at 6 jumps');

    say(one, SPEAKER, `${NEAR} clr`);
    await waitFor('the channel clear', 10_000, async () => (await count('clear')) === 2);
    await sleep(700);
    await waitFor('no ring for the cleared system', 5_000, async () => (await rings()) === 2);   // Keba and FAR
    step('IN-E-channel-clear', 'a clr on a channel closes the system and takes its dots away');

    for (const text of sentToMap) if (text.includes(PILOT) || text.includes(SPEAKER)) return done(false, 'IN-E-no-names: a name reached a service call');
    if (sentToMap.length === 0) return done(false, 'IN-E-no-names: the spy saw no call');
    for (const n of host.notifications.list()) if (`${n.title} ${n.body ?? ''}`.includes(PILOT) || `${n.title} ${n.body ?? ''}`.includes(SPEAKER)) return done(false, 'IN-E-no-names: a name reached a notification');
    step('IN-E-no-names', `${sentToMap.length} service calls and the toasts carry no pilot`);
    await waitFor('the region counts', 5_000, async () => (await js<string[]>(`eveCyno.storage.keys()`)).includes('regions'));
    const keptKeys = (await js<string[]>(`eveCyno.storage.keys()`)).filter(k => k !== 'map-camps');
    const kept = JSON.stringify(await js<unknown>(`eveCyno.storage.get({ key: 'regions' })`));
    if (keptKeys.length !== 1 || kept.includes(PILOT) || kept.includes(SPEAKER)) return done(false, 'IN-E-kept: storage holds more than region counts');
    step('IN-E-kept', 'storage holds region counts and no name');


    // ---- Gate camps, Route danger and Roam targets: the published files come from the fake server, the Map is the real one ----
    // The goldens go out byte for byte. The second gates-now answer is the same file with two gates between real systems (a route's hops are told by the gates between them).
    const goldens = intelDatasetReplies(path.resolve(__dirname, '..', '..', 'plugins', 'intel', 'test', 'fixtures'));
    const gatesFile = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'plugins', 'intel', 'test', 'fixtures', 'intel-gates-now.v1.golden.json'), 'utf8')) as { gates: Record<string, unknown>[] };
    const route = (system_id: number, to_system_id: number, state: string, ships: number): Record<string, unknown> => ({
      system_id, to_system_id, state, ship_kills_60m: ships, ship_kills_120m: ships, pod_kills_60m: 0, pod_kills_120m: 0, structure_kills_60m: 0,
      first_kill: '2026-11-14T11:30:00Z', last_kill: '2026-11-14T11:50:00Z', groups: 1, attackers: [], no_alliance_kills: 0, dictor_hic: false, smartbomb: false, max_attackers: 3,
    });
    gatesFile.gates.push(route(30000001, 30000003, 'likely_camp', 5), route(30000003, 30000052, 'kills', 1));   // Tanoo > Akpivem, Akpivem > Maspah
    fake.script('GET', datasetPath('intel-gates-now'), goldens['intel-gates-now']);
    const newer = datasetReply(JSON.stringify(gatesFile), { maxAge: 60 });
    fake.script('GET', datasetPath('intel-gates-now'), { ...newer, headers: { ...newer.headers, 'x-content-type-options': 'nosniff' } });
    fake.script('GET', datasetPath('intel-systems-hour'), goldens['intel-systems-hour']);
    fake.script('GET', datasetPath('intel-gates-profile'), goldens['intel-gates-profile']);
    const mark = fake.requests.length;
    const tab = async (id: string): Promise<void> => { await js(`document.querySelector('[data-t="view-${id}"]').click()`); };
    const exists = (hook: string): Promise<boolean> => js<boolean>(`document.querySelector('[data-t="${hook}"]') !== null`);
    const stateOf = (hook: string): Promise<string | null> => js<string | null>(`document.querySelector('[data-t="${hook}"]')?.getAttribute('data-state') ?? null`);
    const layerRow = (layer: string): Promise<string | null> => mapJs<string | null>(`document.querySelector('[data-t="layer-row"][data-layer="${layer}"]')?.textContent ?? null`);
    if (await mapJs<string | null>(`document.querySelector('[data-t="btn-layers"]').getAttribute('aria-pressed')`) !== 'true') await mapJs(`document.querySelector('[data-t="btn-layers"]').click()`);
    if (!(await exists('views')) || !(await exists('feed'))) return done(false, 'IN-G-tabs: the page has no tab bar or no feed');
    // The goldens are dated 2026-11-14T12:00:00Z and go out byte for byte. The page clock is pinned to that plus 3 minutes (and runs on from there), so the snapshot reads as current;
    // `skew` moves it by hours for the age checks, and the route check below moves it 2 minutes on. `ahead` sets the page offset and its host mirror `pageAhead` (see the spy):
    // a lower mirror goes first and a higher one last, so a call in flight meanwhile reaches the Map later-expiring, never already expired.
    await js(`(() => { const real = Date.now.bind(Date); window.__ahead = 0; Date.now = () => real() + window.__ahead; })()`);
    const ahead = async (ms: number): Promise<void> => { if (ms < pageAhead) pageAhead = ms; await js(`window.__ahead = ${ms}`); pageAhead = ms; };
    const pinned = Date.parse('2026-11-14T12:00:00Z') + 180_000 - Date.now();
    await ahead(pinned);
    const skew = (ms: number): Promise<void> => ahead(pinned + ms);
    const OUT_OF_DATE = 'Gate camp data is out of date (last update 3 h ago).';
    await waitFor('the camps layer, listed as off', 10_000, async () => /Gate camps \(off in Intel\)/.test((await layerRow('camps')) ?? ''));
    step('IN-G-off-listed', 'with the switch stored off the Map still lists the layer, labelled as off, before the Gate camps tab is opened');
    await tab('camps');
    if (await exists('feed') || !(await exists('camps'))) return done(false, 'IN-G-tabs: the Gate camps tab did not replace the feed');
    await waitFor('the gate camps', 15_000, async () => (await stateOf('camps')) !== 'loading');
    if ((await stateOf('camps')) !== 'ready') return done(false, `IN-G-camps: the view is ${await stateOf('camps')}`);
    await js(`(() => { const n = document.querySelectorAll('[data-t="camps-row"]').length; for (let i = 0; i < n; i++) document.querySelectorAll('[data-t="camps-row"] .in-camp-main')[i].click(); })()`);
    const shownTexts = (await js<string[]>(`[...document.querySelectorAll('[data-t="camps-text"]')].map(e => e.textContent)`)).sort();
    if (JSON.stringify(shownTexts) !== JSON.stringify(CAMP_TEXTS)) return done(false, `IN-G-camps: the rows say ${JSON.stringify(shownTexts)}`);
    step('IN-G-camps', 'the golden has 8 gates, all in a state the view knows; it lists each with its exact sentence');
    await waitFor('the profile line', 10_000, async () => (await js<number>(`document.querySelectorAll('[data-t="camps-profile"]').length`)) > 0);
    step('IN-G-profile', 'an open row reads the 28-day profile');

    await js(`document.querySelector('[data-t="camps-map"]').click()`);
    await waitFor('the camps layer', 10_000, async () => /Gate camps/.test((await layerRow('camps')) ?? '') && /2 markers/.test((await layerRow('camps')) ?? ''));
    if (!sentToMap.some(t => t.includes('"layerId":"camps"') && t.includes('"label":"fight"') && t.includes('"label":"gank"'))) return done(false, 'IN-G-map: no camps marker went to the Map');
    step('IN-G-map', 'Show on map put 2 markers (the fight and the gank system; the kills-only systems get none) in the camps sub-layer of the real Map');
    await js(`document.querySelector('[data-t="camps-map"]').click()`);
    await waitFor('the camps layer to read as off', 10_000, async () => /Gate camps \(off in Intel\)/.test((await layerRow('camps')) ?? ''));

    // The route file is a newer one, asked again after its floor: the hops of the route need gates between real systems.
    clock.skew = 120_000;
    await skew(120_000);
    await tab('feed');   // `openOnly` keeps a view on through the switch, so a tab switch starts no fetch, and moving `Date.now` fires no `setTimeout`: the 60 s tick is still up to 60 s away
    await tab('route');
    await js(`(() => { document.querySelector('[data-t="route-from"]').value = ${JSON.stringify(ROUTE_FROM)}; document.querySelector('[data-t="route-to"]').value = ${JSON.stringify(ROUTE_TO)}; document.querySelector('[data-t="route-form"]').requestSubmit(); })()`);
    await waitFor('the route danger', 15_000, async () => (await stateOf('route')) === 'ready');
    const head = await js<string>(`document.querySelector('[data-t="route-head"]').textContent`);
    if (head !== '2 jumps. Worst hop 1: Tanoo > Akpivem, Likely camp.') return done(false, `IN-G-route: the head says ${head}`);
    const hops = await js<{ n: number; worst: string }>(`({ n: document.querySelectorAll('[data-t="route-hop"]').length, worst: document.querySelector('[data-t="route-hop"][data-worst="1"]')?.textContent ?? '' })`);
    if (hops.n !== 2 || !hops.worst.includes('Tanoo > Akpivem') || !hops.worst.includes('worst hop')) return done(false, `IN-G-route: ${JSON.stringify(hops)}`);
    step('IN-G-route', 'a two-hop route from the real Map names hop 1, Tanoo > Akpivem, as the worst');
    await js(`document.querySelector('[data-t="route-map"]').click()`);
    await waitFor('the danger layer', 10_000, async () => /Route danger/.test((await layerRow('danger')) ?? '') && /1 route/.test((await layerRow('danger')) ?? ''));
    step('IN-G-route-map', 'the route is drawn in the danger sub-layer');
    await skew(0);
    await js(`document.querySelector('[data-t="route-map"]').click()`);
    await waitFor('the danger layer to go', 10_000, async () => (await layerRow('danger')) === null);

    // Out of date on the Route danger tab: Avoid is disabled and dimmed with its reason, and Check route shows the sentence in place of the head (the design's "Data out of date" frame).
    await skew(3 * 3_600_000);
    await js(`document.querySelector('[data-t="route-form"]').requestSubmit()`);
    await waitFor('the out-of-date route', 15_000, async () => (await stateOf('route')) === 'out_of_date');
    const ood = await js<{ disabled: boolean; describedby: string | null; title: string | null; opacity: string; head: string; headId: string | null; hops: number }>(`(() => {
      const box = document.querySelector('[data-t="route-avoid"]'), head = document.querySelector('[data-t="route-head"]');
      return { disabled: box.disabled, describedby: box.getAttribute('aria-describedby'), title: box.getAttribute('title'), opacity: getComputedStyle(box.parentElement).opacity,
        head: head.textContent, headId: head.getAttribute('id'), hops: document.querySelectorAll('[data-t="route-hop"]').length };
    })()`);
    if (!ood.disabled || ood.describedby !== 'in-route-head' || ood.title !== OUT_OF_DATE || ood.opacity !== '0.45' || ood.head !== OUT_OF_DATE || ood.headId !== 'in-route-head' || ood.hops !== 0) return done(false, `IN-G-out-of-date: ${JSON.stringify(ood)}`);
    step('IN-G-out-of-date', 'out of date: Avoid disabled (title, described by the head, opacity 0.45), the head holds the sentence, no hop row');
    // The same hours past the snapshot on the Gate camps tab: no row, the out-of-date message. A redraw is the map switch clicked twice (the views redraw at least once a minute; this makes it now).
    // The skew stays inside this block: the controller counts its 60 s floor on the page clock, so moving it earlier would hold back the newer gates file of the route check.
    const redraw = async (): Promise<void> => { for (let i = 0; i < 2; i++) await js(`document.querySelector('[data-t="camps-map"]').click()`); };
    await tab('camps');
    await redraw();
    await waitFor('the out-of-date message', 10_000, async () => (await stateOf('camps')) === 'unavailable');
    const campsMsg = await js<string>(`document.querySelector('[data-t="camps-state"]')?.textContent ?? ''`);
    if (campsMsg !== `Out of date${OUT_OF_DATE}` || (await js<number>(`document.querySelectorAll('[data-t="camps-row"]').length`)) !== 0) return done(false, `IN-G-old: the Gate camps view says ${campsMsg}`);
    await skew(0);
    await redraw();
    await waitFor('the rows to come back', 10_000, async () => (await stateOf('camps')) === 'ready');
    step('IN-G-old', 'three hours past the snapshot the Gate camps view lists no row and says the data is out of date; back at 3 minutes it lists again');

    // What the Roam list must hold, computed here from the bundled pack by a second implementation (a breadth-first walk over its gate pairs, the displayed security of the Map's rule,
    // the camped systems of the file the fake server sends): every system within the jumps, in the checked bands, with no likely camp or fight on a gate.
    const pack = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'sde.universe', 'universe.json'), 'utf8')) as { systems: { id: number[]; name: string[]; security: number[] }; gates: number[] };
    const sysIndex = new Map(pack.systems.id.map((id, i) => [id, i]));
    const adj: number[][] = pack.systems.id.map(() => []);
    for (let g = 0; g < pack.gates.length; g += 2) { adj[pack.gates[g]].push(pack.gates[g + 1]); adj[pack.gates[g + 1]].push(pack.gates[g]); }
    const campedIds = new Set((gatesFile.gates as { system_id: number; state: string }[]).filter(g => g.state === 'likely_camp' || g.state === 'fight').map(g => g.system_id));
    const expectedRoam = (from: string, jumps: number): string[] => {
      const start = pack.systems.name.indexOf(from);
      const seen = new Map<number, number>([[start, 0]]);
      let wave = [start];
      for (let n = 1; n <= jumps && wave.length > 0; n++) { const next: number[] = []; for (const i of wave) for (const w of adj[i]) if (!seen.has(w)) { seen.set(w, n); next.push(w); } wave = next; }
      return [...seen.keys()].filter(i => !campedIds.has(pack.systems.id[i])).map(i => pack.systems.name[i]).sort();
    };
    const roamNames = (): Promise<string[]> => js<string[]>(`[...document.querySelectorAll('[data-t="roam-row"] .in-sys')].map(x => x.textContent).sort()`);
    const shaded = async (n: number): Promise<boolean> => { const row = (await layerRow('roam')) ?? ''; return /Roam targets/.test(row) && new RegExp(`(?:^|\\D)${n} systems? shaded`).test(row); };
    const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

    await tab('roam');
    if (await js<string>(`document.querySelector('[data-t="roam-jumps"]').value`) !== '' || await js<number>(`document.querySelectorAll('[data-t="roam-sec"] input:checked').length`) !== 3) return done(false, 'IN-G-roam: the first run is not an empty Jumps field with all three bands checked');
    await js(`(() => { document.querySelector('[data-t="roam-start"]').value = 'Jita'; document.querySelector('[data-t="roam-jumps"]').value = '3'; document.querySelector('[data-t="roam-form"]').requestSubmit(); })()`);
    await waitFor('the roam targets', 15_000, async () => (await stateOf('roam')) === 'ready');
    const want3 = expectedRoam('Jita', 3);
    const got3 = await roamNames();
    if (!sameList(got3, want3)) return done(false, `IN-G-roam: ${got3.length} rows, expected ${want3.length} (every system within 3 jumps of Jita, not camped)`);
    const countLine = await js<string>(`document.querySelector('[data-t="roam-count"]').textContent`);
    if (countLine !== `${want3.length} systems within 3 jumps of Jita in the checked bands; kills and jumps of the last ESI hour.`) return done(false, `IN-G-roam: the count line says ${countLine}`);
    await js(`document.querySelector('[data-t="roam-map"]').click()`);
    await waitFor('the roam heat', 10_000, async () => shaded(want3.length));
    step('IN-G-roam', `${want3.length} systems within 3 jumps of Jita listed (no top 10), the count line says so, and the Map shades ${want3.length} systems in the roam sub-layer (areas, Map 1.2.0)`);
    await js(`document.querySelector('[data-t="roam-map"]').click()`);
    await waitFor('the roam layer to go', 10_000, async () => (await layerRow('roam')) === null);

    // Every system of the universe: the whole list is in the DOM. The time from Find targets to the rows on screen is logged (no budget; a slow number is a finding).
    const wantAll = expectedRoam('Jita', 1_000_000);
    const findMs = await js<number>(`(async () => {
      const t0 = performance.now();
      document.querySelector('[data-t="roam-jumps"]').value = '1000000';
      document.querySelector('[data-t="roam-form"]').requestSubmit();
      const ok = () => document.querySelectorAll('[data-t="roam-row"]').length === ${wantAll.length};
      if (!ok()) await new Promise(res => { new MutationObserver((_m, o) => { if (ok()) { o.disconnect(); res(undefined); } }).observe(document.body, { childList: true, subtree: true }); });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - t0;
    })()`);
    const gotAll = await roamNames();
    if (!sameList(gotAll, wantAll)) return done(false, `IN-G-roam-all: ${gotAll.length} rows, expected ${wantAll.length}`);
    await js(`document.querySelector('[data-t="roam-sort"][data-key="away"]').click()`);
    const sortedBy = await js<string>(`(() => { const c = document.querySelector('[aria-sort]'); return c.querySelector('[data-t="roam-sort"]').getAttribute('data-key') + ':' + c.getAttribute('aria-sort') + ':' + document.querySelectorAll('[aria-sort]').length; })()`);
    if (sortedBy !== 'away:ascending:1') return done(false, `IN-G-roam-all: after a press on Away the sort reads ${sortedBy}`);
    // A refresh with the same data (what a data tick does when the answer is unchanged; here a round trip through another tab, which calls refresh() on return): the list is kept, so this is cheap.
    await js(`document.querySelector('[data-t="view-feed"]').click()`);
    const sameMs = await js<number>(`(async () => {
      const t0 = performance.now();
      document.querySelector('[data-t="view-roam"]').click();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - t0;
    })()`);
    if (await js<number>(`document.querySelectorAll('[data-t="roam-row"]').length`) !== wantAll.length) return done(false, 'IN-G-roam-all: the list is not whole after a tab round trip');
    console.log(`INFO IN-G-roam-all ${wantAll.length} rows on screen ${findMs.toFixed(0)} ms after Find targets (rows built, laid out for the viewport and painted twice); a refresh with the same data (tab round trip) ${sameMs.toFixed(0)} ms`);
    // Probe (logs only): the synchronous cost of a Roam <-> Feed switch (click plus a forced layout of the newly active element), and Chrome's own counters around 10 round trips.
    try {
      const wc = host.pageContentsOf(ID);
      let cdp: Record<string, number> | null = null;
      const metrics = async (): Promise<Record<string, number>> => Object.fromEntries(((await wc.debugger.sendCommand('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map(m => [m.name, m.value]));
      let attached = false;
      let before: Record<string, number> | null = null;
      try { wc.debugger.attach('1.3'); attached = true; await wc.debugger.sendCommand('Performance.enable'); before = await metrics(); } catch (e) { console.log(`INFO IN-G-roam-all debugger not attached: ${(e as Error).message}`); }
      const back: number[] = [], away: number[] = [];
      for (let i = 0; i < 10; i++) {
        const r = await js<{ a: number; b: number }>(`(() => {
          let t = performance.now();
          document.querySelector('[data-t="view-feed"]').click();
          document.querySelector('[data-t="feed"]').getBoundingClientRect();
          const a = performance.now() - t;
          t = performance.now();
          document.querySelector('[data-t="view-roam"]').click();
          document.querySelector('[data-t="roam"] ul').getBoundingClientRect();
          return { a, b: performance.now() - t };
        })()`);
        away.push(r.a); back.push(r.b);
      }
      if (attached && before) {
        try { const after = await metrics(); cdp = {}; for (const k of ['RecalcStyleCount', 'RecalcStyleDuration', 'LayoutCount', 'LayoutDuration', 'ScriptDuration']) cdp[k] = (after[k] ?? 0) - (before[k] ?? 0); } catch (e) { console.log(`INFO IN-G-roam-all CDP read failed: ${(e as Error).message}`); }
        try { await wc.debugger.sendCommand('Performance.disable'); } catch { /* ignore */ }
        try { wc.debugger.detach(); } catch { /* ignore */ }
      }
      const med = (x: number[]): number => { const s = [...x].sort((p, q) => p - q); return (s[4] + s[5]) / 2; };
      const rng = (x: number[]): string => `min ${Math.min(...x).toFixed(1)}, max ${Math.max(...x).toFixed(1)}`;
      const cd = cdp ? `RecalcStyleCount ${cdp.RecalcStyleCount}, RecalcStyleDuration ${(cdp.RecalcStyleDuration * 1000).toFixed(1)} ms, LayoutCount ${cdp.LayoutCount}, LayoutDuration ${(cdp.LayoutDuration * 1000).toFixed(1)} ms, ScriptDuration ${(cdp.ScriptDuration * 1000).toFixed(1)} ms` : 'none (debugger not attached)';
      console.log(`INFO IN-G-roam-all sync tab switch (10 round trips): back median ${med(back).toFixed(1)} ms (${rng(back)}), away median ${med(away).toFixed(1)} ms (${rng(away)}); CDP deltas: ${cd}`);
    } catch (e) { console.log(`INFO IN-G-roam-all probe failed: ${(e as Error).message}`); }
    step('IN-G-roam-all', `jumps 1000000 from Jita lists all ${wantAll.length} reachable systems that are not camped; a press on Away moves aria-sort`);

    // The bands are remembered: uncheck High-sec, reload the page, the box is still unchecked; check it again. The sort is remembered too (Away ascending, pressed above).
    await js(`document.querySelector('[data-t="roam-sec"] input').click()`);
    await waitFor('the bands to reach storage', 5_000, async () => JSON.stringify(await js<unknown>(`eveCyno.storage.get({ key: 'roam-bands' })`)) === '["low","null"]');
    void js(`location.reload()`).catch(() => undefined);
    await waitFor('the page after the reload', 20_000, async () => { try { return await js<boolean>(`window.__ahead === undefined && document.querySelector('[data-t="view-roam"]') !== null`); } catch { return false; } });
    pageAhead = 0;
    await tab('roam');
    const boxes = await js<boolean[]>(`[...document.querySelectorAll('[data-t="roam-sec"] input')].map(b => b.checked)`);
    if (boxes.join() !== 'false,true,true') return done(false, `IN-G-roam-bands: after the reload the boxes read ${boxes.join()}`);
    const jumpsKept = await js<string>(`document.querySelector('[data-t="roam-jumps"]').value`);
    if (jumpsKept !== '1000000') return done(false, `IN-G-roam-bands: Jumps reads ${jumpsKept} after the reload`);
    await js(`document.querySelector('[data-t="roam-start"]').value = 'Jita'; document.querySelector('[data-t="roam-form"]').requestSubmit()`);
    await waitFor('the list after the reload', 20_000, async () => (await stateOf('roam')) === 'ready');
    const awaySort = await js<string | null>(`document.querySelector('[data-t="roam-sort"][data-key="away"]')?.parentElement.getAttribute('aria-sort') ?? null`);
    if (awaySort !== 'ascending') return done(false, `IN-G-roam-bands: after the reload aria-sort on Away reads ${awaySort}`);
    await js(`document.querySelector('[data-t="roam-sec"] input').click()`);
    await waitFor('the bands to reach storage again', 5_000, async () => JSON.stringify(await js<unknown>(`eveCyno.storage.get({ key: 'roam-bands' })`)) === '["high","low","null"]');
    step('IN-G-roam-bands', 'High-sec unchecked, the page reloaded: the box (and Jumps) are as left; checked again, all three are stored');

    const sent = fake.requests.slice(mark);
    const odd = sent.filter(r => r.method !== 'GET' || !/^\/v1\/datasets\/intel-(gates-now|systems-hour|gates-profile)\.json$/.test(r.path));
    if (sent.length === 0 || odd.length > 0) return done(false, `IN-G-net: ${sent.length} requests, not a dataset GET: ${JSON.stringify(odd.map(r => `${r.method} ${r.path}`))}`);
    const wire = JSON.stringify(sent);
    const leaked = DATASET_ID_NAMES.find(n => wire.includes(n));
    if (leaked !== undefined) return done(false, `IN-G-net: ${leaked} reached the data service`);
    step('IN-G-net', `${sent.length} requests, all GET /v1/datasets/<name>.json; no system name and no character id`);

    await tab('feed');
    // The views stay attached: the Roam body is still in the page, switched off by data-off, and the active Feed has none.
    if (!(await exists('feed')) || !(await js<boolean>(`document.querySelector('[data-t="roam"]')?.hasAttribute('data-off') === true`)) || await js<number>(`document.querySelectorAll('.in-view-body:not([data-off])').length`) !== 0) return done(false, 'IN-G-tabs: the Feed tab did not come back');
    // Feed is not a view body: on it every .in-view-body is off. On each view tab exactly one is on, and it is that view's; the feed parts sit before the camps body.
    for (const v of ['camps', 'roam']) {
      await tab(v);
      const on = await js<string[]>(`[...document.querySelectorAll('.in-view-body:not([data-off])')].map(b => b.getAttribute('data-t'))`);
      if (on.length !== 1 || on[0] !== v) return done(false, `IN-G-tabs: on the ${v} tab the open bodies are ${JSON.stringify(on)}`);
      await tab('feed');
    }
    if (!(await js<boolean>(`(() => { const c = document.querySelector('[data-t="camps"]'); const f = document.querySelector('[data-t="feed"]'); return c !== null && f !== null && (f.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0; })()`))) return done(false, 'IN-G-tabs: the feed does not sit before the camps body');
    const clears = await count('clear');
    await paste('G95F-H clr');
    await waitFor('the clear row', 5_000, async () => (await count('clear')) === clears + 1);
    step('IN-G-tabs', 'Feed and Gate camps switch, and the Feed still takes a line');

    // Desktop motion: a pasted report row plays in-in for 120 ms and carries the edge mark in-mark for 1200 ms; under the system's reduce the mark stays and the band ring is 0 s.
    // The host sends the level (ThemeInfo.motion, plugin API 1.28.0) and it wins over prefers-reduced-motion: Full and Reduced are driven through it and read back as data-motion on the page root.
    const motionProbe = (): Promise<{ row: { name: string; dur: number } | null; mark: { name: string; dur: number } | null; ring: number | null; level: string | null }> => js(`(() => {
      const row = document.querySelector('[data-t="feed-row"][data-new]');
      const val = document.querySelector('[data-t="band-map"] .in-val');
      const pick = (e, ps) => { if (!e) return null; const s = getComputedStyle(e, ps); return { name: s.animationName, dur: parseFloat(s.animationDuration) }; };
      document.querySelector('[data-t="band-map"]').setAttribute('data-rev', 'a');
      const ring = pick(val, '::after');
      document.querySelector('[data-t="band-map"]').removeAttribute('data-rev');
      return { row: pick(row, null), mark: pick(row, '::before'), ring: ring === null ? null : ring.dur, level: document.getElementById('in-root').getAttribute('data-motion') };
    })()`);
    await paste('G95F-H  Pilot2 +2  1 sabre');
    await waitFor('the new report row', 5_000, async () => (await js<number>(`document.querySelectorAll('[data-t="feed-row"][data-new]').length`)) >= 1);
    const full = await motionProbe();
    if (full.row?.name !== 'in-in' || Math.abs(full.row.dur - 0.12) > 0.001 || full.mark?.name !== 'in-mark' || Math.abs(full.mark.dur - 1.2) > 0.001 || full.ring === null || Math.abs(full.ring - 0.48) > 0.001) return done(false, `IN-mo-row: Full ${JSON.stringify(full)}`);
    setPluginLevel(host, () => THEME, 'reduced');
    await waitFor('the page takes the Reduced level', 5_000, async () => (await js<string | null>(`document.getElementById('in-root').getAttribute('data-motion')`)) === 'reduced');
    await paste('G95F-H  Pilot3 +1  1 sabre');
    await waitFor('the new report row under reduce', 5_000, async () => (await js<number>(`document.querySelectorAll('[data-t="feed-row"][data-new]').length`)) >= 1);
    const reduced = await motionProbe();
    setPluginLevel(host, () => THEME, 'full');
    await waitFor('the page is back at Full', 5_000, async () => (await js<string | null>(`document.getElementById('in-root').getAttribute('data-motion')`)) === 'full');
    if (reduced.level !== 'reduced' || reduced.mark?.name !== 'in-mark' || Math.abs(reduced.mark.dur - 1.2) > 0.001 || reduced.ring !== 0) return done(false, `IN-mo-row: Reduced ${JSON.stringify(reduced)}`);
    // the mark ends after 1300 ms and no refresh brings it back
    await waitFor('the marks end', 4_000, async () => (await js<number>(`document.querySelectorAll('[data-t="feed-row"][data-new]').length`)) === 0);
    step('IN-mo-row', 'a pasted report plays in-in 120 ms and in-mark 1200 ms in Full; under reduce the mark stays and the band ring is 0 s; the mark ends');

    // The same page with a way out and not built in: the host gives it no chat. It never gets as far as reading, the namespace is not there.
    const net = copyPlugin(src, NET);
    const mf = JSON.parse(fs.readFileSync(path.join(net, 'plugin.json'), 'utf8'));
    mf.permissions.network = ['https://example.com'];
    delete mf.permissions.data;   // packs are for built-in plugins: its page stops at the start, which is all this check needs
    fs.writeFileSync(path.join(net, 'plugin.json'), JSON.stringify(mf));
    if ((await host.open(net, bounds)) === null) return done(false, 'IN-E-way-out: the fixture did not load');
    await waitFor('the fixture page', 15_000, () => host.isReady(NET));
    const netCaps = await host.evalIn(NET, `eveCyno.host.capabilities()`) as { features: Record<string, boolean> };
    if (netCaps.features.chat === true || await host.evalIn(NET, `typeof eveCyno.chat`) !== 'undefined') return done(false, 'IN-E-way-out: a plugin with a way out got chat');
    step('IN-E-way-out', 'a plugin with a way out, not built in, gets no chat');
    // A first run: nothing stored for the camps switch, Intel started again and the Gate camps tab not opened. The Map holds the camps layer with its markers.
    // The new page has the system clock, so the golden gates file goes out with its times moved to now, and the dataset cache is past its floor.
    await js(`eveCyno.storage.delete({ key: 'map-camps' })`);
    host.unload(ID);
    await waitFor('the page to stop', 10_000, () => !host.isReady(ID));
    pageAhead = 0;
    const sinceGolden = Date.now() - Date.parse('2026-11-14T12:01:00Z');
    const toNow = (v: unknown): unknown => typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? new Date(Date.parse(v) + sinceGolden).toISOString().replace(/\.\d+Z$/, 'Z')
      : Array.isArray(v) ? v.map(toNow) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toNow(x)])) : v;
    const fresh = datasetReply(JSON.stringify(toNow(JSON.parse(goldens['intel-gates-now'].chunks!.join('')))), { maxAge: 60 });
    fake.clear('GET', datasetPath('intel-gates-now'));
    fake.script('GET', datasetPath('intel-gates-now'), { ...fresh, headers: { ...fresh.headers, 'x-content-type-options': 'nosniff' } });
    clock.skew = 24 * 3_600_000;
    const restarted = sentToMap.length;
    await host.registry.activate(ID);
    await waitFor('the page again', 15_000, () => host.isReady(ID));
    await waitFor('the camps layer of a first run', 20_000, async () => { const row = (await layerRow('camps')) ?? ''; return /2 markers/.test(row) && !row.includes('off in Intel'); });
    if (!sentToMap.slice(restarted).some(t => t.includes('"layerId":"camps"') && t.includes('"label":"fight"') && t.includes('"label":"gank"'))) return done(false, 'IN-G-first: no camps marker went to the Map after the restart');
    if (await exists('camps-map') || await exists('camps-row') || !(await exists('feed'))) return done(false, 'IN-G-first: the Gate camps view was opened or built without a press on its tab');
    step('IN-G-first', 'with no stored choice, a restarted Intel puts its 2 camp markers on the real Map and the Gate camps tab is never opened');
    await onlyKind(null);   // the next run starts from no filter
    done(true);
  } catch (e) {
    done(false, (e as Error).message);
  }
}

// --test=intel-market: Intel as an extended plugin, installed, updated and uninstalled through the Marketplace pages of the real main
// window, as --test=miningledger-market does for the ledger. The plugin roots hold no copy of dev.evecyno.intel (the mode passes its own `dirs`: the real Map plugin's
// built folder in a root of its own, an empty folder and the installed folder), so the id is not a bundled one (the bundle was removed). The Map is
// the real one, copied from plugins/map/dist. The fake release server (test/fake-release/server.mjs, heads signed with the TEST index key) serves a head whose catalog
// lists the REAL archive: plugins/intel/scripts/build.mjs (test.sh runs it first) and archive.mjs build it, and the listing below is made from the built plugin.json and the
// archive's SHA-256 and size (url pointed at the fake server, `firstParty`; no entry.mjs here, the plugins repo owns the entry tool). The profile is 0.1.0-shaped: the grant
// record the 0.1.0 copy (then bundled) wrote (five grants, the user's pick of one character, two channel picks) and the storage it wrote (`regions`, `__settings`).
// Test-build note (main.ts ~396-398, ~409): a test build counts `dev.evecyno.*` as built-in for installedPluginRules and aiBuiltIn (and plugins.ts isFixture gives the page the
// `test` namespace). PluginHost.isBuiltIn still needs a bundled root (plugins.ts ~735: a root other than the installed one holds the id), and none holds Intel here, so the
// installed copy meets the REAL chat and data rule: its chat and data namespaces come from the first-party exemption, not from the fixture rule. IN-mk-ns-real
// asserts the verdict the host took (registry.firstPartyExempt) and the namespaces the page got.
// Checks run in order; `PASS name` / `FAIL name` lines, the run fails on any FAIL. No line names a path, a pilot or a channel.
//   IN-mk-card        the Marketplace card: Intel, EVE-Cyno, no Built in badge, an Install button (shot: card)
//   IN-mk-page        the listing's page: the same, Install (shot: page)
//   IN-mk-prompt      the install prompt: Characters (pick), the three ESI scopes, Chat logs, Clipboard, Notifications, Network, the Map service, the background line, no reset
//                     row (shots: prompt, compact)
//   IN-mk-allow       Allow: installed at the built version, the plugin reaches ready, the grant is rewritten, storage.json is as the 0.1.0 profile left it
//   IN-mk-caps        the features match the answers (as IN-E-caps): data, chat, clipboard, the Map service, the data API; no ai, no account
//   IN-mk-ns-real     the installed copy is first-party by the real rule, not by the test-build fixture rule
//   IN-mk-kept        the stored pickers (`regions`, `__settings`) are kept and the page reads them
//   IN-mk-pick        Pick channels asks again: the old picks are gone, the real channel picker opens for the plugin and Cancel keeps none
//   IN-mk-marker      a pasted line puts a marker on the real Map (the Map's canvas counts one ring)
//   IN-mk-reauth      a character without read_online has a re-authorisation item in the vault queue
//   IN-mk-popout      the prompt in the plugin's pop-out window (shot: prompt-popout)
//   IN-mk-textsize    the page at text size 125 % and 150 %: no horizontal overflow, the page's own width follows the zoom (shots: page-125, page-150)
//   IN-mk-update      a served 0.2.1, the same permissions: Update on the page, no prompt, the plugin restarts at the new version, storage kept
//   IN-mk-uninstall   Uninstall from the page: the data folder, the installed folder, the install record and the grant record are gone
//   IN-mk-reset       a second 0.1.0 profile with `network` and `services` revoked: the prompt carries the reset row (shot: prompt-reset); Deny wipes nothing, installs nothing
type MkObj = Record<string, unknown>;
const MKJ = JSON.stringify;
const MK_DAY = 86_400_000;
const mkStamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
const MK_PERMS_010 = {
  esi: ['esi-location.read_location.v1', 'esi-location.read_online.v1', 'esi-ui.write_waypoint.v1'],
};
const MK_PILOT_A = 90000001, MK_PILOT_B = 90000002;
// What the bundled 0.1.0 copy's first Allow stored (selftest-intel-ext.ts GRANTED_010), with the user's channel picks.
const MK_GRANTED_010 = {
  characters: 'selected', selected: [MK_PILOT_A], esi: [...MK_PERMS_010.esi], logs: ['chatlogs'], clipboard: ['read'], network: ['https://data.eve-cyno.dev'], gameEvents: [],
  flags: { overlays: false, hotkeys: false, windowThumbnails: false, windows: false, notifications: true, ai: false, account: false, files: false, fit: false, localNetwork: false },
  storageMB: 0, databaseMB: 0, services: { 'evecyno.map': { range: '^1', provider: 'dev.evecyno.map' } },
};
const MK_REC_010 = { pluginId: ID, version: '0.1.0', granted: MK_GRANTED_010, decidedAt: '2026-11-12T09:00:00.000Z', provides: false, background: true, chatChannels: ['Ftn.Intel', 'Cloud Ring Intel'] } as unknown as GrantRecord;
const MK_STORE_010: MkObj = { regions: { format: 1, channels: { 'Ftn.Intel': { 10000058: 1752, 10000051: 61 } } }, __settings: { expiryMinutes: 20, alarmTone: 'pulse' } };

/** The plugin's own scripts, run on Electron's Node (ELECTRON_RUN_AS_NODE). Their output is not shown: a tsc error names a path. */
function mkNode(script: string, args: string[]): void {
  const r = cp.spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  if (r.status !== 0) throw new Error(`${path.basename(script)} exited ${String(r.status)}`);
}

export async function runIntelMarketTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const ck = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 420_000);
  let fake: Fake | null = null;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP intel-market: the fake release server is not here (a packaged run)'); clearTimeout(timer); done(true); return; }
    const logsRoot = process.env.EVE_LOGS_DIR;   // test.sh sets it, before cynod starts
    if (!logsRoot || !path.isAbsolute(logsRoot)) throw new Error('EVE_LOGS_DIR is not an absolute path');
    const PLUGIN = path.resolve(__dirname, '..', '..', 'plugins', 'intel');
    const dist = path.join(PLUGIN, 'dist', ID);
    const mapDist = path.resolve(__dirname, '..', '..', 'plugins', 'map', 'dist', MAP);
    if (!fs.existsSync(path.join(dist, 'plugin.json'))) throw new Error('plugin not built (node plugins/intel/scripts/build.mjs)');
    if (!fs.existsSync(path.join(mapDist, 'plugin.json'))) throw new Error('map plugin not built (node plugins/map/scripts/build.mjs)');

    // ---- the real archives (archive.mjs) and the blocks the listing needs ----------------------------------------------------------------------------------
    const work = mkTemp('evecyno-intmarket-');
    const archives = path.join(work, 'archives');
    fs.mkdirSync(archives, { recursive: true });
    const base = JSON.parse(fs.readFileSync(path.join(dist, 'plugin.json'), 'utf8')) as MkObj;
    const V0 = String(base.version);
    const bump = (v: string): string => { const [a, b, c] = v.split('.').map(Number); return `${a}.${b}.${c + 1}`; };
    const V1 = bump(V0);
    type Built = { version: string; file: string; buf: Buffer; sha: string; size: number };
    const build = (dir: string, version: string): Built => {
      mkNode(path.join(PLUGIN, 'scripts', 'archive.mjs'), ['--src', dir, '--out', archives]);
      const file = `${ID}-${version}.zip`;
      const buf = fs.readFileSync(path.join(archives, file));
      return { version, file, buf, sha: createHash('sha256').update(buf).digest('hex'), size: buf.length };
    };
    const b0 = build(dist, V0);
    const dir1 = path.join(work, 'v1', ID);
    fs.cpSync(dist, dir1, { recursive: true });
    fs.writeFileSync(path.join(dir1, 'plugin.json'), MKJ({ ...base, version: V1 }, null, 2));
    const b1 = build(dir1, V1);
    const mapRoot = mkTemp('evecyno-intmarket-map-');
    fs.cpSync(mapDist, path.join(mapRoot, MAP), { recursive: true });

    fake = await startFake();
    const f = fake;
    const listingOf = (bs: Built[]): MkObj => ({
      id: ID, type: 'plugin', name: base.name, author: base.author, firstParty: true, summary: base.description, description: '', categories: ['gameplay'], source: null,
      versions: bs.map(b => ({ version: b.version, released: '2026-11-20', changes: b.version === V0 ? 'The first Marketplace build.' : 'A patch build with the same permissions.',
        archive: { url: `${f.base}/v1/archives/${b.file}`, sha256: b.sha, size: b.size }, engines: (base.engines as MkObj)['eve-cyno-api'], permissions: base.permissions })),
    });
    let gen = Date.now() - 3_600_000;
    const publish = async (bs: Built[]): Promise<void> => {
      gen += 1000;
      const generated = mkStamp(gen);
      await f.control({ index: {
        head: { schema: 1, generated, expires: mkStamp(Date.now() + 60 * MK_DAY) }, catalog: { schema: 1, generated, plugins: [listingOf(bs)], revoked: [] },
        archives: Object.fromEntries(bs.map(b => [b.file, { data: b.buf.toString('base64') }])),
      } });
      await f.clear();
    };
    await publish([b0]);

    // ---- the 0.1.0-shaped profile: a grant record and the plugin's storage; no copy of the plugin anywhere ----------------------------------------------------
    const userData = app.getPath('userData');
    const dataDir = path.join(userData, 'plugins', ID), storageFile = path.join(dataDir, 'storage.json');
    const installedDir = path.join(userData, 'plugins', 'installed');
    const grantsFile = path.join(userData, 'grants.json');
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(path.join(installedDir, ID), { recursive: true, force: true });
    fs.rmSync(path.join(userData, 'plugins', 'staging'), { recursive: true, force: true });
    fs.rmSync(installRecordsFile(userData), { force: true });
    fs.mkdirSync(installedDir, { recursive: true });
    const seedStorage = (): void => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(storageFile, MKJ(MK_STORE_010)); };
    {
      let g: { version: number; plugins: MkObj } = { version: 1, plugins: {} };
      try { g = JSON.parse(fs.readFileSync(grantsFile, 'utf8')) as typeof g; } catch { /* no grants yet */ }
      g.plugins[ID] = MK_REC_010;
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(grantsFile, MKJ(g));
    }
    seedStorage();
    clearWindowSpots();
    clearUninstallRecords();
    fs.rmSync(path.join(updaterStateDir(userData, TEST_BUILD), 'updates.json'), { force: true }); // "Check for updates" on (the default): the product's client asks the fake index
    process.env.EVECYNO_TEST_INDEX_URL = `${f.base}/v1/index.json`;
    process.env.EVECYNO_TEST_DATAAPI_BASE = f.base; // the plugin's data calls (once installed) reach the fake server on 127.0.0.1, never the real data host

    // Two pilots in the scripted vault: one holds the standard scopes, the other lacks read_online (the re-authorisation item).
    const std = esiScopes.standard as string[];
    const ONLINE = 'esi-location.read_online.v1';
    const stamp = { addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' };
    const vault = new FakeCynod();
    vault.vaultFull = [{ id: MK_PILOT_A, name: 'Pilot One', scopes: std, ...stamp }, { id: MK_PILOT_B, name: 'Ąśka Test', scopes: std.filter(s => s !== ONLINE), ...stamp }];
    fs.rmSync(path.join(logsRoot, 'Chatlogs'), { recursive: true, force: true });
    fs.mkdirSync(path.join(logsRoot, 'Chatlogs'), { recursive: true });
    chatFile(path.join(logsRoot, 'Chatlogs'), CHANNEL, MK_PILOT_A);

    const emptyRoot = mkTemp('evecyno-intmarket-roots-'); // no root holds a copy of the id
    const h = await start({ hidden: false, dirs: [mapRoot, emptyRoot, installedDir], installedDir, vaultCall: (m, p) => vault.call(m, p), openExternal: async () => undefined });
    const q = <T>(js: string) => page<T>(h, js);
    const gq = <T>(js: string): Promise<T> => { const w = h.mainWindow.hostView()?.webContents; return w ? w.executeJavaScript(js, true) as Promise<T> : Promise.reject(new Error('no host page')); };
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${MKJ(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${MKJ(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${MKJ(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${MKJ(sel)})].map(e => e.textContent.trim())`);
    const click0 = (sel: string, nth = 0) => q<boolean>(`(() => { const e = document.querySelectorAll(${MKJ(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const clickG = (sel: string, nth = 0) => gq<boolean>(`(() => { const e = document.querySelectorAll(${MKJ(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const hostCall = <T>(m: string, p: unknown = {}) => q<{ ok: boolean; v: T; code?: string }>(`window.evecyno.call(${MKJ(m)}, ${MKJ(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    const cardJs = `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === 'Intel')`;
    const cardQ = <T>(expr: string) => q<T>(`(() => { const c = ${cardJs}; return c ? (${expr}) : null; })()`);
    const PG = '.pg > div:last-child';
    const BOX = `${PG} > .slab:first-child`;
    const win = h.main()!;
    const dlgClick = (label: string) => gq<boolean>(`(() => { const b = [...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${MKJ(label)}); if (!b) return false; b.click(); return true; })()`);
    const promptShown = async (): Promise<boolean> => { const ok = await until(15_000, () => h.prompts.current()?.pluginId === ID) && await until(5_000, () => exists('.scrim .dlg')); await sleep(650); return ok; }; // a new dialog ignores its buttons for 500 ms
    const quiet = () => until(10_000, async () => h.prompts.current() === null && !(await exists('.scrim')));
    const sizeTo = async (w: number, hh: number): Promise<boolean> => { win.setBounds({ x: 100, y: 100, width: w, height: hh }); await sleep(400); return until(5_000, async () => (await q<number>('innerWidth')) === w); };
    const openMarket = async (): Promise<boolean> => { await click0('.top .ib[title="Marketplace"]'); return until(8_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0); };
    const openPage = async (): Promise<boolean> => { await click0('.main .tscroll .pc', 0); return until(8_000, async () => (await route()) === `market:${ID}` && (await exists('.pg h1'))); };
    const backToList = async (): Promise<boolean> => { await click0('.pg .crumb span'); return until(5_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0); };
    const viewOf = async () => (await hostCall<{ cards: { id: string; installed: string | null; update: string | null; builtIn: boolean; firstParty: boolean }[] }>('market.view')).v.cards.find(c => c.id === ID);
    const shots = path.resolve(__dirname, '..', '..', 'tmp', 'intel-market-shots');
    fs.rmSync(shots, { recursive: true, force: true });
    fs.mkdirSync(shots, { recursive: true });
    const shot = async (name: string, wc = h.mainWindow.hostView()?.webContents): Promise<void> => {
      await sleep(350);
      const img = await wc?.capturePage();
      if (!img || img.isEmpty()) return;
      const s = img.getSize();
      fs.writeFileSync(path.join(shots, `${name}-${s.width}x${s.height}.png`), img.toPNG());
    };
    const rowsOf = () => q<{ b: string; reset: boolean }[]>(`[...document.querySelectorAll('.scrim .dlg .req')].map(r => ({ b: r.querySelector('b').textContent, reset: r.hasAttribute('data-reset') }))`);
    const storageNow = (): MkObj | null => { try { return JSON.parse(fs.readFileSync(storageFile, 'utf8')) as MkObj; } catch { return null; } };
    const kept = (): boolean => { const s = storageNow(); return s !== null && MKJ(s.regions) === MKJ(MK_STORE_010.regions) && MKJ(s.__settings) === MKJ(MK_STORE_010.__settings); };
    const js = <T>(code: string): Promise<T> => h.host.evalIn(ID, code) as Promise<T>;
    const mapJs = <T>(code: string): Promise<T> => h.host.evalIn(MAP, code) as Promise<T>;

    ck('IN-mk-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await sizeTo(1280, 800);
    ck('IN-mk-not-builtin-root', h.host.registry.state(ID) === undefined && !fs.existsSync(path.join(installedDir, ID)) && !fs.existsSync(path.join(emptyRoot, ID)));
    ck('IN-mk-gate', await until(15_000, async () => { await hostCall('market.check'); return (await hostCall<{ gate: string }>('market.view')).v?.gate === 'open'; }), MKJ((await hostCall<{ gate: string }>('market.view')).v?.gate));
    // The Map is a bundled plugin of this run: its own first-start prompt comes first and is allowed here (a user sees it once, at the first start of the app).
    ck('IN-mk-map-allow', await until(20_000, () => h.prompts.current()?.pluginId === MAP) && await until(5_000, () => exists('.scrim .dlg')) && await sleep(650).then(() => dlgClick('Allow')) && await quiet());

    // ---- the card and the page -----------------------------------------------------------------------------------------------------------------------------
    {
      const opened1 = await openMarket();
      const v = await viewOf();
      const btn = await cardQ<string>(`c.querySelector('.ft .btn')?.textContent.trim() ?? ''`);
      const tag = await cardQ<string>(`c.querySelector('.ft .tag')?.textContent.trim() ?? ''`);
      const author = await cardQ<string>(`c.querySelector('.by')?.textContent.trim() ?? c.textContent`);
      ck('IN-mk-card', opened1 && !!v && !v.builtIn && v.firstParty && v.installed === null && btn === 'Install' && tag !== 'Built in' && /EVE-Cyno/.test(author), MKJ({ v, btn, tag, author: author.slice(0, 80) }));
      await shot('card');
      const onPage = await openPage();
      const pageBtn = await text1(`${BOX} .btn.lg.p`), pageTag = await text1(`${BOX} .tag`);
      ck('IN-mk-page', onPage && pageBtn === 'Install' && pageTag !== 'Built in' && (await text1('.pg h1')) === 'Intel', MKJ({ pageBtn, pageTag }));
      await shot('page');
    }

    // ---- the install prompt --------------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300); // no user activation is left from the clicks above
    ck('IN-mk-prompt-start', await clickG(`${BOX} .btn.lg.p`) && await promptShown());
    const view: PromptView | undefined = h.prompts.current()?.item;
    {
      const rows = await rowsOf();
      const sub = await text1('.dlg .pbox .sub');
      const src = await q<string>(`document.querySelector('.dlg .sum[data-src]')?.textContent ?? ''`);
      const kinds = (view?.lines ?? []).map(l => l.kind);
      const titles = (view?.lines ?? []).map(l => l.title);
      const monos = (view?.lines ?? []).filter(l => l.kind === 'esi').flatMap(l => l.mono ?? []).sort();
      ck('IN-mk-prompt', !!view && view.kind === 'install' && view.source === 'market' && view.sourceKind === 'official' && view.author === 'EVE-Cyno' && view.previousVersion === undefined
        && MKJ(kinds) === MKJ(['characters', 'esi', 'esi', 'network', 'services', 'logs', 'clipboard', 'notifications', 'background'])
        && MKJ(monos) === MKJ([...MK_PERMS_010.esi].sort()) && (view?.lines ?? []).find(l => l.kind === 'characters')?.title === 'See the characters you choose'
        && (view?.lines ?? []).find(l => l.kind === 'logs')?.mono?.[0] === 'chatlogs' && (view?.lines ?? []).find(l => l.kind === 'services')?.title === 'Use a service from Map'
        && !kinds.includes('reset') && rows.length === kinds.length && !rows.some(r => r.reset) && /EVE-Cyno/.test(sub) && sub.endsWith('signed') && /EVE-Cyno Marketplace/.test(src),
      MKJ({ kinds, titles, rows: rows.length, sub, src, kind: view?.kind, source: view?.source, sourceKind: view?.sourceKind }));
      await shot('prompt');
      await sizeTo(960, 640);
      await sleep(700);
      const cmp = await q<boolean>(`!!document.querySelector('.scrim .dlg.cmp')`);
      ck('IN-mk-prompt-compact', cmp && (await rowsOf()).length === kinds.length);
      await shot('prompt-compact');
      await sizeTo(1280, 800);
      await sleep(700);
    }
    // The Characters row asks for a pick before Allow: the footer offers Allow for selected characters only, and the picker lists the two scripted pilots.
    {
      const footer = await texts('.dlg-f .btn');
      ck('IN-mk-prompt-footer', footer.includes('Allow for selected characters only') && !footer.includes('Allow') && footer.includes('Deny'), MKJ(footer));
      // Nine rows are a gated list even at 1280x800: Allow unlocks at the end of it (the End key on the list, as a user reads on).
      await q<boolean>(`(() => { const l = document.querySelector('.scrim .dlg-l'); if (!l) return false; l.focus(); l.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); return true; })()`);
      ck('IN-mk-prompt-unlock', await until(5_000, async () => !(await q<boolean>(`[...document.querySelectorAll('.dlg-f .btn')].some(b => b.textContent.trim() === 'Allow for selected characters only' && b.classList.contains('dis'))`))));
      await sleep(300);
      ck('IN-mk-picker-click', await dlgClick('Allow for selected characters only'));
      const listed = await until(8_000, async () => (await count('.scrim .g2c .hr')) === 2);
      await shot('prompt-picker');
      await q<boolean>(`document.querySelector('.scrim .g2c .hr[data-id="${MK_PILOT_A}"]')?.click() ?? false`);
      const label = await until(3_000, async () => (await texts('.dlg-f .btn')).includes('Allow for 1 character'));
      ck('IN-mk-prompt-characters', listed && label, MKJ({ btns: await texts('.dlg-f .btn'), h2: await text1('.scrim .dlg h2'), rows: await count('.scrim .g2c .hr'), cur: h.prompts.current()?.item.kind }));
    }
    await sleep(700); // the picker's own 500 ms
    ck('IN-mk-allow-click', await dlgClick('Allow for 1 character') && await until(20_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed · v${V0}`), await text1(`${BOX} .inst-r`));
    ck('IN-mk-allow', await until(30_000, () => h.host.isReady(ID)) && (await viewOf())?.installed === V0 && h.host.grants.get(ID)?.version === V0 && MKJ(h.host.grants.get(ID)?.granted.selected) === MKJ([MK_PILOT_A]) && kept()
      && fs.existsSync(path.join(installedDir, ID, 'plugin.json')) && await quiet(), MKJ({ v: await viewOf(), grant: h.host.grants.get(ID)?.version, storage: storageNow() && Object.keys(storageNow()!), ready: h.host.isReady(ID) }));

    // ---- features match the answers, and the real chat and data rule ------------------------------------------------------------------------------------------
    {
      const caps = await js<{ features: Record<string, boolean>; services: Record<string, string> }>(`eveCyno.host.capabilities()`);
      ck('IN-mk-caps', caps.features.data === true && caps.features.chat === true && caps.features.dataapi === true && typeof caps.services['evecyno.map'] === 'string' && caps.features.ai !== true && caps.features.account !== true, MKJ(caps));
      const ns = await js<string[]>(`Object.keys(eveCyno).sort()`);
      ck('IN-mk-ns-real', h.host.registry.firstPartyExempt(ID) === true && !h.host.registry.fromBundledRoot(ID) && ns.includes('chat') && ns.includes('data'), MKJ({ exempt: h.host.registry.firstPartyExempt(ID), bundledRoot: h.host.registry.fromBundledRoot(ID), ns }));
      const store = await js<unknown>(`eveCyno.storage.get({ key: 'regions' })`);
      ck('IN-mk-kept', kept() && MKJ(store) === MKJ(MK_STORE_010.regions), MKJ(store));
      // Test-build dev reload is for fixture roots only: touching a file of the installed copy must not reload its page (it reloaded under the Pick press on Windows).
      const origin0 = await js<number>('performance.timeOrigin');
      fs.utimesSync(path.join(installedDir, ID, 'plugin.json'), new Date(), new Date(Date.now() + 5));
      await sleep(800);
      const origin1 = await js<number>('performance.timeOrigin');
      ck('IN-mk-no-dev-reload', origin0 === origin1, MKJ({ origin0, origin1 }));
    }

    // ---- Pick channels asks again ----------------------------------------------------------------------------------------------------------------------------
    {
      const picksBefore = h.host.grants.get(ID)?.chatChannels ?? [];
      // chat.pickChannels needs a user gesture: a real press on the page (input-event credits), as a user presses it. The view comes into the window for the press.
      h.host.setViewVisible(ID, true);
      h.host.placeView(ID, { win, bounds: { x: 0, y: 80, width: 1000, height: 700 } });
      // The press lands where the button is NOW: wait until the view has its final size (Windows applies the bounds after a delay, and the page reflows on the resize), let two frames
      // pass, then measure, and take the point only when elementFromPoint there is the button. A point that is not (a stale rect from before the reflow) is measured again.
      await until(5_000, async () => (await js<boolean>('innerWidth === 1000 && innerHeight === 700')) === true);
      const measure = `(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => { const b = document.querySelector('[data-t="band-channels-pick"]'); if (!b) return done(null); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2); const top = document.elementFromPoint(x, y); done({ x, y, hit: top === b || b.contains(top), iw: innerWidth, ih: innerHeight }); }))))()`;
      let probe = await js<{ x: number; y: number; hit: boolean; iw: number; ih: number } | null>(measure);
      for (let i = 0; i < 5 && probe !== null && !probe.hit; i++) { await sleep(200); probe = await js<typeof probe>(measure); }
      // The band is read when the view is laid out and the Pick button exists: read earlier, the band node may not be drawn yet (null on a slow start).
      const band = await js<string | null>(`document.querySelector('[data-t="band-channels"]')?.getAttribute('data-state') ?? null`);
      const at = probe === null ? null : { x: probe.x, y: probe.y };
      const clicked = at !== null;
      if (at) {
        h.host.focusView(ID);
        await sleep(100);
        h.host.inputIn(ID, { type: 'mouseMove', ...at });
        h.host.inputIn(ID, { type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
        h.host.inputIn(ID, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
      }
      const asked = await until(10_000, () => h.prompts.current()?.pluginId === ID && h.prompts.current()?.item.kind === 'channels');
      if (asked) { await shot('prompt-channels'); h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' }); }
      await quiet();
      h.host.placeView(ID, null);
      h.host.setViewVisible(ID, false);
      ck('IN-mk-pick', picksBefore.length === 0 && band === 'none' && clicked && asked && (h.host.grants.get(ID)?.chatChannels ?? []).length === 0, MKJ({ picksBefore, band, clicked, asked, probe }));
    }

    // ---- a pasted line puts a marker on the real Map ---------------------------------------------------------------------------------------------------------
    {
      // The Map starts on the first service call (activationEvents onService:evecyno.map): the Intel page's own band asks it, so it comes up by itself.
      ck('IN-mk-map-up', await until(30_000, () => h.host.isReady(MAP)) && await until(10_000, async () => (await js<string | null>(`document.querySelector('[data-t="band-map"]')?.getAttribute('data-state') ?? null`)) === 'ok'), MKJ({ ready: h.host.isReady(MAP) }));
      await until(30_000, async () => { try { return await mapJs<boolean>(`!document.querySelector('[data-t="tab-universe"]').disabled`); } catch { return false; } });
      await mapJs(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`); // the engine then writes data-frame (rings drawn) after each frame
      await mapJs(`document.querySelector('[data-t="tab-universe"]').click()`);
      await mapJs(`(() => { for (const b of document.querySelectorAll('[data-t="filter-kind"]')) if (b.getAttribute('aria-pressed') === 'true') b.click(); })()`);
      const rings = async (): Promise<number> => Number(((await mapJs<string | null>(`document.querySelector('[data-t="canvas"]').getAttribute('data-frame')`)) ?? '0 0 0').split(' ')[2]);
      // The Map is parked as the product parks a view it does not show; it draws once it has a size, so it comes into the window for the count.
      h.host.placeView(MAP, { win, bounds: { x: 0, y: 80, width: 1000, height: 700 } });
      h.host.setViewVisible(MAP, true);
      await until(10_000, async () => { try { return (await mapJs<number>('innerHeight')) > 0; } catch { return false; } });
      const before = await rings();
      await js(`(() => { const t = document.querySelector('[data-t="paste-text"]'); t.value = ${MKJ(`${HOME}  Pilot1 +11  3 hurricane 2 sabre gate`)}; document.querySelector('[data-t="paste"]').requestSubmit(); })()`);
      const rowOk = await until(10_000, async () => (await js<number>(`document.querySelectorAll('[data-t="feed-row"][data-kind="report"]').length`)) === 1);
      const ringOk = await until(15_000, async () => (await rings()) === before + 1);
      ck('IN-mk-marker', rowOk && ringOk, MKJ({ before, rings: await rings(), rowOk, frame: await mapJs<string | null>(`document.querySelector('[data-t="canvas"]').getAttribute('data-frame')`), pressed: await mapJs<string[]>(`[...document.querySelectorAll('[data-t="filter-kind"]')].map(b => b.getAttribute('data-kind') + b.getAttribute('aria-pressed'))`) }));
      await shot('map-marker', h.host.viewOf(MAP)?.webContents);
      h.host.placeView(MAP, null);
      h.host.setViewVisible(MAP, false);
    }

    // ---- the re-authorisation item for the pilot without read_online -----------------------------------------------------------------------------------
    {
      const q1 = h.vault.queue();
      const item = q1.find(i => i.characterId === MK_PILOT_B);
      ck('IN-mk-reauth', !!item && item.scopes.includes(ONLINE) && !q1.some(i => i.characterId === MK_PILOT_A && i.scopes.includes(ONLINE)) && h.status.rows().some(r => r.id === 'vault.reauth'), MKJ({ n: q1.length, scopes: item?.scopes }));
    }

    // ---- the prompt in the plugin's pop-out window -----------------------------------------------------------------------------------------------------------
    {
      void h.popouts.open(ID);
      const popUp = (): boolean => { const w = h.popouts.hostView(ID)?.webContents; return !!w && !w.isLoading() && w.getURL().startsWith('eve-host://app/popout.html'); };
      const up = await until(10_000, () => h.popouts.isOpen(ID)) && await until(10_000, popUp);
      const pw = h.popouts.hostView(ID)?.webContents;
      const pop = <T>(code: string): Promise<T> => pw ? pw.executeJavaScript(code) as Promise<T> : Promise.reject(new Error('no pop-out page'));
      await until(10_000, async () => { try { return (await pop<string | undefined>('document.body.dataset.booted')) === 'true'; } catch { return false; } });
      for (let i = 0; i < 10; i++) { // X11 may ignore a resize that comes while the window is being mapped
        h.popouts.window(ID)?.setBounds({ x: 60, y: 60, width: 641, height: 561 });
        h.popouts.window(ID)?.setBounds({ x: 60, y: 60, width: 640, height: 560 });
        if (await until(1_500, async () => (await pop<string>('innerWidth + "x" + innerHeight')) === '640x560')) break;
      }
      h.main()?.hide(); // the request is drawn where the user is: with the main window hidden, in the plugin's own window
      const pv: PromptView = { ...(view as PromptView), id: `${(view as PromptView).id}-pop`, kind: 'update', previousVersion: '0.1.0', keepVersion: '0.1.0' };
      const answer = h.prompts.enqueue(ID, pv, pv.id) as Promise<unknown>;
      answer.catch(() => undefined);
      const shown = await until(10_000, async () => h.prompts.current()?.id === pv.id) && await until(5_000, () => pop<boolean>(`!!document.querySelector('.scrim .dlg')`));
      await sleep(650);
      const rows = await pop<string[]>(`[...document.querySelectorAll('.scrim .dlg .req b')].map(b => b.textContent)`);
      ck('IN-mk-popout', up && shown && rows.length > 0, MKJ({ up, shown, rows: rows.length }));
      await shot('prompt-popout', pw);
      h.prompts.answer(pv.id, { decision: 'deny' });
      await answer.catch(() => undefined);
      await quiet();
      h.main()?.show();
      h.popouts.window(ID)?.close();
      await until(5_000, () => !h.popouts.isOpen(ID));
      await sizeTo(1280, 800);
    }

    // ---- the Intel page at text size 125 % and 150 % -----------------------------------------------------------------------------------------------------------
    {
      const out: MkObj = {};
      h.host.placeView(ID, { win, bounds: { x: 0, y: 80, width: 1000, height: 700 } });
      h.host.setViewVisible(ID, true);
      let ok = true;
      for (const size of [125, 150]) {
        textZoom.set(size);
        await sleep(900);
        const m = await js<{ dpr: number; over: number; w: number }>(`({ dpr: devicePixelRatio, over: document.documentElement.scrollWidth - document.documentElement.clientWidth, w: innerWidth })`);
        out[String(size)] = m;
        // The page's CSS width is the view width over the factor; nothing may spill sideways.
        ok = ok && m.over <= 1 && Math.abs(m.w - 1000 / (size / 100)) <= 2;
        await shot(`page-${size}`, h.host.viewOf(ID)?.webContents);
      }
      textZoom.set(100);
      h.host.placeView(ID, null);
      h.host.setViewVisible(ID, false);
      ck('IN-mk-textsize', ok, MKJ(out));
    }

    // ---- the update ---------------------------------------------------------------------------------------------------------------------------------------
    await publish([b1, b0]);
    await hostCall('market.check');
    ck('IN-mk-update-offer', await until(10_000, async () => (await viewOf())?.update === V1) && await until(8_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed ${V0} · Update to ${V1}`), `${await text1(`${BOX} .inst-r`)} ${MKJ(await viewOf())}`);
    let promptSeen = false;
    const watch = setInterval(() => { if (h.prompts.current() !== null) promptSeen = true; }, 25);
    ck('IN-mk-update-click', await texts(`${BOX} .inst-b .btn`).then(t => MKJ(t) === MKJ(['Update', 'Open', 'Uninstall'])) && await clickG(`${BOX} .inst-b .btn`, 0)
      && await until(30_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed · v${V1}`), await text1(`${BOX} .inst-r`));
    ck('IN-mk-update', await until(30_000, () => h.host.isReady(ID)) && (await viewOf())?.installed === V1 && h.host.registry.manifestOf(ID)?.version === V1 && !promptSeen && kept()
      && h.host.grants.get(ID)?.version === V1, MKJ({ v: await viewOf(), manifest: h.host.registry.manifestOf(ID)?.version, promptSeen, grant: h.host.grants.get(ID)?.version }));
    clearInterval(watch);

    // ---- the uninstall -------------------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300);
    ck('IN-mk-uninstall-asks', await clickG(`${BOX} .inst-b .btn`, 1) && await until(8_000, async () => (await route()) === 'settings:plugins' && (await text1('.scrim .dlg h2')) === 'Uninstall Intel?'), `${await route()} ${await text1('.scrim .dlg h2')}`);
    await sleep(700);
    ck('IN-mk-uninstall', await dlgClick('Uninstall') && await until(30_000, async () => !fs.existsSync(dataDir) && !fs.existsSync(path.join(installedDir, ID)) && h.host.grants.get(ID) === undefined && h.host.registry.state(ID) === undefined),
      MKJ({ data: fs.existsSync(dataDir), installed: fs.existsSync(path.join(installedDir, ID)), grant: h.host.grants.get(ID) !== undefined, state: h.host.registry.state(ID) }));
    ck('IN-mk-uninstall-records', await until(10_000, () => { try { return !fs.readFileSync(installRecordsFile(userData), 'utf8').includes(ID); } catch { return true; } }) && await quiet());

    // ---- a second 0.1.0 profile: `network` and `services` revoked (Settings > Privacy): the plugin could see chat names and send nothing out, so the install announces the reset ----
    {
      const m010 = parseManifest({ ...base, version: '0.1.0', engines: { 'eve-cyno-api': '^1.6' } });
      h.host.grants.set(MK_REC_010);
      await revokeGrant(h.host.grants, m010, 'network');
      await revokeGrant(h.host.grants, m010, 'services');
      seedStorage();
      const before = fs.readFileSync(storageFile);
      const g0 = h.host.grants.get(ID);
      ck('IN-mk-reset-profile', g0?.version === '0.1.0' && g0.granted.network.length === 0 && Object.keys(g0.granted.services).length === 0 && MKJ([...(g0.revoked ?? [])].sort()) === MKJ(['network', 'services']), MKJ(g0?.revoked));
      await hostCall('market.check');
      ck('IN-mk-reset-page', await openMarket() && await openPage() && (await text1(`${BOX} .btn.lg.p`)) === 'Install');
      await sleep(5_300);
      ck('IN-mk-reset-start', await clickG(`${BOX} .btn.lg.p`) && await promptShown());
      const rv = h.prompts.current()?.item;
      const rows = await rowsOf();
      ck('IN-mk-reset', !!rv && rv.kind === 'install' && rv.lines[0]?.kind === 'reset' && rows.filter(r => r.reset).length === 1 && rows.length === rv.lines.length, MKJ({ kinds: rv?.lines.map(l => l.kind), rows: rows.length }));
      await shot('prompt-reset');
      ck('IN-mk-reset-deny', await dlgClick('Deny') && await quiet() && fs.readFileSync(storageFile).equals(before) && !fs.existsSync(path.join(installedDir, ID)) && h.host.registry.state(ID) === undefined,
        MKJ({ storageSame: fs.readFileSync(storageFile).equals(before), installed: fs.existsSync(path.join(installedDir, ID)) }));
      await backToList();
    }
  } catch (e) {
    console.log(`FAIL IN-mode ${String((e as Error)?.stack ?? e).slice(0, 600)}`);
    failed.push('IN-mode');
  } finally {
    fake?.stop();
    try { fs.rmSync(path.join(updaterStateDir(app.getPath('userData'), TEST_BUILD), 'updates.json'), { force: true }); } catch { /* the profile is a throwaway */ }
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.join(' | '));
}
