// host-smoke.mjs: runs the REAL desktop host once (host/dist/main.js, no fakes, no --test= mode) with the Assets plugin counted as built-in, and checks that the
// host accepts it. Not part of test.sh. Needs a headless-capable Electron, the host build and the cynod test sidecar:
//   npm --prefix host run build:test                                  (host/dist)
//   go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod  (cynod/bin/test/cynod; a copy of another checkout's binary does too)
//   node plugins/assets/scripts/build.mjs                             (plugins/assets/dist/dev.evecyno.assets)
//   systemd-run --user --scope -q -p MemoryMax=3G -p MemorySwapMax=0 timeout 180 host/node_modules/electron/dist/electron --ozone-platform=headless plugins/assets/scripts/host-smoke.mjs [--screens <dir>] [--keep]
//
// Why a copy: "built-in" means the plugin's id is in a scanned root that is not the installed one (host/src/main.ts isBuiltInPlugin). A plain start scans host/plugins (paths.ts
// builtinPluginsDir = <appRoot>/plugins, appRoot = host/ in dev), and `permissions.database` is granted to built-in plugins only (namespaces.ts), so the Developer folder of
// Settings > Plugins would refuse `db`. The loader refuses a linked plugin folder, so the script COPIES dist/dev.evecyno.assets to host/plugins/dev.evecyno.assets and removes it
// at the end (host/plugins is not git-ignored: nothing of it may be committed; the script leaves an existing host/plugins/dev.evecyno.assets alone and fails).
//
// What it does: a throwaway profile under the OS temp dir (EVECYNO_TEST_USER_DATA, CYNOD_DATA_DIR, the test-run keychain service: no real account, no network sign-in), the host started
// in this process, the permission prompt of the plugin answered (scrolled to its end, Allow) in the host window, the plugin page opened from the rail. Then it checks and prints
// `smoke: <name> PASS|FAIL|INFO ...`; exit 0 only when no check failed:
//   host-accepts       the prompt names Assets and Allow starts it (the eve-plugin://dev.evecyno.assets page exists)
//   db-granted         eveCyno.host.capabilities() reports features.db === true and the page has `eveCyno.db`
//   db-migrated        <userData>/plugins/dev.evecyno.assets/db/main.sqlite exists and holds the schema tables (a byte search for the table names: no sqlite tool needed)
//   page-state         the page shows the no-characters state (the profile has none) or the welcome, NOT the "cannot run here" state
//   worker             a module Worker of worker/worker.js loads under the host's CSP and answers `init` (ready or error: both mean it ran), no `error` event
//   console            no console error or warning from the plugin page (CSP, Worker, bad_params, guard:, sql:, owned:, not_permitted would show here or in the host log)
//   sync-report        the palette command "Assets: save sync report", then a click in the page: the host's save dialog is called (stubbed here: it returns a path in the profile) and the file holds the report
//   info only          navigator.clipboard.writeText (host session refuses permissions) and files.saveText without a gesture (not_permitted)
// The only stand-in is the OS save dialog (electron.dialog.showSaveDialog, replaced in this process so that no dialog opens on a desktop); every host path to it is the real one.
// Screenshot: <screens>/host-smoke-plugin.png (default: <profile>/screens, printed; deleted with the profile unless --screens is given). The profile is removed at the end
// (--keep leaves it); a few Chromium files can reappear after exit, so an `assets-host-smoke-*` folder may stay in the OS temp dir: delete it by hand.
// The page styles itself from eveCyno.theme (src/theme.ts; the harness injects nothing either): the screenshot shows the themed page. Looked at, not checked.
import { app, dialog, webContents } from 'electron';
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ID = 'dev.evecyno.assets';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const hostMain = join(root, 'host', 'dist', 'main.js');
const cynodBin = join(root, 'cynod', 'bin', 'test', process.platform === 'win32' ? 'cynod.exe' : 'cynod');
const built = join(root, 'plugins', 'assets', 'dist', ID);
const bundled = join(root, 'host', 'plugins', ID);
const args = process.argv.slice(1);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const say = (name, verdict, note = '') => { if (verdict === 'FAIL') failed++; console.log(`smoke: ${name} ${verdict}${note ? ' ' + String(note).slice(0, 400) : ''}`); };
const check = (name, ok, note = '') => say(name, ok ? 'PASS' : 'FAIL', note);

let profile = '', copied = false, ended = false;
function end(code) {
  if (ended) return;
  ended = true;
  if (copied) { try { rmSync(bundled, { recursive: true, force: true }); } catch { /* left behind: the next run says so */ } }
  // Chromium writes into the profile until the process is gone, so it is removed once now and once more when the process exits.
  if (profile !== '' && opt('--keep') === undefined) {
    const drop = () => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* the OS temp cleaner gets it */ } };
    drop();
    process.on('exit', drop);
  }
  app.exit(code);
}
function usage(msg) { console.error(`host-smoke: ${msg}`); end(2); }

