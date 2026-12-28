// --test=hostguard (test builds only): the host guard in the real host. A plugin whose own load-critical file is missing on disk gets one
// `PLUGIN_FILES_MISSING` log line and one host notice; an intact plugin gets neither.
//   HG-missing  a copy of the built Mining Ledger (plugins/miningledger/dist, `node plugins/miningledger/scripts/build.mjs`) without the module script its main
//               page loads (main.js). Within READY_MS + 3 s of the open: exactly one host notice titled `<name> is missing some of its files` and exactly one
//               `PLUGIN_FILES_MISSING <id> page=main main.js` line (page=? only when the request carries no referrer: printed as a NOTE). The line names no
//               temp folder, no home folder and no backslash.
//   HG-intact   an intact copy of the same plugin, after ready plus 6 s (past the 5 s notice decision): no such notice and no such line.
//   HG-overlay  a copy of the multiclient fixture without its `badge.html` overlay page: `overlays.create({type:'badge'})` fails, and one
//               `PLUGIN_FILES_MISSING <id> page=overlay:badge.html badge.html` line follows (entryExists).
//   HG-scan     a copy of the same plugin in the host's scan root (a non-strict root) without its main page: `registry.discover()` gives exactly one host
//               notice titled `<manifest name> is missing some of its files` and one `PLUGIN_FILES_MISSING <id> page=scan <main>` line (the scan trigger,
//               A rescan inside the batch and another after the line add neither.
//   HG-alert-after   a copy like HG-missing whose own `alert` tile summary is requested after its first miss (once its line is logged, BATCH_MS
//               after the miss) and before the notice decision (HOLD_MS): the line is logged and NO host notice follows (the plugin told the user itself).
//               Stopping the plugin then drops the recorded alert request (the undo path).
//   HG-alert-before  a copy of the multiclient fixture that requests an `alert` summary BEFORE its first miss (an overlay page it lacks):
//               the line is logged and the host notice still follows.
//   HG-attention-after as HG-alert-after with severity `attention`: the host notice still follows.
//   HG-mc-boot  (plan case 3, the incident of 2026-12-10) a copy of the built Multi-client (plugins/multiclient/dist, `node plugins/multiclient/scripts/build.mjs`)
//               without app/app.js: its boot pane turns `failed` and it sends its own alert summary; after 6 s: one line naming app/app.js and NO host notice.
//   HG-update   (a regression guard: it passes without the code it guards, as stop() forgets the plugin first) an intact Mining Ledger copy whose files are replaced by a whole fresh copy through registry.replaceFiles (restart): after ready plus 6 s no notice, no line.
//   HG-uninstall (a regression guard, as HG-update) an intact copy removed from the registry and then from the disk while open (the uninstaller's order): after 6 s no notice, no line.
//   HG-devfolder a Mining Ledger copy added as a developer folder plugin (`folder: true`) without its main module script: one line is logged (a miss was judged), no notice.
// The host runs with dev reload off: a fixture copy is a non-strict root, and under dev reload its misses are only logged (the guard's quiet rule).
// Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. No path, name or id outside the line under test is printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { Cynod } from './cynod';
import { PluginHost, READY_MS } from './plugins';
import { BATCH_MS, HOLD_MS } from './hostguard';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { runLogLines } from './testmode-helpers';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const ML = 'dev.evecyno.miningledger';
const MISS = 'dev.evecyno.test.hgmiss', INTACT = 'dev.evecyno.test.hgintact', OVER = 'dev.evecyno.test.hgover', SCAN = 'dev.evecyno.test.hgscan';
const MISS_NAME = 'HG Missing', INTACT_NAME = 'HG Intact', OVER_NAME = 'HG Overlay', SCAN_NAME = 'HG Scan';
const MCB = 'dev.evecyno.test.hgmcboot', UPD = 'dev.evecyno.test.hgupdate', UNI = 'dev.evecyno.test.hguninstall', DEV = 'dev.evecyno.test.hgdevfolder';
const UPD_NAME = 'HG Update', UNI_NAME = 'HG Uninstall', DEV_NAME = 'HG Devfolder';
const AL_AFTER = 'dev.evecyno.test.hgalertafter', AL_BEFORE = 'dev.evecyno.test.hgalertbefore', AT_AFTER = 'dev.evecyno.test.hgattnafter';
const AL_AFTER_NAME = 'HG Alert After', AL_BEFORE_NAME = 'HG Alert Before', AT_AFTER_NAME = 'HG Attention After';
const MARGIN_MS = 1500; // timer and log-poll slack on top of the guard's own BATCH_MS / HOLD_MS
const MC_FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.multiclient');

