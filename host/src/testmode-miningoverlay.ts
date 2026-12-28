// --test=miningoverlay-plugin, --test=miningoverlay-demo: the Mining Overlay plugin in the real host against synthetic Gamelogs. The plugin is not shipped in the app (an extended plugin); it is the
// built folder plugins/miningoverlay/dist/dev.evecyno.miningoverlay (`node plugins/miningoverlay/scripts/build.mjs`). In a test build the id counts as a fixture (plugins.ts isFixture, `dev.evecyno.*`: the page
// also gets the `test` namespace) and as built-in for the plugin rules; nothing below uses either. A fake EVE (tools/fake-eve, started by test.sh with `--logs` and `--control`) appends the game lines the
// mode asks for (`log <pilot> <body>` in the control file, as testmode-miningledger.ts does); the real cynod tails them. Nothing leaves this machine. Checks run in order and the first failure ends the run:
// `TEST_FAIL <check>: <why>`. Output carries states and counts only: no pilot name, id or path.
//   MO-ready              one overlay of type `list`, click-through (read from the overlay manager: the OverlayInfo has no such field)
//   MO-empty              a log root that lists no character: the "No game log found" state with header count 0; then the plugin starts again over the real log root: "No character is mining"
//   MO-learning-mining    three pilots at a 4 s cycle: every row is Learning, then Mining; the header count is 3
//   MO-one-window         still one overlay window, with three rows
//   MO-stall              extra wait 0 stored through the settings field: silence makes a row Stalled, one yield makes it Mining again
//   MO-holdfull           the "cargo hold is full" line: Hold full
//   MO-undock             a hull pick, a big yield (the share rises), an Undocking line, one small yield: the hold share is back at ~0%
//   MO-hidden             "Show the overlay" off: a MutationObserver in the overlay page counts 0 mutations during 5 s of mining lines; on again: it draws
//   MO-overlay-unzoomed   text size 150: the main page is at zoom 1.5 and the overlay page stays at 1 (device pixel ratios, same display)
//   MO-move               Move overlay on the main page: click-through off and the edit frame shown; synthetic pointer events on the frame's bar move the window, and the drag end
//                         stores the display and the spot; Done: click-through on and the frame gone (the real pointer path, capture and screen coordinates, is a manual check on Windows)
//   MO-storage            the profile's plugins/dev.evecyno.miningoverlay/storage.json holds no pilot name and no character id
// `miningoverlay-market` (below) installs the real archive through the Marketplace pages of the real main window; its header says what it checks.
// `miningoverlay-demo` is for the perf step `budget-mining-overlay` only: the plugin in a hidden host window, ten fake clients writing mining lines, MAIN_PID, DEMO_BASELINE and DEMO_READY.
import * as cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { OverlayInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { textZoom } from './textzoom';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { LogFeeder, line } from './testmode-gamelog-gen';
import { startFake, type Fake } from './testmode-updater';
import type { StartProduct } from './testmode-tray';
import { booted, clearUninstallRecords, clearWindowSpots, loaded, page, reporter, until } from './testmode-ui';
import { installRecordsFile } from './market/wire';
import { TEST_BUILD } from './buildinfo';
import { updaterStateDir } from './updater/wire';
import type { PromptView } from '../shared/hostui';

const ID = 'dev.evecyno.miningoverlay';
const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const RETRIEVER = 17478; // a type id of the plugin's hull table (hulls.generated.ts)
const UNDOCK = '(None) Undocking from Testsys VI - Moon 12 - Test Factory to Testsys solar system.';
const CYCLE_MS = 4000;

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>, every = 50): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(every);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

const builtDir = (): string => path.resolve(__dirname, '..', '..', 'plugins', 'miningoverlay', 'dist', ID);

interface RowRead { state: string | null; pct: string; label: string }