if (!existsSync(hostMain)) usage('the host is not built (npm --prefix host run build:test)');
else if (!existsSync(cynodBin)) usage('the cynod test sidecar is missing (go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod)');
else if (!existsSync(join(built, 'main.html'))) usage('the plugin is not built (node plugins/assets/scripts/build.mjs)');
else if (existsSync(bundled)) usage('host/plugins/dev.evecyno.assets exists already: remove it (it is a copy a run of this script leaves only when killed)');
else {
  profile = mkdtempSync(join(tmpdir(), 'assets-host-smoke-'));
  const screens = opt('--screens') ?? join(profile, 'screens');
  mkdirSync(screens, { recursive: true });
  // The profile of this run. A test build takes these as given (paths.ts profileFor) unless one reaches the product's profile; the keychain service is the test-run one.
  process.env.EVECYNO_TEST_USER_DATA = join(profile, 'electron');
  process.env.CYNOD_DATA_DIR = join(profile, 'cynod');
  process.env.CYNOD_KEYCHAIN_SERVICE = 'eve-cyno-desktop-test-run';
  mkdirSync(dirname(bundled), { recursive: true });
  cpSync(built, bundled, { recursive: true });
  copied = true;
  const saved = join(profile, 'report.txt');
  let dialogCalls = 0;
  dialog.showSaveDialog = async () => { dialogCalls++; return { canceled: false, filePath: saved }; };
  const problems = [];
  app.on('web-contents-created', (_e, wc) => {
    wc.on('console-message', (e) => {
      const lvl = typeof e.level === 'string' ? e.level : String(e.level);
      if (wc.getURL().startsWith('eve-plugin://') && /warn|error|^[23]$/.test(lvl)) problems.push(`${lvl}: ${String(e.message).slice(0, 160)}`);
    });
  });
  const killer = setTimeout(() => { console.error('smoke: timeout (150 s)'); end(1); }, 150_000);
  void run().catch(async (e) => {
    console.error(`host-smoke: ${e?.stack ?? e}`);
    try { // what the host window showed and which pages existed when it failed
      const sh = webContents.getAllWebContents().find((w) => w.getURL().startsWith('eve-host://'));
      console.error(`host-smoke: pages ${webContents.getAllWebContents().map((w) => w.getURL().slice(0, 60)).join(' | ')}`);
      if (sh) console.error(`host-smoke: window text ${JSON.stringify(String(await sh.executeJavaScript('document.body.innerText')).slice(0, 400))}`);
    } catch { /* the diagnosis is best effort */ }
    end(1);
  });

  async function run() {
    createRequire(import.meta.url)(hostMain); // the real host: a plain start of the test build (no --test= mode)
    const until = async (what, ms, f) => { const t = Date.now() + ms; for (;;) { try { const v = await f(); if (v) return v; } catch { /* not yet */ } if (Date.now() > t) throw new Error(`${what} did not happen within ${ms} ms`); await sleep(100); } };
    const shell = () => webContents.getAllWebContents().find((w) => w.getURL().startsWith('eve-host://'));
    const plugin = () => webContents.getAllWebContents().find((w) => w.getURL().startsWith(`eve-plugin://${ID}/`));
    const inShell = (code) => shell().executeJavaScript(code);
    // The permission prompt: scroll its list to the end (the allow buttons stay disabled until then), press Allow (not "Allow for selected characters only").
    await until('the permission prompt', 40_000, () => inShell(`!!document.querySelector('.dlg-l') && /ASSETS/i.test(document.body.innerText)`));
    // Press End on the list until the gate opens (the button loses its `dis` class), click Allow; repeat until the dialog is gone (a click while the dialog is still settling is lost).
    await sleep(1500);
    await until('the prompt to close', 20_000, () => inShell(`(() => {
      const l = document.querySelector('.dlg-l');
      if (!l) return true;
      l.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      const b = [...document.querySelectorAll('.dlg-f .btn')].find((b) => /^allow$/i.test(b.textContent.trim()));
      if (b && !b.classList.contains('dis')) b.click();
      return false; })()`));
    await until('the plugin page', 20_000, () => plugin() !== undefined);
    check('host-accepts', plugin() !== undefined, 'the prompt was answered and the eve-plugin page exists');
    await until('the rail item', 10_000, () => inShell(`(() => { const r = document.querySelector('.rail .ri[data-id="${ID}"]'); if (!r) return false; r.click(); return true; })()`));
    await sleep(2500);
    const p = plugin();
    const ev = async (code, gesture = false) => { try { return await p.executeJavaScript(code, gesture); } catch (e) { return `THROW ${String(e).slice(0, 200)}`; } };
    await until('the page text', 15_000, async () => String(await ev('document.body.innerText')).length > 20);

    const caps = JSON.parse(await ev(`window.eveCyno.host.capabilities().then((c) => JSON.stringify(c), (e) => JSON.stringify({ error: e.code }))`));
    const hasDb = await ev(`typeof window.eveCyno.db === 'object'`);
    check('db-granted', caps?.features?.db === true && hasDb === true, `api ${caps?.api} features.db=${caps?.features?.db} eveCyno.db=${hasDb}`);

    const dbFile = join(profile, 'electron', 'plugins', ID, 'db', 'main.sqlite');
    const tables = ['asset', 'asset_stage', 'evecyno_meta', 'sync_state', 'ui_state', 'price', 'owner_ref'];
    await until('the database file', 15_000, () => existsSync(dbFile));
    const bytes = readFileSync(dbFile).toString('latin1') + (existsSync(`${dbFile}-wal`) ? readFileSync(`${dbFile}-wal`).toString('latin1') : '');
    const missing = tables.filter((t) => !bytes.includes(`CREATE TABLE ${t} (`));
    check('db-migrated', missing.length === 0, missing.length ? `missing ${missing.join(',')}` : `${tables.length} schema tables found in main.sqlite (${readdirSync(dirname(dbFile)).join(', ')})`);

    const text = String(await ev('document.body.innerText'));
    const s42 = /cannot run here|lacks the database/i.test(text);
    const state = await ev(`document.getElementById('as-welcome-t') ? 'S01' : document.querySelector('.as-intro') ? 'S02' : 'other'`);
    check('page-state', !s42 && (state === 'S01' || state === 'S02'), `${state}: ${text.replace(/\s+/g, ' ').slice(0, 120)}`);

    // A module Worker under the real CSP and permission handler. `init` with empty packs: the Worker answers ready or error, either one means it loaded and ran.
    const wk = await ev(`new Promise((res) => { try { const w = new Worker(new URL('worker/worker.js', location.href), { type: 'module' }); w.onerror = (e) => res('error-event ' + (e.message || '')); w.onmessage = (e) => { res('answered ' + (e.data && e.data.type)); w.terminate(); }; w.postMessage({ type: 'init', types: new ArrayBuffer(0), universe: new ArrayBuffer(0), timeZone: 'UTC', timeBasis: 'utc', now: Date.now() }); setTimeout(() => res('silent'), 4000); } catch (e) { res('throw ' + e.name + ' ' + e.message); } })`);
    check('worker', String(wk).startsWith('answered'), wk);

    // Observed only (nothing here is fixed): the clipboard and a save without a gesture.
    p.focus(); await sleep(300);
    say('clipboard', 'INFO', await ev(`navigator.clipboard ? navigator.clipboard.writeText('x').then(() => 'writeText ok', (e) => 'writeText rejected: ' + e.name + ' ' + e.message) : 'no navigator.clipboard'`, true));
    say('files-no-gesture', 'INFO', await ev(`window.eveCyno.files.saveText({ suggestedName: 'a.txt', text: 'x', extensions: ['txt'] }).then((r) => 'ok ' + JSON.stringify(r), (e) => 'rejected ' + e.code)`));

    // The command from the host's palette, then a click in the plugin page (a gesture for the save dialog).
    await inShell(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
    await until('the palette', 5_000, () => inShell(`!!document.querySelector('input[aria-label="Search or run"]')`));
    await inShell(`(() => { const i = document.querySelector('input[aria-label="Search or run"]'); i.value = 'save sync report'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until('the command row', 5_000, () => inShell(`[...document.querySelectorAll('.pr')].some((r) => /save sync report/i.test(r.textContent))`));
    await inShell(`document.querySelector('input[aria-label="Search or run"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await sleep(1500);
    p.focus();
    p.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
    p.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
    await until('the report file', 10_000, () => existsSync(saved)).catch(() => undefined);
    const report = existsSync(saved) ? readFileSync(saved, 'utf8') : '';
    check('sync-report', dialogCalls === 1 && report.startsWith('Assets sync report (Q20)'), `dialog calls ${dialogCalls}, ${report.length} bytes`);

    await new Promise((r) => { const t = setTimeout(r, 2000); p.once('paint', () => { clearTimeout(t); r(); }); p.invalidate(); });
    const png = (await p.capturePage()).toPNG();
    const shot = join(screens, 'host-smoke-plugin.png');
    writeFileSync(shot, png);
    say('screenshot', png.length > 1000 ? 'INFO' : 'FAIL', `${shot} (${png.length} bytes)`);
    check('console', problems.length === 0, problems.join(' | '));

    clearTimeout(killer);
    console.log(failed === 0 ? 'host-smoke: PASS' : `host-smoke: FAIL (${failed})`);
    end(failed === 0 ? 0 : 1);
  }
}