/** A log line from `PLUGIN_FILES_MISSING` on (the time stamp in front has no fixed width); throws when the marker is absent. */
function body(l: string): string {
  const i = l.indexOf('PLUGIN_FILES_MISSING');
  if (i < 0) throw new Error('a log line without PLUGIN_FILES_MISSING');
  return l.slice(i);
}

const titleOf = (name: string): string => `${name} is missing some of its files`;

/** The first module script main.html loads, as a relative path; null when there is none. */
function firstModuleScript(html: string): string | null {
  const m = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/i.exec(html) ?? /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["']/i.exec(html);
  return m ? m[1].replace(/^\.\//, '') : null;
}

function renamed(dir: string, name: string): string {
  const f = path.join(dir, 'plugin.json');
  const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
  m.name = name;
  fs.writeFileSync(f, JSON.stringify(m, null, 2));
  return dir;
}

export async function runHostGuardTest(cynod: Cynod): Promise<void> {
  let running = 'setup'; // the check in flight, named when the one 180 s budget runs out
  setTimeout(() => done(false, `timeout in ${running}`), 180_000); // armed first: nothing below may hang the run
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'miningledger', 'dist', ML);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/miningledger/scripts/build.mjs)');
  const mcSrc = path.resolve(__dirname, '..', '..', 'plugins', 'multiclient', 'dist', 'dev.evecyno.multiclient');
  if (!fs.existsSync(path.join(mcSrc, 'plugin.json'))) return done(false, 'multiclient plugin not built (node plugins/multiclient/scripts/build.mjs)');
  const runStart = new Date().toISOString();
  const logsDir = path.join(app.getPath('userData'), 'logs');
  const lines = (id: string): string[] => runLogLines(logsDir, runStart).split('\n').filter(l => l.includes(`PLUGIN_FILES_MISSING ${id} `) || l.endsWith(`PLUGIN_FILES_MISSING ${id}`));
  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno host guard' });
  const scanRoot = mkTemp('evecyno-hgscan-'); // empty until HG-scan puts its copy there: nothing else runs discover()
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), devReload: false, dirs: [scanRoot] });
  for (const id of [MISS, INTACT, OVER, SCAN, AL_AFTER, AL_BEFORE, AT_AFTER, MCB, UPD, UNI, DEV]) host.grants.revoke(id); // the profile outlives a run
  const notices = (name: string) => host.notifications.list().filter(n => n.title === titleOf(name));
  const bounds = { x: 0, y: 0, width: 1000, height: 700 };
  const privateParts = [os.tmpdir(), os.homedir(), fs.realpathSync(os.tmpdir())].filter(p => p.length > 1);
  // The line comes BATCH_MS after the batch's first miss; returns when it was seen (an upper bound on firstMissAt + BATCH_MS).
  const awaitLine = async (id: string): Promise<number> => {
    const end = Date.now() + READY_MS + BATCH_MS + MARGIN_MS;
    while (Date.now() < end && lines(id).length === 0) await sleep(100);
    if (lines(id).length !== 1) throw new Error(`${lines(id).length} PLUGIN_FILES_MISSING lines (want 1)`);
    return Date.now();
  };
  // Past the notice decision (HOLD_MS after the first miss, so HOLD_MS - BATCH_MS after the line), or until `want` notices are there.
  const noticesAfterDecision = async (name: string, lineAt: number, want: number): Promise<number> => {
    const end = lineAt + (HOLD_MS - BATCH_MS) + MARGIN_MS;
    while (Date.now() < end && notices(name).length < want) await sleep(100);
    await sleep(500); // a second notice would follow the first at once
    return notices(name).length;
  };
  // A copy of Mining Ledger without the module script its main page loads (the HG-missing fixture), opened: its first miss comes with the page load.
  const openWithoutMainScript = (id: string, name: string): void => {
    const dir = renamed(copyPlugin(src, id), name);
    const rel = firstModuleScript(fs.readFileSync(path.join(dir, 'main.html'), 'utf8'));
    if (rel === null) throw new Error('main.html loads no module script');
    fs.rmSync(path.join(dir, rel));
    host.open(dir, bounds).catch(() => null); // ready may never come
  };

  const checks: [string, () => Promise<void>][] = [
    ['HG-missing', async () => {
      const dir = renamed(copyPlugin(src, MISS), MISS_NAME);
      const rel = firstModuleScript(fs.readFileSync(path.join(dir, 'main.html'), 'utf8'));
      if (rel === null) throw new Error('main.html loads no module script');
      fs.rmSync(path.join(dir, rel));
      const t0 = Date.now();
      host.open(dir, bounds).catch(() => null); // ready may never come: the notice and the line decide, bounded
      const end = t0 + READY_MS + 3000;
      while (Date.now() < end && (notices(MISS_NAME).length === 0 || lines(MISS).length === 0)) await sleep(100);
      await sleep(500); // a second notice or line would follow the first at once
      const n = notices(MISS_NAME), l = lines(MISS);
      if (n.length !== 1) throw new Error(`${n.length} missing-files notices (want 1)`);
      if (n[0].source !== 'host' || n[0].severity !== 'attention') throw new Error('the notice is not a host notice of severity attention');
      if (l.length !== 1) throw new Error(`${l.length} PLUGIN_FILES_MISSING lines (want 1)`);
      const line = body(l[0]);
      if (line === `PLUGIN_FILES_MISSING ${MISS} page=? ${rel}`) console.log('NOTE HG-missing: page=? (the request carried no usable referrer)');
      else if (line !== `PLUGIN_FILES_MISSING ${MISS} page=main ${rel}`) throw new Error(`unexpected line shape: ${JSON.stringify(line.replace(/[^ -~]/g, '?').slice(0, 160))}`);
      if (line.includes('\\') || privateParts.some(p => line.includes(p))) throw new Error('the line names a private folder or a backslash');
    }],
    ['HG-intact', async () => {
      const dir = renamed(copyPlugin(src, INTACT), INTACT_NAME);
      if ((await host.open(dir, bounds)) === null) throw new Error('the intact copy did not load');
      if (!host.isReady(INTACT)) throw new Error('the intact copy is not ready');
      await sleep(6000);
      const n = notices(INTACT_NAME).length, l = lines(INTACT).length;
      if (n !== 0 || l !== 0) throw new Error(`${n} notices and ${l} lines for the intact copy (want 0 and 0)`);
    }],
    ['HG-overlay', async () => {
      const dir = renamed(copyPlugin(MC_FIXTURE, OVER), OVER_NAME);
      fs.rmSync(path.join(dir, 'badge.html'));
      if ((await host.open(dir, bounds)) === null) throw new Error('the overlay fixture copy did not load');
      const r = await host.evalIn(OVER, `eveCyno.overlays.create({ type: 'badge' }).then(() => 'opened', e => String(e && e.code))`) as string;
      if (r !== 'not_found') throw new Error(`overlays.create answered ${r} (want not_found)`);
      const end = Date.now() + 4000;
      while (Date.now() < end && lines(OVER).length === 0) await sleep(100);
      await sleep(500);
      const l = lines(OVER);
      if (l.length !== 1) throw new Error(`${l.length} PLUGIN_FILES_MISSING lines (want 1)`);
      if (body(l[0]) !== `PLUGIN_FILES_MISSING ${OVER} page=overlay:badge.html badge.html`) throw new Error('unexpected overlay line shape');
    }],
    ['HG-scan', async () => {
      const dir = path.join(scanRoot, SCAN);
      fs.cpSync(src, dir, { recursive: true });
      const mf = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as { id: string; name: string; main: string };
      mf.id = SCAN; mf.name = SCAN_NAME;
      fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(mf, null, 2));
      fs.rmSync(path.join(dir, mf.main));
      const scan = () => { const r = host.registry.discover(); if (r.ok.some(f => f.manifest.id === SCAN)) throw new Error('the copy without its main page was loaded'); };
      scan();
      await sleep(500);
      scan(); // inside the batch: joins it, no second line
      const end = Date.now() + 8000;
      while (Date.now() < end && (notices(SCAN_NAME).length === 0 || lines(SCAN).length === 0)) await sleep(100);
      scan(); // after the line: nothing new
      await sleep(6000); // past the 5 s notice decision of any new batch
      const n = notices(SCAN_NAME), l = lines(SCAN);
      if (n.length !== 1) throw new Error(`${n.length} missing-files notices (want 1)`);
      if (n[0].source !== 'host' || n[0].severity !== 'attention') throw new Error('the notice is not a host notice of severity attention');
      if (l.length !== 1) throw new Error(`${l.length} PLUGIN_FILES_MISSING lines (want 1)`);
      if (body(l[0]) !== `PLUGIN_FILES_MISSING ${SCAN} page=scan ${mf.main}`) throw new Error(`unexpected line shape: ${JSON.stringify(body(l[0]).replace(/[^ -~]/g, '?').slice(0, 160))}`);
    }],
    ['HG-alert-after', async () => {
      openWithoutMainScript(AL_AFTER, AL_AFTER_NAME);
      const lineAt = await awaitLine(AL_AFTER);
      host.contributions.setSummary(AL_AFTER, { title: 'x', lines: ['y'], severity: 'alert' }); // after the first miss, before HOLD_MS
      const n = await noticesAfterDecision(AL_AFTER_NAME, lineAt, 1);
      if (n !== 0) throw new Error(`${n} missing-files notices after the plugin's own alert (want 0)`);
      if (lines(AL_AFTER).length !== 1) throw new Error(`${lines(AL_AFTER).length} PLUGIN_FILES_MISSING lines (want 1: the line stays)`);
      if (host.contributions.lastAlertRequestAt(AL_AFTER) === undefined) throw new Error('the alert request was not recorded');
      await host.stop(AL_AFTER); // the undo path drops the suppress record with the guard's batch
      if (host.contributions.lastAlertRequestAt(AL_AFTER) !== undefined) throw new Error('the alert request outlived the stopped run');
    }],
    ['HG-alert-before', async () => {
      const dir = renamed(copyPlugin(MC_FIXTURE, AL_BEFORE), AL_BEFORE_NAME);
      fs.rmSync(path.join(dir, 'badge.html'));
      if ((await host.open(dir, bounds)) === null) throw new Error('the overlay fixture copy did not load');
      host.contributions.setSummary(AL_BEFORE, { title: 'x', lines: ['y'], severity: 'alert' }); // an alert the plugin was already in
      await sleep(50); // the record is strictly older than the first miss
      const r = await host.evalIn(AL_BEFORE, `eveCyno.overlays.create({ type: 'badge' }).then(() => 'opened', e => String(e && e.code))`) as string;
      if (r !== 'not_found') throw new Error(`overlays.create answered ${r} (want not_found)`);
      const lineAt = await awaitLine(AL_BEFORE);
      const n = await noticesAfterDecision(AL_BEFORE_NAME, lineAt, 1);
      if (n !== 1) throw new Error(`${n} missing-files notices for an alert set before the miss (want 1)`);
    }],
    ['HG-attention-after', async () => {
      openWithoutMainScript(AT_AFTER, AT_AFTER_NAME);
      const lineAt = await awaitLine(AT_AFTER);
      host.contributions.setSummary(AT_AFTER, { title: 'x', lines: ['y'], severity: 'attention' });
      const n = await noticesAfterDecision(AT_AFTER_NAME, lineAt, 1);
      if (n !== 1) throw new Error(`${n} missing-files notices after an attention summary (want 1)`);
    }],
    ['HG-mc-boot', async () => {
      const dir = copyPlugin(mcSrc, MCB);
      const mcName = (JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as { name: string }).name;
      fs.rmSync(path.join(dir, 'app', 'app.js'));
      host.open(dir, bounds).catch(() => null);
      const end = Date.now() + READY_MS + BATCH_MS + MARGIN_MS;
      const pane = async (): Promise<string> => { try { return String(await host.evalIn(MCB, `document.querySelector('[data-t="boot"]')?.getAttribute('data-state') ?? 'none'`)); } catch { return 'none'; } };
      let state = await pane();
      while (Date.now() < end && (state !== 'failed' || lines(MCB).length === 0)) { await sleep(200); state = await pane(); }
      if (state !== 'failed') throw new Error(`the boot pane is ${state} (want failed)`);
      await sleep(HOLD_MS + 1000); // past the 5 s notice decision
      const l = lines(MCB);
      if (l.length !== 1) throw new Error(`${l.length} PLUGIN_FILES_MISSING lines (want 1)`);
      if (!body(l[0]).includes('app/app.js')) throw new Error('the line does not name app/app.js');
      const n = notices(mcName).length;
      if (n !== 0) throw new Error(`${n} missing-files notices for the plugin that reported its own boot failure (want 0)`);
      if ((await pane()) !== 'failed') throw new Error('the boot pane is no longer failed');
    }],
    ['HG-update', async () => {
      const dir = renamed(copyPlugin(src, UPD), UPD_NAME);
      if ((await host.open(dir, bounds)) === null) throw new Error('the copy did not load');
      if (!host.isReady(UPD)) throw new Error('the copy is not ready');
      await host.registry.replaceFiles(UPD, async () => {
        const old = fs.mkdtempSync(path.join(path.dirname(dir), 'hgold-'));
        fs.cpSync(dir, old, { recursive: true });
        fs.rmSync(dir, { recursive: true, force: true });
        fs.cpSync(src, dir, { recursive: true }); // a whole fresh copy of the source, under the test id
        const f = path.join(dir, 'plugin.json');
        const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
        m.id = UPD; m.name = UPD_NAME;
        fs.writeFileSync(f, JSON.stringify(m, null, 2));
        return { rollback: () => { fs.rmSync(dir, { recursive: true, force: true }); fs.cpSync(old, dir, { recursive: true }); } };
      }, { restart: true });
      const end = Date.now() + 20_000;
      while (Date.now() < end && !host.isReady(UPD)) await sleep(100);
      if (!host.isReady(UPD)) throw new Error('the copy is not ready after the update');
      await sleep(6000);
      const n = notices(UPD_NAME).length, l = lines(UPD).length;
      if (n !== 0 || l !== 0) throw new Error(`${n} notices and ${l} lines after an update (want 0 and 0)`);
    }],
    ['HG-uninstall', async () => {
      const dir = renamed(copyPlugin(src, UNI), UNI_NAME);
      if ((await host.open(dir, bounds)) === null) throw new Error('the copy did not load');
      if (!host.isReady(UNI)) throw new Error('the copy is not ready');
      await host.registry.remove(UNI); // the uninstall's first half: stop and unregister
      fs.rmSync(dir, { recursive: true, force: true }); // then the files go
      await sleep(6000);
      const n = notices(UNI_NAME).length, l = lines(UNI).length;
      if (n !== 0 || l !== 0) throw new Error(`${n} notices and ${l} lines after an uninstall (want 0 and 0)`);
    }],
    ['HG-devfolder', async () => {
      const dir = renamed(copyPlugin(src, DEV), DEV_NAME);
      const rel = firstModuleScript(fs.readFileSync(path.join(dir, 'main.html'), 'utf8'));
      if (rel === null) throw new Error('main.html loads no module script');
      fs.rmSync(path.join(dir, rel));
      const r = host.registry.addPluginDir(dir, { folder: true }); // as devfolder.ts adds one
      if (!r.ok) throw new Error(`the developer folder was refused: ${r.code}`);
      host.configure(r.id, bounds);
      host.registry.startAdded(r.id, { fresh: false }).catch(() => null);
      const end = Date.now() + READY_MS + BATCH_MS + MARGIN_MS;
      while (Date.now() < end && lines(DEV).length === 0) await sleep(100);
      await sleep(HOLD_MS + 1000);
      const l = lines(DEV);
      if (l.length !== 1) throw new Error(`${l.length} PLUGIN_FILES_MISSING lines (want 1: a miss was judged)`);
      const n = notices(DEV_NAME).length;
      if (n !== 0) throw new Error(`${n} missing-files notices for a developer folder (want 0)`);
    }],
  ];
  for (const [name, run] of checks) {
    running = name;
    try { await run(); console.log(`PASS ${name}`); }
    catch (e) { console.log(`TEST_FAIL ${name}: ${(e as Error).message}`); return done(false, name); }
  }
  done(true);
}
