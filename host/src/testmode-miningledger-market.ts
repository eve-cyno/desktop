// --test=miningledger-market: the Mining Ledger as an extended plugin, installed, updated and uninstalled through the Marketplace pages of the
// real main window. The plugin roots hold no copy of dev.evecyno.miningledger (the mode passes its own `dirs`: an empty folder and the installed folder), so the id is not a
// bundled one, as it will not be once the bundle is removed. The fake release server (test/fake-release/server.mjs, heads signed with the TEST index key) serves a head
// whose catalog lists the REAL archive: plugins/miningledger/scripts/build.mjs (test.sh runs it first) and archive.mjs build it, entry.mjs prints its SHA-256 and size and writes the
// version block, and the listing below is made from that block and the built plugin.json (url pointed at the fake server, `firstParty`). The profile is 0.1.0-shaped: the grant
// record the bundled 0.1.0 copy wrote (five grants) and the storage the ledger writes (names, baselineT, basis, prices).
// Test-build difference (main.ts), named once here: in a test build the id counts as a fixture (plugins.ts isFixture, `dev.evecyno.*`: the page also gets the `test` namespace)
// and as built-in for installedPluginRules and aiBuiltIn (main.ts: `TEST_BUILD && id.startsWith('dev.evecyno.')`). The Marketplace, the installer and the prompt use
// isBuiltInPlugin (a root other than the installed one holds the id), which is false here; none of the three differences changes the steps below.
// Checks run in order; `PASS name` / `FAIL name` lines, the run fails on any FAIL. No line names a path or a pilot name.
//   ML-mk-card        the Marketplace card: Mining Ledger, EVE-Cyno, no Built in badge, an Install button (shot: card)
//   ML-mk-page        the listing's page: the same, Install (shot: page)
//   ML-mk-prompt      the install prompt: by EVE-Cyno, signed, Source EVE-Cyno Marketplace, the four rows the manifest's five permissions draw (characters, network, game events,
//                     files; the 1 MB storage quota has no row), no reset row (shots: prompt, compact)
//   ML-mk-allow       Allow: installed at the built version, the plugin reaches ready, the grant is rewritten, the stored names, baseline and basis are as the 0.1.0 profile left them
//                     and the page's own storage read returns the stored names
//   ML-mk-popout      the prompt in the plugin's pop-out window, drawn from the same view (shot: popout)
//   ML-mk-update      a served next patch version, the same permissions: Update on the page, no prompt, the plugin restarts at the new version, storage kept
//   ML-mk-uninstall   Uninstall from the page, Uninstall in the question: the data folder, the installed folder, the install record and the grant record are gone
//   ML-mk-reset       a second 0.1.0 profile with `network` revoked: the prompt carries the reset row (shot: prompt-reset); Deny wipes nothing and installs nothing
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { done, mkTemp } from './testmodes';
import { startFake, type Fake } from './testmode-updater';
import type { StartProduct } from './testmode-tray';
import { booted, clearUninstallRecords, clearWindowSpots, loaded, page, reporter, until } from './testmode-ui';
import { revokeGrant } from './grants';
import type { GrantRecord } from './grants';
import { parseManifest } from './manifest';
import { installRecordsFile } from './market/wire';
import { TEST_BUILD } from './buildinfo';
import { updaterStateDir } from './updater/wire';
import type { PromptView } from '../shared/hostui';

const ID = 'dev.evecyno.miningledger';
const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
const DAY = 86_400_000;
type Obj = Record<string, unknown>;

// What the bundled 0.1.0 copy's first Allow stored, and the keys the ledger's store.ts writes (as selftest-miningledger-manifest.ts ML-move-* keeps them).
const GRANTED_010 = {
  characters: 'all', selected: [], esi: [], logs: [], clipboard: [], network: ['https://data.eve-cyno.dev'], gameEvents: ['mining'],
  flags: { overlays: false, hotkeys: false, windowThumbnails: false, windows: false, notifications: false, ai: false, account: false, files: true, fit: false, localNetwork: false },
  storageMB: 1, databaseMB: 0, services: {},
};
const REC_010 = { pluginId: ID, version: '0.1.0', granted: GRANTED_010, decidedAt: '2026-11-12T09:00:00.000Z', provides: false, background: false } as unknown as GrantRecord;
const STORE_010: Obj = {
  names: { 'c:1': 'Miner One', 'c:2': 'Miner Two' }, baselineT: 1762938000000, basis: 'jita',
  prices: { v: 1, fetchedAt: 1762938000000, asOf: 1762934400000, average: [[1230, 12.5], [1228, 18.25]], jita: [[1230, 13.1]], fallback: [1228], unresolved: [] },
};