export async function runMiningOverlayTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 420_000); // armed first: nothing below may hang the run
  const CONTROL = process.env.EVECYNO_MO_CONTROL ?? '';
  const PILOTS = (process.env.EVECYNO_MO_PILOTS ?? '').split(',').filter(Boolean);
  if (CONTROL === '') return done(false, 'EVECYNO_MO_CONTROL names no control file');
  if (PILOTS.length < 3) return done(false, 'EVECYNO_MO_PILOTS names fewer than three pilots');
  const src = builtDir();
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/miningoverlay/scripts/build.mjs)');

  // MO-empty needs a log root with no character in it, and the fake EVE has written its Gamelogs before this mode starts: until `emptyLog` is switched off, cynod's answer to
  // `gamelog.characters` is an empty list (what an empty log root gives). Every other call, and every event, is the real one.
  let emptyLog = true;
  const callOf = cynod.call.bind(cynod) as (method: string, params?: unknown) => Promise<unknown>;
  (cynod as unknown as { call: typeof callOf }).call = (method, params) => (emptyLog && method === 'gamelog.characters' ? Promise.resolve([]) : callOf(method, params));

  // A control line is written to a temp file and renamed into place (the fake EVE never reads half a line), once the last one was consumed.
  const sendControl = async (text: string): Promise<void> => {
    await waitFor('the control file free', 3000, () => !fs.existsSync(CONTROL));
    fs.writeFileSync(`${CONTROL}.tmp`, text);
    fs.renameSync(`${CONTROL}.tmp`, CONTROL);
  };
  const feeder = new LogFeeder(sendControl, (i) => PILOTS[i]);

  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno mining overlay plugin' });
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll() });
  host.grants.revoke(ID); // the profile outlives a run
  const storageFile = path.join(app.getPath('userData'), 'plugins', ID, 'storage.json');
  fs.rmSync(path.dirname(storageFile), { recursive: true, force: true });
  if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: 1000, height: 700 })) === null) return done(false, 'the plugin did not load');
  await waitFor('the main page', 15_000, () => host.isReady(ID));

  // ---- reads ---------------------------------------------------------------------------------------------------------------------------------------------
  const call = (expr: string): Promise<unknown> => host.evalIn(ID, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code); } })()`);
  const main = async <T>(expr: string): Promise<T | null> => {
    try { return await host.evalIn(ID, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as T | null; } catch { return null; }
  };
  const ovList = async (): Promise<OverlayInfo[]> => { const r = await call('eveCyno.overlays.list()'); return Array.isArray(r) ? r as OverlayInfo[] : []; };
  // The overlay's id is kept until a read of it fails (a new start of the plugin opens a new overlay): the host answers a plugin 100 calls a second.
  let ovid: number | null = null;
  const ov = async <T>(expr: string): Promise<T | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (ovid === null) ovid = (await ovList()).find(o => o.type === 'list')?.id ?? null;
      if (ovid === null) return null;
      try { return await host.evalInOverlay(ovid, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as T | null; } catch { ovid = null; }
    }
    return null;
  };
  const rows = async (): Promise<RowRead[]> => await ov<RowRead[]>(`[...document.querySelectorAll('[data-t="row"]')].map(r => ({ state: r.getAttribute('data-state'), pct: r.querySelector('[data-t="hold-text"] b')?.textContent ?? '', label: r.querySelector('[data-t="label"]')?.textContent ?? '' }))`) ?? [];
  const rowOf = async (i: number): Promise<RowRead | undefined> => (await rows()).find(r => r.label.includes(PILOTS[i]));
  const count = (): Promise<string | null> => ov<string>(`document.querySelector('[data-t="count"]')?.textContent ?? null`);
  const emptyHead = (): Promise<string | null> => ov<string>(`document.querySelector('[data-t="empty"] b')?.textContent ?? null`);
  const stateOf = async (i: number): Promise<string | null> => (await rowOf(i))?.state ?? null;
  const waitState = (i: number, want: string, ms: number): Promise<void> => waitFor(`row ${i} state ${want}`, ms, async () => (await stateOf(i)) === want, 100);
  const clickMain = (sel: string): Promise<boolean | null> => main<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.click(); return true; })()`);
  const setVisible = (on: boolean): Promise<boolean | null> => main<boolean>(`(() => { const e = document.querySelector('[data-t="toggle-visible"]'); if (!e) return false; e.checked = ${on}; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const reload = async (): Promise<void> => { // the main page's renderer goes away and the host starts the plugin again (the multiclient mode's reloadPlugin)
    await sleep(1500);
    await host.restart(ID);
    await host.crash(ID);
    ovid = null;
    await sleep(500);
    await waitFor('the main page', 20_000, () => host.isReady(ID));
  };

  const checks: [string, () => Promise<string | void>][] = [
    ['MO-ready', async () => {
      await waitFor('one overlay', 20_000, async () => (await ovList()).length === 1);
      const list = await ovList();
      if (list[0]?.type !== 'list') throw new Error(`overlay type ${String(list[0]?.type)}`);
      const items = (host.os.overlays as unknown as { items: Map<number, { clickThrough: boolean }> }).items;
      if (items.get(list[0].id)?.clickThrough !== true) throw new Error('the overlay is not click-through');
    }],
    ['MO-empty', async () => {
      await waitFor('the no-log state', 20_000, async () => (await emptyHead()) === 'No game log found', 100);
      if ((await count()) !== '0') throw new Error(`header count ${String(await count())} with no log`);
      emptyLog = false;
      await reload();
      await waitFor('the no-miner state', 25_000, async () => (await emptyHead()) === 'No character is mining', 100);
    }],
    ['MO-learning-mining', async () => {
      const seen = PILOTS.slice(0, 3).map(() => new Set<string>());
      for (let i = 0; i < 3; i++) feeder.mining(i, CYCLE_MS, { cycles: 40 });
      await waitFor('three rows mining', 60_000, async () => {
        const all = await rows();
        for (let i = 0; i < 3; i++) { const s = all.find(r => r.label.includes(PILOTS[i]))?.state; if (s) seen[i].add(s); }
        return seen.every(s => s.has('mining'));
      }, 100);
      const learned = seen.filter(s => s.has('learning')).length;
      if (learned !== 3) throw new Error(`${learned} of 3 rows showed Learning first`);
      if ((await count()) !== '3') throw new Error(`header count ${String(await count())}, want 3`);
    }],
    ['MO-one-window', async () => {
      const list = await ovList();
      if (list.length !== 1 || host.os.overlays.count(ID) !== 1) throw new Error(`${list.length} overlays`);
      if ((await rows()).length !== 3) throw new Error(`${(await rows()).length} rows, want 3`);
    }],
    ['MO-stall', async () => {
      await waitFor('the extra wait field', 10_000, async () => (await main<boolean>(`(() => { const i = document.querySelector('[data-t="extrawait"]'); if (!i) return false; i.value = '0'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`)) === true);
      await feeder.stopAll();
      await waitState(0, 'stalled', 40_000);
      feeder.put(0, line.mined(63));
      await waitState(0, 'mining', 20_000);
    }],
    ['MO-holdfull', async () => {
      feeder.put(0, line.cargoFull());
      await waitState(0, 'full', 20_000);
    }],
    ['MO-undock', async () => {
      await waitFor('the hull pick', 10_000, async () => (await main<boolean>(`(() => { const r = [...document.querySelectorAll('[data-t="char-row"]')].find(x => (x.querySelector('.mo-nm')?.textContent ?? '').includes(${J(PILOTS[1])})); const s = r?.querySelector('[data-t="hull-select"]'); if (!s) return false; s.value = '${RETRIEVER}'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`)) === true);
      feeder.put(1, line.mined(100000)); // 10,000 m3 of Veldspar in a 27,500 m3 hold
      let before = -1;
      await waitFor('a hold share', 20_000, async () => { const p = /^~(\d+)%$/.exec((await rowOf(1))?.pct ?? ''); before = p ? Number(p[1]) : -1; return before >= 20; }, 100);
      feeder.put(1, UNDOCK);
      await sleep(1500);
      feeder.put(1, line.mined(60));
      await waitFor('the hold back at 0 %', 20_000, async () => (await rowOf(1))?.pct === '~0%', 100);
      return `share before ${before}%`;
    }],
    ['MO-hidden', async () => {
      if ((await setVisible(false)) !== true) throw new Error('the Show the overlay switch was not found');
      await sleep(2000);
      await ov(`(() => { window.__mo = 0; new MutationObserver(m => { window.__mo += m.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); return true; })()`);
      for (let n = 0; n < 5; n++) { feeder.put(2, line.mined(60)); await sleep(1000); }
      await sleep(1500);
      const hidden = await ov<number>('window.__mo');
      if (hidden !== 0) throw new Error(`${String(hidden)} mutations while the overlay was hidden`);
      if ((await setVisible(true)) !== true) throw new Error('the switch was lost');
      await waitFor('a draw after showing', 10_000, async () => ((await ov<number>('window.__mo')) ?? 0) > 0, 100);
    }],
    ['MO-overlay-unzoomed', async () => {
      textZoom.set(150);
      try {
        await waitFor('the main page at 1.5', 10_000, async () => {
          const m = await main<number>('window.devicePixelRatio'), o = await ov<number>('window.devicePixelRatio');
          return m !== null && o !== null && o > 0 && Math.abs(m / o - 1.5) < 0.02;
        }, 100);
      } finally { textZoom.set(100); }
      await waitFor('the main page back at 1', 10_000, async () => { const m = await main<number>('window.devicePixelRatio'), o = await ov<number>('window.devicePixelRatio'); return m !== null && o !== null && Math.abs(m / o - 1) < 0.02; }, 100);
    }],
    ['MO-move', async () => {
      const items = (host.os.overlays as unknown as { items: Map<number, { clickThrough: boolean; bounds: { x: number; y: number; width: number; height: number } }> }).items;
      const id = (await ovList()).find(o => o.type === 'list')?.id;
      const it = id === undefined ? undefined : items.get(id);
      if (it === undefined) throw new Error('no overlay');
      if ((await clickMain('[data-t="move-overlay"]')) !== true) throw new Error('the Move overlay button was not found');
      await waitFor('click-through off and the edit frame', 10_000, async () => !it.clickThrough && (await ov<boolean>(`document.querySelector('[data-t="move-bar"]') !== null`)) === true, 100);
      const pressed = await main<string>(`document.querySelector('[data-t="move-overlay"]')?.getAttribute('aria-pressed') ?? null`);
      if (pressed !== 'true') throw new Error(`the button is not pressed (${String(pressed)})`);
      const b0 = { ...it.bounds }, x0 = b0.x + 20, y0 = b0.y + 10;
      // Down on the bar at (x0, y0), ten moves to 120 px left and 60 px down, up there: the main page sends at most 30 setBounds a second.
      const ptr = (type: string, x: number, y: number): string => `document.querySelector('[data-t="move-bar"]').dispatchEvent(new PointerEvent(${J(type)}, { bubbles: true, button: 0, pointerId: 1, isPrimary: true, screenX: ${x}, screenY: ${y} }))`;
      await ov(ptr('pointerdown', x0, y0));
      for (let n = 1; n <= 10; n++) { await ov(ptr('pointermove', x0 - 12 * n, y0 + 6 * n)); await sleep(40); }
      await ov(ptr('pointerup', x0 - 120, y0 + 60));
      await waitFor('the window moved', 10_000, () => it.bounds.x !== b0.x || it.bounds.y !== b0.y, 100);
      let saved: { display?: unknown; anchor?: string } | null = null;
      await waitFor('the spot stored', 10_000, () => {
        try { saved = (JSON.parse(fs.readFileSync(storageFile, 'utf8')) as { settings?: { display?: unknown; anchor?: string } }).settings ?? null; } catch { saved = null; }
        return saved !== null && saved.display !== null && typeof saved.display === 'object';
      }, 200);
      if ((await ov<boolean>(`(() => { const d = document.querySelector('[data-t="done"]'); if (!d) return false; d.click(); return true; })()`)) !== true) throw new Error('the Done button was not found');
      await waitFor('click-through on and the frame gone', 10_000, async () => it.clickThrough && (await ov<boolean>(`document.querySelector('[data-t="move-bar"]') === null`)) === true, 100);
      const label = await main<string>(`document.querySelector('[data-t="move-overlay"]')?.textContent ?? null`);
      if (label !== 'Move overlay') throw new Error(`the button reads ${String(label)} after Done`);
      return `moved by ${it.bounds.x - b0.x},${it.bounds.y - b0.y}, anchor ${String((saved as { anchor?: string } | null)?.anchor)}`;
    }],
    ['MO-storage', async () => {
      await sleep(2500); // the store writes back one key at a time
      const text = fs.readFileSync(storageFile, 'utf8');
      const store = JSON.parse(text) as Record<string, unknown>;
      const keys = Object.keys(store);
      if (!keys.includes('settings')) throw new Error(`no settings key (${keys.length} keys)`);
      const leaks = PILOTS.filter((p, i) => text.includes(p) || text.includes(String(90000001 + i))).length;
      if (leaks > 0) throw new Error(`${leaks} pilot names or ids in the storage file`);
      const chars = keys.filter(k => /^char:[0-9a-f]{32}$/.test(k)).length;
      if (chars < 1) throw new Error('no character record');
      if (keys.some(k => k !== 'settings' && !/^char:[0-9a-f]{32}$/.test(k))) throw new Error('a key outside the plan');
      return `${keys.length} keys, ${chars} character records`;
    }],
  ];
  for (const [name, run] of checks) {
    try { const note = await run(); console.log(`PASS ${name}${note ? ` (${note})` : ''}`); }
    catch (e) { await feeder.stopAll().catch(() => undefined); textZoom.set(100); return done(false, `${name}: ${String((e as Error)?.message ?? e)}`); }
  }
  await feeder.stopAll().catch(() => undefined);
  done(true);
}

// --test=miningoverlay-demo: the built plugin in a hidden host window with the real log root: ten fake clients (test.sh's budget step writes a mining line per client every few seconds), left running for
// the memory measurement. Prints MAIN_PID and DEMO_BASELINE once the plugin's page is up (host.open resolved; the page opens its one overlay window as it starts), so budget.sh's start sample, taken after
// DEMO_BASELINE, holds the plugin and its shown overlay (multiclient-demo's comes before it opens anything). 10 s later: DEMO_READY overlays=<n> rows=<n> clients=<n>, once the overlay shows a row per
// client (or after 45 s with what it has). budget.sh waits 60 s for DEMO_READY after its baseline sample (about 7 s into the 10 s sleep below): 10 s + the wait must stay under 67 s. No names are printed. Runs until killed.
export async function runMiningOverlayDemo(cynod: Cynod) {
  const want = Number(process.env.EVECYNO_MO_CLIENTS ?? '10');
  const src = builtDir();
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/miningoverlay/scripts/build.mjs)');
  const win = new BaseWindow({ show: false, width: 400, height: 200, title: 'EVE-Cyno mining overlay' }); // hidden: a shown window would take the focus from the EVE client in use
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll() });
  host.grants.revoke(ID);
  fs.rmSync(path.join(app.getPath('userData'), 'plugins', ID), { recursive: true, force: true });
  if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: 400, height: 200 })) === null) return done(false, 'the plugin did not load');
  console.log('MAIN_PID', process.pid);
  console.log('DEMO_BASELINE');
  await sleep(10_000);
  let ovid: number | null = null;
  const rows = async (): Promise<number> => {
    try {
      if (ovid === null) {
        const l = await host.evalIn(ID, `eveCyno.overlays.list().then(l => l.filter(o => o.type === 'list').map(o => o.id), () => [])`) as number[];
        ovid = l[0] ?? null;
      }
      if (ovid === null) return 0;
      return await host.evalInOverlay(ovid, `document.querySelectorAll('[data-t="row"]').length`) as number;
    } catch { ovid = null; return 0; }
  };
  await waitFor('a row per client', 45_000, async () => (await rows()) >= want, 500).catch(() => undefined);
  console.log(`DEMO_READY overlays=${host.os.overlays.count(ID)} rows=${await rows()} clients=${want}`);
  await new Promise<void>(() => undefined); // until killed
}

// --test=miningoverlay-market: the Mining Overlay as an extended plugin, installed and uninstalled through the Marketplace pages of the real main window (the shape of testmode-miningledger-market.ts).
// The plugin roots hold no copy of dev.evecyno.miningoverlay (the mode passes its own `dirs`: an empty folder and the installed folder), so the id is not a bundled one. The fake release server
// (test/fake-release/server.mjs, heads signed with the TEST index key) serves a head whose catalog lists the REAL archive: plugins/miningoverlay/scripts/build.mjs (test.sh runs it first) and archive.mjs build it.
// The version block (SHA-256, size, engines, permissions) comes from scripts/entry.mjs (archive.mjs writes the zip, entry.mjs reads it and the built plugin.json). The profile is a fresh one (a new plugin: no 0.1.0 record, no storage). Test-build difference (main.ts), as for the ledger: the id counts as a fixture and as built-in for
// installedPluginRules; the Marketplace, the installer and the prompt use isBuiltInPlugin (a root other than the installed one holds the id), which is false here.
// Checks run in order; `PASS name` / `FAIL name` lines, the run fails on any FAIL. No line names a path or a pilot name.
//   MO-mk-card        the Marketplace card: Mining Overlay, EVE-Cyno, no Built in badge, an Install button
//   MO-mk-page        the listing's page: the same, Install
//   MO-mk-prompt      the install prompt: by EVE-Cyno, signed, Source EVE-Cyno Marketplace, the rows permtext.ts draws for the manifest (characters, game events, hotkeys, overlays and the optional ESI row with its switch)
//   MO-mk-allow       Allow: installed at the built version, the plugin reaches ready, the grant is written with the optional scope on
//   MO-mk-overlay     the plugin opens its one overlay window; a stored setting makes its data folder
//   MO-mk-uninstall   Uninstall from the page, Uninstall in the question: the data folder, the installed folder, the install record and the grant record are gone
const DAY = 86_400_000;
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
type Obj = Record<string, unknown>;
const SHIP_SCOPE = 'esi-location.read_ship_type.v1';

/** The plugin's own scripts, run on Electron's Node (ELECTRON_RUN_AS_NODE), as the selftest runs them on node. Their output is not shown: a tsc error names a path. */
function node(script: string, args: string[]): string {
  const r = cp.spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  if (r.status !== 0) throw new Error(`${path.basename(script)} exited ${String(r.status)}`);
  return r.stdout;
}

export async function runMiningOverlayMarketTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const ck = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 420_000);
  let fake: Fake | null = null;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP miningoverlay-market: the fake release server is not here (a packaged run)'); clearTimeout(timer); done(true); return; }
    const PLUGIN = path.resolve(__dirname, '..', '..', 'plugins', 'miningoverlay');
    const dist = path.join(PLUGIN, 'dist', ID);
    if (!fs.existsSync(path.join(dist, 'plugin.json'))) throw new Error('plugin not built (node plugins/miningoverlay/scripts/build.mjs)');

    // ---- the real archive and its version block ---------------------------------------------------------------------------------------------------------------
    const work = mkTemp('evecyno-momarket-');
    const archives = path.join(work, 'archives'), entryFile = path.join(work, 'entry.json');
    fs.mkdirSync(archives, { recursive: true });
    const base = JSON.parse(fs.readFileSync(path.join(dist, 'plugin.json'), 'utf8')) as Obj;
    const V0 = String(base.version);
    fs.writeFileSync(entryFile, J({ id: ID, type: 'plugin', name: base.name, author: base.author, versions: [] }));
    node(path.join(PLUGIN, 'scripts', 'archive.mjs'), ['--src', dist, '--out', archives]);
    node(path.join(PLUGIN, 'scripts', 'entry.mjs'), ['--src', dist, '--out', archives, '--entry', entryFile, '--url-prefix', 'https://example.invalid/archives', '--released', '2026-11-20', '--changes', 'The first Marketplace build.']);
    const block = (JSON.parse(fs.readFileSync(entryFile, 'utf8')) as { versions: Obj[] }).versions[0];
    const file = `${ID}-${V0}.zip`;
    const buf = fs.readFileSync(path.join(archives, file));

    fake = await startFake();
    const f = fake;
    const listing: Obj = {
      id: ID, type: 'plugin', name: base.name, author: base.author, firstParty: true, summary: base.description, description: '', categories: ['industry'], source: null,
      versions: [{ version: V0, released: String(block.released), changes: String(block.changes), archive: { url: `${f.base}/v1/archives/${file}`, sha256: String(block.sha256), size: Number(block.size) },
        engines: block.engines, permissions: block.permissions }],
    };
    const generated = stamp(Date.now() - 3_600_000 + 1000);
    await f.control({ index: {
      head: { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY) }, catalog: { schema: 1, generated, plugins: [listing], revoked: [] },
      archives: { [file]: { data: buf.toString('base64') } },
    } });
    await f.clear();

    // ---- a fresh profile: no grant record, no storage, no copy of the plugin anywhere -------------------------------------------------------------------------
    const userData = app.getPath('userData');
    const dataDir = path.join(userData, 'plugins', ID), storageFile = path.join(dataDir, 'storage.json');
    const installedDir = path.join(userData, 'plugins', 'installed');
    const grantsFile = path.join(userData, 'grants.json');
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(path.join(installedDir, ID), { recursive: true, force: true });
    fs.rmSync(path.join(userData, 'plugins', 'staging'), { recursive: true, force: true });
    fs.rmSync(installRecordsFile(userData), { force: true });
    fs.mkdirSync(installedDir, { recursive: true });
    try {
      const g = JSON.parse(fs.readFileSync(grantsFile, 'utf8')) as { version: number; plugins: Obj };
      delete g.plugins[ID];
      fs.writeFileSync(grantsFile, J(g));
    } catch { /* no grants yet */ }
    clearWindowSpots();
    clearUninstallRecords();
    fs.rmSync(path.join(updaterStateDir(userData, TEST_BUILD), 'updates.json'), { force: true }); // "Check for updates" on (the default): the product's client asks the fake index
    process.env.EVECYNO_TEST_INDEX_URL = `${f.base}/v1/index.json`;

    const emptyRoot = mkTemp('evecyno-momarket-roots-'); // the plugin roots hold no copy of the id
    const h = await start({ hidden: false, dirs: [emptyRoot, installedDir], installedDir, openExternal: async () => undefined });
    const q = <T>(js: string) => page<T>(h, js);
    const gq = <T>(js: string): Promise<T> => { const w = h.mainWindow.hostView()?.webContents; return w ? w.executeJavaScript(js, true) as Promise<T> : Promise.reject(new Error('no host page')); };
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const click0 = (sel: string, nth = 0) => q<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const clickG = (sel: string, nth = 0) => gq<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const hostCall = <T>(m: string, p: unknown = {}) => q<{ ok: boolean; v: T; code?: string }>(`window.evecyno.call(${J(m)}, ${J(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    const cardJs = `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === 'Mining Overlay')`;
    const cardQ = <T>(expr: string) => q<T>(`(() => { const c = ${cardJs}; return c ? (${expr}) : null; })()`);
    const PG = '.pg > div:last-child';
    const BOX = `${PG} > .slab:first-child`;
    const win = h.main()!;
    const dlgClick = (label: string) => gq<boolean>(`(() => { const b = [...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const promptShown = async (): Promise<boolean> => { const ok = await until(15_000, () => h.prompts.current()?.pluginId === ID) && await until(5_000, () => exists('.scrim .dlg')); await sleep(650); return ok; }; // a new dialog ignores its buttons for 500 ms
    const quiet = () => until(10_000, async () => h.prompts.current() === null && !(await exists('.scrim')));
    const sizeTo = async (w: number, hh: number): Promise<boolean> => { win.setBounds({ x: 100, y: 100, width: w, height: hh }); await sleep(400); return until(5_000, async () => (await q<number>('innerWidth')) === w); };
    const openMarket = async (): Promise<boolean> => { await click0('.top .ib[title="Marketplace"]'); return until(8_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0); };
    const openPage = async (): Promise<boolean> => { await click0('.main .tscroll .pc', 0); return until(8_000, async () => (await route()) === `market:${ID}` && (await exists('.pg h1'))); };
    const viewOf = async () => (await hostCall<{ cards: { id: string; installed: string | null; update: string | null; builtIn: boolean; firstParty: boolean }[] }>('market.view')).v.cards.find(c => c.id === ID);
    const rowsOf = () => q<{ b: string; optional: boolean; switches: number }[]>(`[...document.querySelectorAll('.scrim .dlg .req')].map(r => ({ b: r.querySelector('b').textContent, optional: !!r.querySelector('.tag'), switches: r.querySelectorAll('.tog').length }))`);

    ck('MO-mk-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await sizeTo(1280, 800);
    ck('MO-mk-not-builtin-root', h.host.registry.state(ID) === undefined && !fs.existsSync(path.join(installedDir, ID)) && !fs.existsSync(path.join(emptyRoot, ID)));
    ck('MO-mk-gate', await until(15_000, async () => { await hostCall('market.check'); return (await hostCall<{ gate: string }>('market.view')).v?.gate === 'open'; }), J((await hostCall<{ gate: string }>('market.view')).v?.gate));

    // ---- the card and the page ---------------------------------------------------------------------------------------------------------------------------
    {
      const opened1 = await openMarket();
      const v = await viewOf();
      const btn = await cardQ<string>(`c.querySelector('.ft .btn')?.textContent.trim() ?? ''`);
      const tag = await cardQ<string>(`c.querySelector('.ft .tag')?.textContent.trim() ?? ''`);
      const author = await cardQ<string>(`c.querySelector('.by')?.textContent.trim() ?? c.textContent`);
      ck('MO-mk-card', opened1 && !!v && !v.builtIn && v.firstParty && v.installed === null && btn === 'Install' && tag !== 'Built in' && /EVE-Cyno/.test(author), J({ v, btn, tag, author: author.slice(0, 80) }));
      const onPage = await openPage();
      const pageBtn = await text1(`${BOX} .btn.lg.p`), pageTag = await text1(`${BOX} .tag`);
      ck('MO-mk-page', onPage && pageBtn === 'Install' && pageTag !== 'Built in' && (await text1('.pg h1')) === 'Mining Overlay', J({ pageBtn, pageTag }));
    }

    // ---- the install prompt -----------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300); // no user activation is left from the clicks above
    ck('MO-mk-prompt-start', await clickG(`${BOX} .btn.lg.p`) && await promptShown());
    const view: PromptView | undefined = h.prompts.current()?.item;
    {
      const rows = await rowsOf();
      const sub = await text1('.dlg .pbox .sub');
      const src = await q<string>(`document.querySelector('.dlg .sum[data-src]')?.textContent ?? ''`);
      const kinds = (view?.lines ?? []).map(l => l.kind).sort();
      const optLines = (view?.lines ?? []).filter(l => l.optional !== undefined);
      ck('MO-mk-prompt', !!view && view.kind === 'install' && view.source === 'market' && view.sourceKind === 'official' && view.author === 'EVE-Cyno' && view.previousVersion === undefined
        && J(kinds) === J(['characters', 'esi', 'gameEvents', 'hotkeys', 'overlays']) && rows.length === 5 && !(view.lines).some(l => l.kind === 'reset')
        && optLines.length === 1 && optLines[0].optional?.key === `esi:${SHIP_SCOPE}` && rows.filter(r => r.optional).length === 1 && rows.filter(r => r.switches === 1).length === 1
        && /EVE-Cyno/.test(sub) && sub.endsWith('signed') && /EVE-Cyno Marketplace/.test(src), J({ kinds, rows: rows.length, optional: rows.filter(r => r.optional).length, switches: rows.reduce((n, r) => n + r.switches, 0), sub, src, kind: view?.kind, source: view?.source, sourceKind: view?.sourceKind }));
    }
    ck('MO-mk-allow-click', await dlgClick('Allow') && await until(20_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed · v${V0}`), await text1(`${BOX} .inst-r`));
    const granted = h.host.grants.get(ID);
    ck('MO-mk-allow', await until(30_000, () => h.host.isReady(ID)) && (await viewOf())?.installed === V0 && granted?.version === V0 && (granted?.granted.esi ?? []).includes(SHIP_SCOPE)
      && fs.existsSync(path.join(installedDir, ID, 'plugin.json')) && await quiet(), J({ v: await viewOf(), grant: granted?.version, esi: granted?.granted.esi?.length, ready: h.host.isReady(ID) }));

    // ---- the plugin runs: its one overlay opens, and a stored setting makes its data folder ------------------------------------------------------------------
    {
      const up = await until(20_000, () => h.host.os.overlays.count(ID) === 1);
      const pressed = await until(10_000, async () => (await h.host.evalIn(ID, `(() => { const b = document.querySelectorAll('[data-t="density"] button')[1]; if (!b) return false; b.click(); return true; })()`)) === true);
      const stored = await until(10_000, () => fs.existsSync(storageFile));
      ck('MO-mk-overlay', up && pressed && stored, J({ overlays: h.host.os.overlays.count(ID), pressed, stored }));
    }

    // ---- the uninstall -------------------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300);
    ck('MO-mk-uninstall-asks', await clickG(`${BOX} .inst-b .btn`, 1) && await until(8_000, async () => (await route()) === 'settings:plugins' && (await text1('.scrim .dlg h2')) === 'Uninstall Mining Overlay?'), `${await route()} ${await text1('.scrim .dlg h2')}`);
    await sleep(700);
    ck('MO-mk-uninstall', await dlgClick('Uninstall') && await until(30_000, async () => !fs.existsSync(dataDir) && !fs.existsSync(path.join(installedDir, ID)) && h.host.grants.get(ID) === undefined && h.host.registry.state(ID) === undefined),
      J({ data: fs.existsSync(dataDir), installed: fs.existsSync(path.join(installedDir, ID)), grant: h.host.grants.get(ID) !== undefined, state: h.host.registry.state(ID) }));
    ck('MO-mk-uninstall-records', await until(10_000, () => { try { return !fs.readFileSync(installRecordsFile(userData), 'utf8').includes(ID); } catch { return true; } }) && await quiet());
  } catch (e) {
    console.log(`FAIL MO-mode ${String((e as Error)?.stack ?? e).slice(0, 600)}`);
    failed.push('MO-mode');
  } finally {
    fake?.stop();
    try { fs.rmSync(path.join(updaterStateDir(app.getPath('userData'), TEST_BUILD), 'updates.json'), { force: true }); } catch { /* the profile is a throwaway */ }
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.join(' | '));
}