type Built = { dir: string; json: Obj; version: string; file: string; buf: Buffer; block: Obj };

/** The plugin's own scripts, run on Electron's Node (ELECTRON_RUN_AS_NODE), as the selftest runs them on node. Their output is not shown: a tsc error names a path. */
function node(script: string, args: string[]): string {
  const r = cp.spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  if (r.status !== 0) throw new Error(`${path.basename(script)} exited ${String(r.status)}`);
  return r.stdout;
}

export async function runMiningLedgerMarketTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const ck = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 420_000);
  let fake: Fake | null = null;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP miningledger-market: the fake release server is not here (a packaged run)'); clearTimeout(timer); done(true); return; }
    const PLUGIN = path.resolve(__dirname, '..', '..', 'plugins', 'miningledger');
    const dist = path.join(PLUGIN, 'dist', ID);
    if (!fs.existsSync(path.join(dist, 'plugin.json'))) throw new Error('plugin not built (node plugins/miningledger/scripts/build.mjs)');

    // ---- the real archives and their entry blocks (archive.mjs, entry.mjs) ----------------------------------------------------------------------------------
    const work = mkTemp('evecyno-mlmarket-');
    const archives = path.join(work, 'archives'), entryFile = path.join(work, 'entry.json');
    fs.mkdirSync(archives, { recursive: true });
    const base = JSON.parse(fs.readFileSync(path.join(dist, 'plugin.json'), 'utf8')) as Obj;
    const V0 = String(base.version);
    const bump = (v: string): string => { const [a, b, c] = v.split('.').map(Number); return `${a}.${b}.${c + 1}`; };
    const V1 = bump(V0);
    fs.writeFileSync(entryFile, J({ id: ID, type: 'plugin', name: base.name, author: base.author, versions: [] }));
    const build = (dir: string, version: string, changes: string): Built => {
      node(path.join(PLUGIN, 'scripts', 'archive.mjs'), ['--src', dir, '--out', archives]);
      node(path.join(PLUGIN, 'scripts', 'entry.mjs'), ['--src', dir, '--out', archives, '--entry', entryFile, '--url-prefix', 'https://example.invalid/archives', '--released', '2026-11-20', '--changes', changes]);
      const file = `${ID}-${version}.zip`;
      const block = (JSON.parse(fs.readFileSync(entryFile, 'utf8')) as { versions: Obj[] }).versions[0];
      return { dir, json: JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as Obj, version, file, buf: fs.readFileSync(path.join(archives, file)), block };
    };
    const b0 = build(dist, V0, 'The first Marketplace build.');
    const dir1 = path.join(work, 'v1', ID);
    fs.cpSync(dist, dir1, { recursive: true });
    fs.writeFileSync(path.join(dir1, 'plugin.json'), J({ ...base, version: V1 }, null, 2));
    const b1 = build(dir1, V1, 'A patch build with the same permissions.');
    const sha = (b: Built): string => String(b.block.sha256);

    fake = await startFake();
    const f = fake;
    const listingOf = (bs: Built[]): Obj => ({
      id: ID, type: 'plugin', name: base.name, author: base.author, firstParty: true, summary: base.description, description: '', categories: ['industry'], source: null,
      versions: bs.map(b => ({ version: b.version, released: String(b.block.released), changes: String(b.block.changes), archive: { url: `${f.base}/v1/archives/${b.file}`, sha256: sha(b), size: Number(b.block.size) },
        engines: b.block.engines, permissions: b.block.permissions })),
    });
    let gen = Date.now() - 3_600_000;
    const publish = async (bs: Built[]): Promise<void> => {
      gen += 1000;
      const generated = stamp(gen);
      const listing = listingOf(bs);
      await f.control({ index: {
        head: { schema: 1, generated, expires: stamp(Date.now() + 60 * DAY) }, catalog: { schema: 1, generated, plugins: [listing], revoked: [] },
        archives: Object.fromEntries(bs.map(b => [b.file, { data: b.buf.toString('base64') }])),
      } });
      await f.clear();
    };
    await publish([b0]);

    // ---- the 0.1.0-shaped profile: a grant record and the ledger's storage; no copy of the plugin anywhere --------------------------------------------------
    const userData = app.getPath('userData');
    const dataDir = path.join(userData, 'plugins', ID), storageFile = path.join(dataDir, 'storage.json');
    const installedDir = path.join(userData, 'plugins', 'installed');
    const grantsFile = path.join(userData, 'grants.json');
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(path.join(installedDir, ID), { recursive: true, force: true });
    fs.rmSync(path.join(userData, 'plugins', 'staging'), { recursive: true, force: true });
    fs.rmSync(installRecordsFile(userData), { force: true });
    fs.mkdirSync(installedDir, { recursive: true });
    const seedStorage = (): void => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(storageFile, J(STORE_010)); };
    {
      let g: { version: number; plugins: Obj } = { version: 1, plugins: {} };
      try { g = JSON.parse(fs.readFileSync(grantsFile, 'utf8')) as typeof g; } catch { /* no grants yet */ }
      g.plugins[ID] = REC_010;
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(grantsFile, J(g));
    }
    seedStorage();
    clearWindowSpots();
    clearUninstallRecords();
    const updatesFile = path.join(updaterStateDir(userData, TEST_BUILD), 'updates.json');
    fs.rmSync(updatesFile, { force: true }); // "Check for updates" on (the default): the product's client asks the fake index
    process.env.EVECYNO_TEST_INDEX_URL = `${f.base}/v1/index.json`;
    process.env.EVECYNO_TEST_DATAAPI_BASE = f.base; // the plugin's price fetch (once installed) reaches the fake server on 127.0.0.1, never the real data host

    const emptyRoot = mkTemp('evecyno-mlmarket-roots-'); // the plugin roots hold no copy of the id
    const h = await start({ hidden: false, dirs: [emptyRoot, installedDir], installedDir, openExternal: async () => undefined });
    const q = <T>(js: string) => page<T>(h, js);
    const gq = <T>(js: string): Promise<T> => { const w = h.mainWindow.hostView()?.webContents; return w ? w.executeJavaScript(js, true) as Promise<T> : Promise.reject(new Error('no host page')); };
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const click0 = (sel: string, nth = 0) => q<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const clickG = (sel: string, nth = 0) => gq<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const hostCall = <T>(m: string, p: unknown = {}) => q<{ ok: boolean; v: T; code?: string }>(`window.evecyno.call(${J(m)}, ${J(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    const cardJs = `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === 'Mining Ledger')`;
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
    const backToList = async (): Promise<boolean> => { await click0('.pg .crumb span'); return until(5_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0); };
    const viewOf = async () => (await hostCall<{ cards: { id: string; installed: string | null; update: string | null; builtIn: boolean; firstParty: boolean }[] }>('market.view')).v.cards.find(c => c.id === ID);
    const shots = path.resolve(__dirname, '..', '..', 'tmp', 'miningledger-market-shots');
    fs.rmSync(shots, { recursive: true, force: true });
    fs.mkdirSync(shots, { recursive: true });
    const shot = async (name: string, wc = h.mainWindow.hostView()?.webContents): Promise<void> => {
      await sleep(350);
      const img = await wc?.capturePage();
      if (!img) return;
      const s = img.getSize();
      fs.writeFileSync(path.join(shots, `${name}-${s.width}x${s.height}.png`), img.toPNG());
    };
    const rowsOf = () => q<{ b: string; reset: boolean }[]>(`[...document.querySelectorAll('.scrim .dlg .req')].map(r => ({ b: r.querySelector('b').textContent, reset: r.hasAttribute('data-reset') }))`);
    const storageNow = (): Obj | null => { try { return JSON.parse(fs.readFileSync(storageFile, 'utf8')) as Obj; } catch { return null; } };
    const kept = (): boolean => { const s = storageNow(); return s !== null && J(s.names) === J(STORE_010.names) && s.baselineT === STORE_010.baselineT && s.basis === STORE_010.basis && 'prices' in s; };

    ck('ML-mk-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await sizeTo(1280, 800);
    ck('ML-mk-not-builtin-root', h.host.registry.state(ID) === undefined && !fs.existsSync(path.join(installedDir, ID)) && !fs.existsSync(path.join(emptyRoot, ID)));
    ck('ML-mk-gate', await until(15_000, async () => { await hostCall('market.check'); return (await hostCall<{ gate: string }>('market.view')).v?.gate === 'open'; }), J((await hostCall<{ gate: string }>('market.view')).v?.gate));

    // ---- the card and the page ---------------------------------------------------------------------------------------------------------------------------
    {
      const opened1 = await openMarket();
      const v = await viewOf();
      const btn = await cardQ<string>(`c.querySelector('.ft .btn')?.textContent.trim() ?? ''`);
      const tag = await cardQ<string>(`c.querySelector('.ft .tag')?.textContent.trim() ?? ''`);
      const author = await cardQ<string>(`c.querySelector('.by')?.textContent.trim() ?? c.textContent`);
      ck('ML-mk-card', opened1 && !!v && !v.builtIn && v.firstParty && v.installed === null && btn === 'Install' && tag !== 'Built in' && /EVE-Cyno/.test(author), J({ v, btn, tag, author: author.slice(0, 80) }));
      await shot('card');
      const onPage = await openPage();
      const pageBtn = await text1(`${BOX} .btn.lg.p`), pageTag = await text1(`${BOX} .tag`);
      ck('ML-mk-page', onPage && pageBtn === 'Install' && pageTag !== 'Built in' && (await text1('.pg h1')) === 'Mining Ledger', J({ pageBtn, pageTag }));
      await shot('page');
    }

    // ---- the install prompt -----------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300); // no user activation is left from the clicks above
    ck('ML-mk-prompt-start', await clickG(`${BOX} .btn.lg.p`) && await promptShown());
    const view: PromptView | undefined = h.prompts.current()?.item;
    {
      const rows = await rowsOf();
      const sub = await text1('.dlg .pbox .sub');
      const src = await q<string>(`document.querySelector('.dlg .sum[data-src]')?.textContent ?? ''`);
      const kinds = (view?.lines ?? []).map(l => l.kind).sort();
      ck('ML-mk-prompt', !!view && view.kind === 'install' && view.source === 'market' && view.sourceKind === 'official' && view.author === 'EVE-Cyno' && view.previousVersion === undefined
        && J(kinds) === J(['characters', 'files', 'gameEvents', 'network']) && rows.length === 4 && !rows.some(r => r.reset) && !view.lines.some(l => l.kind === 'reset')
        && /EVE-Cyno/.test(sub) && sub.endsWith('signed') && /EVE-Cyno Marketplace/.test(src), J({ kinds, rows, sub, src, kind: view?.kind, source: view?.source, sourceKind: view?.sourceKind }));
      await shot('prompt');
      await sizeTo(960, 640);
      await sleep(700);
      const cmp = await q<boolean>(`!!document.querySelector('.scrim .dlg.cmp')`);
      ck('ML-mk-prompt-compact', cmp && (await rowsOf()).length === 4);
      await shot('prompt-compact');
      await sizeTo(1280, 800);
      await sleep(700);
    }
    ck('ML-mk-allow-click', await dlgClick('Allow') && await until(20_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed · v${V0}`), await text1(`${BOX} .inst-r`));
    ck('ML-mk-allow', await until(30_000, () => h.host.isReady(ID)) && (await viewOf())?.installed === V0 && h.host.grants.get(ID)?.version === V0 && kept()
      && fs.existsSync(path.join(installedDir, ID, 'plugin.json')) && await quiet(), J({ v: await viewOf(), grant: h.host.grants.get(ID)?.version, storage: storageNow() && Object.keys(storageNow()!), ready: h.host.isReady(ID) }));
    {
      let names: unknown = null;
      try { names = await h.host.evalIn(ID, `eveCyno.storage.get({ key: 'names' })`); } catch (e) { names = String((e as Error).message ?? e); }
      ck('ML-mk-allow-names', J(names) === J(STORE_010.names), J(names));
    }

    // ---- the prompt in the plugin's pop-out window -----------------------------------------------------------------------------------------------------------
    {
      void h.popouts.open(ID);
      const popUp = (): boolean => { const w = h.popouts.hostView(ID)?.webContents; return !!w && !w.isLoading() && w.getURL().startsWith('eve-host://app/popout.html'); };
      const up = await until(10_000, () => h.popouts.isOpen(ID)) && await until(10_000, popUp);
      const pw = h.popouts.hostView(ID)?.webContents;
      const pop = <T>(js: string): Promise<T> => pw ? pw.executeJavaScript(js) as Promise<T> : Promise.reject(new Error('no pop-out page'));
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
      ck('ML-mk-popout', up && shown && rows.length === 5, J({ up, shown, rows }));
      await shot('prompt-popout', pw);
      h.prompts.answer(pv.id, { decision: 'deny' });
      await answer.catch(() => undefined);
      await quiet();
      h.main()?.show();
      h.popouts.window(ID)?.close();
      await until(5_000, () => !h.popouts.isOpen(ID));
      await sizeTo(1280, 800);
    }

    // ---- the update ---------------------------------------------------------------------------------------------------------------------------------------
    await publish([b1, b0]);
    await hostCall('market.check');
    ck('ML-mk-update-offer', await until(10_000, async () => (await viewOf())?.update === V1) && await until(8_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed ${V0} · Update to ${V1}`), `${await text1(`${BOX} .inst-r`)} ${J(await viewOf())}`);
    let promptSeen = false;
    const watch = setInterval(() => { if (h.prompts.current() !== null) promptSeen = true; }, 25);
    ck('ML-mk-update-click', await texts(`${BOX} .inst-b .btn`).then(t => J(t) === J(['Update', 'Open', 'Uninstall'])) && await clickG(`${BOX} .inst-b .btn`, 0)
      && await until(30_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed · v${V1}`), await text1(`${BOX} .inst-r`));
    ck('ML-mk-update', await until(30_000, () => h.host.isReady(ID)) && (await viewOf())?.installed === V1 && h.host.registry.manifestOf(ID)?.version === V1 && !promptSeen && kept()
      && h.host.grants.get(ID)?.version === V1, J({ v: await viewOf(), manifest: h.host.registry.manifestOf(ID)?.version, promptSeen, grant: h.host.grants.get(ID)?.version }));
    clearInterval(watch);

    // ---- the uninstall -------------------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300);
    ck('ML-mk-uninstall-asks', await clickG(`${BOX} .inst-b .btn`, 1) && await until(8_000, async () => (await route()) === 'settings:plugins' && (await text1('.scrim .dlg h2')) === 'Uninstall Mining Ledger?'), `${await route()} ${await text1('.scrim .dlg h2')}`);
    await sleep(700);
    ck('ML-mk-uninstall', await dlgClick('Uninstall') && await until(30_000, async () => !fs.existsSync(dataDir) && !fs.existsSync(path.join(installedDir, ID)) && h.host.grants.get(ID) === undefined && h.host.registry.state(ID) === undefined),
      J({ data: fs.existsSync(dataDir), installed: fs.existsSync(path.join(installedDir, ID)), grant: h.host.grants.get(ID) !== undefined, state: h.host.registry.state(ID) }));
    ck('ML-mk-uninstall-records', await until(10_000, () => { try { return !fs.readFileSync(installRecordsFile(userData), 'utf8').includes(ID); } catch { return true; } }) && await quiet());

    // ---- a second 0.1.0 profile: `network` revoked (Settings > Privacy), so the install announces the reset ---------------------------------------------------
    {
      const m010 = parseManifest({ ...base, version: '0.1.0' });
      h.host.grants.set(REC_010);
      await revokeGrant(h.host.grants, m010, 'network');
      seedStorage();
      const before = fs.readFileSync(storageFile);
      const g0 = h.host.grants.get(ID);
      ck('ML-mk-reset-profile', g0?.version === '0.1.0' && g0.granted.network.length === 0 && J(g0.revoked) === J(['network']), J(g0?.revoked));
      await hostCall('market.check');
      ck('ML-mk-reset-page', await openMarket() && await openPage() && (await text1(`${BOX} .btn.lg.p`)) === 'Install');
      await sleep(5_300);
      ck('ML-mk-reset-start', await clickG(`${BOX} .btn.lg.p`) && await promptShown());
      const rv = h.prompts.current()?.item;
      const rows = await rowsOf();
      ck('ML-mk-reset', !!rv && rv.kind === 'install' && rv.lines[0]?.kind === 'reset' && rows.filter(r => r.reset).length === 1 && rows.length === 5, J({ kinds: rv?.lines.map(l => l.kind), rows }));
      await shot('prompt-reset');
      ck('ML-mk-reset-deny', await dlgClick('Deny') && await quiet() && fs.readFileSync(storageFile).equals(before) && !fs.existsSync(path.join(installedDir, ID)) && h.host.registry.state(ID) === undefined,
        J({ storageSame: fs.readFileSync(storageFile).equals(before), installed: fs.existsSync(path.join(installedDir, ID)) }));
      await backToList();
    }
  } catch (e) {
    console.log(`FAIL ML-mode ${String((e as Error)?.stack ?? e).slice(0, 600)}`);
    failed.push('ML-mode');
  } finally {
    fake?.stop();
    try { fs.rmSync(path.join(updaterStateDir(app.getPath('userData'), TEST_BUILD), 'updates.json'), { force: true }); } catch { /* the profile is a throwaway */ }
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.join(' | '));
}
