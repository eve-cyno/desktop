// --test=ui-market-sources (test builds only): a private plugin source end to end in the real main window, against the fake release server's second source
// (test/fake-release/server.mjs, /src/fix/..., signed with a throwaway key the server makes in the run; the Add dialog is given its public line). A fixture plugin is listed by that
// source only; the page is the real renderer and the product's own wiring (MarketSources, SourcePlugins, the installer, the prompt queue) does the rest. The scenario:
//  add (an address the host refuses, an address that does not answer, a key that does not verify, then the good one) > browse with the source line > install with "Source: <name>"
//  on the prompt > update > revoked by that source > lifted > remove (the plugin is off, "Source removed") > add again (restored) > a damaged sources.json (set aside, plugin off,
//  adding the source again restores it).
// The damaged file is read again by the running store (its read-once state reset, as a start does): a second product start inside one Electron run is not possible. The cold
// start itself is covered by selftest-market-sources (SRC-store-corrupt-*). Screenshots of every state land in tmp/ui-src-shots (e2e-*). No name, id or key of the user's is
// printed or kept: every key, name and address here is made in the run.
import { app } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { done } from './testmodes';
import { TEST_BUILD } from './buildinfo';
import { startFake, type Fake } from './testmode-updater';
import { pluginArchive } from './testmode-market';
import { clearWindowSpots, click, clickArmedG, clickG, loaded, page, pageG, reporter, until, booted } from './testmode-ui';
import { updaterStateDir } from './updater/wire';
import { marketDir } from './market/wire';
import { sourcesFile } from './market/sources';
import type { StartProduct } from './testmode-tray';
import type { MarketUpdateResult, MarketView, PluginRow, PluginUpdatesView, SourceCheckResult, SourcesView } from '../shared/hostui';
import * as crypto from 'node:crypto';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');

export async function runUiMarketSourcesTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const ck = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  let f: Fake | null = null;
  let cleanup: (() => Promise<void>) | null = null;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP ui-market-sources: the fake release server is not here (a packaged run)'); clearTimeout(timer); done(true); return; }
    clearWindowSpots();
    f = await startFake();
    const fake = f;
    const run = Date.now().toString(36);
    const ID = `dev.evecyno.test.msrc${run}`;
    const NAME = 'Fixture Source Plugin';
    const GROUP = 'Fixture Group';
    const NOTIFY = { notifications: true };
    const archives: Record<string, Buffer> = {
      'fix-1.0.0.zip': pluginArchive(ID, NAME, 'Fixture Authors', '1.0.0', NOTIFY),
      'fix-1.1.0.zip': pluginArchive(ID, NAME, 'Fixture Authors', '1.1.0', NOTIFY),
    };
    const SRC = `${fake.base}/src/fix/`;
    const INDEX_URL = `${SRC}index.json`;
    const KEY = await fake.sourceKey('fix');
    const OTHER_KEY = await fake.sourceKey('fix-other');
    const base = Math.floor((Date.now() - 3 * 3_600_000) / 1000) * 1000;
    let genN = 0;
    let listV: string[] = ['1.0.0'];
    let revoked = false;
    const scenario = (): unknown => {
      const generated = stamp(base + ++genN * 1000);
      const expires = stamp(Date.parse(generated) + 60 * 86_400_000);
      const files: Record<string, { data: string }> = {};
      for (const [n, b] of Object.entries(archives)) files[n] = { data: b.toString('base64') };
      const versions = listV.map(v => ({ version: v, released: '2026-11-18', changes: `Version ${v}.`, archive: { url: `${SRC}archives/fix-${v}.zip`, sha256: sha(archives[`fix-${v}.zip`]), size: archives[`fix-${v}.zip`].length }, engines: '^1.0.0', permissions: NOTIFY }));
      const plugin = { id: ID, type: 'plugin', name: NAME, author: 'Fixture Authors', summary: 'A fixture plugin of a private test source.', description: 'A fixture plugin of a private test source.', categories: ['tools'], source: null, versions };
      return {
        index: { head: { schema: 1, generated, expires }, catalog: { schema: 1, generated, plugins: [], revoked: [] } }, // the official index: empty
        sources: { fix: { head: { schema: 1, generated, expires }, catalog: { schema: 1, generated, plugins: [plugin], revoked: revoked ? [{ id: ID, versions: '*', reason: 'The group pulled this fixture.', date: '2026-11-19' }] : [] }, archives: files } },
      };
    };

    const userData = app.getPath('userData');
    const installedDir = path.join(userData, 'plugins', 'installed');
    fs.mkdirSync(installedDir, { recursive: true });
    process.env.EVECYNO_TEST_INDEX_URL = `${fake.base}/v1/index.json`;
    const updatesFile = path.join(updaterStateDir(userData, TEST_BUILD), 'updates.json');
    fs.mkdirSync(path.dirname(updatesFile), { recursive: true });
    fs.rmSync(updatesFile, { force: true });
    // the profile outlives a run: no source of an earlier one
    try { fs.rmSync(sourcesFile(userData), { force: true }); for (const n of fs.readdirSync(marketDir(userData))) if (n.startsWith('sources.json.corrupt-')) fs.rmSync(path.join(marketDir(userData), n), { force: true }); } catch { /* none */ }
    await fake.control(scenario());
    await fake.clear();

    const h = await start({ hidden: false, dirs: [], installedDir, openExternal: async () => {} });
    const q = <T>(js: string) => page<T>(h, js);
    const gq = <T>(js: string) => pageG<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const wait = (fn: () => Promise<boolean> | boolean, ms = 8_000) => until(ms, fn);
    const call = <T>(m: string, p: unknown = {}) => q<T>(`window.evecyno.call(${J(m)}, ${J(p)})`);
    const callG = <T>(m: string, p: unknown = {}) => gq<T>(`window.evecyno.call(${J(m)}, ${J(p)})`);
    const out = path.join(__dirname, '..', '..', 'tmp', 'ui-src-shots');
    fs.mkdirSync(out, { recursive: true });
    const shot = async (name: string): Promise<void> => {
      await sleep(450);
      const img = await h.mainWindow.hostView()!.webContents.capturePage();
      const s = img.getSize();
      fs.writeFileSync(path.join(out, `e2e-${name}-${s.width}x${s.height}.png`), img.toPNG());
    };
    const setInput = (sel: string, nth: number, v: string) => q<boolean>(`(() => { const i = document.querySelectorAll(${J(sel)})[${nth}]; if (!i) return false; i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const dlg = '.scrim .dlg';
    const rowOf = async (): Promise<PluginRow | undefined> => (await call<PluginRow[]>('plugins.list')).find(r => r.id === ID);
    const sourcesView = () => call<SourcesView>('market.sources.list');
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    // "Check now" of a source sends nothing within 30 s of a check that ended well (MANUAL_CHECK_MIN_MS): the run asks the same MarketSources for the check itself
    const recheck = (sourceId: string): Promise<void> => (h.sourcePlugins as unknown as { d: { sources: { checkNow(id: string): Promise<void> } } }).d.sources.checkNow(sourceId);
    // the dialog's own checks, counted when their answer is out, so that a failure line of an earlier check is never taken for the new one
    const handlers = (h.server as unknown as { handlers: Map<string, (p: unknown, w: number, s: number, meta: { gesture: boolean }) => unknown> }).handlers;
    let checksDone = 0;
    { const real = handlers.get('market.sources.check')!; handlers.set('market.sources.check', async (p, w, s, meta) => { try { return await real(p, w, s, meta); } finally { checksDone++; } }); }

    cleanup = async (): Promise<void> => {
      try { await call('plugins.uninstall', { id: ID }); } catch { /* not installed */ }
      for (const x of h.sourceStore.list()) { try { h.sourcePlugins.remove(x.id); } catch { /* gone */ } }
    };
    // an earlier run's sources are gone from the store (the file was removed above); a source the store still held would only count against the limit
    ck('MSRC-load', await wait(() => loaded(h), 15_000) && await wait(() => booted(h), 10_000));
    h.main()!.setBounds({ x: 100, y: 100, width: 1280, height: 900 });
    await sleep(500);

    // ---- Settings > Plugins: the slab, then the Add dialog -------------------------------------------------------------------------------------------------------
    const openPlugins = async (): Promise<boolean> => (await click(h, '.rail .ri.host[title="Settings"]')) && (await wait(() => exists('.snav .si[data-page="plugins"]')))
      && (await click(h, '.snav .si[data-page="plugins"]')) && (await wait(() => exists('#plugin-sources .tbl')));
    const addBtn = '#plugin-sources > div > .btn';
    const openAdd = async (): Promise<boolean> => (await clickG(h, addBtn)) && await wait(() => exists(`${dlg} input[data-repo-only]`));
    const closeDlg = async (): Promise<boolean> => (await clickG(h, `${dlg} .dlg-f .btn`)) && await wait(async () => !(await exists(dlg)));
    const fill = async (name: string, url: string, key: string): Promise<boolean> =>
      (await setInput(`${dlg} input`, 0, name)) && (await setInput(`${dlg} input`, 1, url)) && (await setInput(`${dlg} input`, 2, key)) && await wait(async () => !(await exists(`${dlg} .dlg-f .btn.g.dis`)));
    /** Presses "Check the source" and waits until the dialog shows an outcome: the refusals, the failure line or the result slab. */
    const checkIt = async (): Promise<'err' | 'fail' | 'ok' | 'timeout'> => {
      const n = checksDone;
      if (!(await clickG(h, `${dlg} .dlg-f .btn.g`))) return 'timeout';
      await wait(() => checksDone > n, 15_000);
      await sleep(250);
      let r: 'err' | 'fail' | 'ok' | 'timeout' = 'timeout';
      await wait(async () => { r = (await exists(`${dlg} .err`)) ? 'err' : (await exists(`${dlg} .stl.ok`)) ? 'ok' : (await exists(`${dlg} .stl`)) ? 'fail' : 'timeout'; return r !== 'timeout'; }, 15_000);
      return r;
    };
    ck('MSRC-slab', await openPlugins() && (await text1('#plugin-sources h4')) === 'Plugin sources' && (await sourcesView()).sources.length === 0);
    await shot('01-slab-empty');

    // bad URL, refused by the host before anything is fetched: its line is the host's
    const refused = { name: GROUP, indexUrl: `${SRC}list.json`, keys: [KEY] };
    const refusedSays = await call<SourceCheckResult>('market.sources.check', refused);
    ck('MSRC-add-bad-url-refused', await openAdd() && await fill(refused.name, refused.indexUrl, KEY) && (await checkIt()) === 'err' && 'refusals' in refusedSays
      && J(await texts(`${dlg} .err`)) === J(refusedSays.refusals.map(r => r.text)), J(await texts(`${dlg} .err`)));
    await shot('02-add-bad-url-refused');
    // bad URL that is well formed but nothing answers there: the failure line ("unreachable")
    const nowhere = `${fake.base}/src/nowhere/index.json`;
    const nowhereSays = await call<SourceCheckResult>('market.sources.check', { name: GROUP, indexUrl: nowhere, keys: [KEY] });
    ck('MSRC-add-bad-url-unreachable', await fill(GROUP, nowhere, KEY) && (await checkIt()) === 'fail' && 'text' in nowhereSays && (await text1(`${dlg} .stl span`)) === nowhereSays.text && !(await exists(`${dlg} .stl.ok`)) && (await sourcesView()).sources.length === 0,
      J([await text1(`${dlg} .stl span`), 'text' in nowhereSays ? nowhereSays.text : '']));
    await shot('03-add-bad-url-unreachable');
    // bad key: well formed, but not the one that signed the list
    const badSays = await call<SourceCheckResult>('market.sources.check', { name: GROUP, indexUrl: INDEX_URL, keys: [OTHER_KEY] });
    ck('MSRC-add-bad-key', await fill(GROUP, INDEX_URL, OTHER_KEY) && (await checkIt()) === 'fail' && 'text' in badSays && 'reason' in badSays && badSays.reason === 'not_verified'
      && (await text1(`${dlg} .stl span`)) === badSays.text && (await sourcesView()).sources.length === 0, J([await text1(`${dlg} .stl span`), 'reason' in badSays ? badSays.reason : '']));
    await shot('04-add-bad-key');
    // the good one: the result slab names the key and the number of listings, then Add source keeps it
    ck('MSRC-add-check-ok', await fill(GROUP, INDEX_URL, KEY) && (await checkIt()) === 'ok' && (await text1(`${dlg} .stl.ok span`)) === 'The list is signed by the key you pasted.'
      && (await texts(`${dlg} .slab .hr`)).some(t => t.includes('1 plugin')), J(await texts(`${dlg} .slab .hr`)));
    await shot('05-add-check-ok');
    ck('MSRC-add-run', await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 1));
    const src1 = (await sourcesView()).sources[0];
    ck('MSRC-source-row', src1?.name === GROUP && src1.indexUrl === INDEX_URL && src1.keys.length === 1 && await wait(async () => (await sourcesView()).sources[0]?.state.phase === 'ok'), J(src1));
    await shot('06-slab-one-source');

    // ---- browse: the source line, the filter, the plugin page ----------------------------------------------------------------------------------------------------
    const cardJs = (name: string) => `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === ${J(name)})`;
    const cardTxts = (name: string, sel: string) => q<string[]>(`[...(${cardJs(name)}?.querySelectorAll(${J(sel)}) ?? [])].map(e => e.textContent.trim())`);
    const openMarket = async (): Promise<boolean> => { await click(h, '.top .ib[title="Marketplace"]'); return wait(async () => (await route()) === 'market' && (await exists('.main .tscroll .pc'))); };
    ck('MSRC-browse-card', await openMarket() && await wait(async () => (await cardTxts(NAME, '.by')).length === 2), J(await texts('.main .tscroll .pc .pn')));
    ck('MSRC-browse-source-line', (await cardTxts(NAME, '.by'))[1] === `Source: ${GROUP}` && (await cardTxts(NAME, '.ft .tag')).includes('Not reviewed'), J(await cardTxts(NAME, '.by')));
    ck('MSRC-browse-filter', J(await texts('.cats:has(> .lbl) .cat')) === J(['All sources', 'EVE-Cyno Marketplace', GROUP]), J(await texts('.cats:has(> .lbl) .cat')));
    await shot('07-browse');

    // ---- install: the prompt names the source -----------------------------------------------------------------------------------------------------------------------
    const dlgClick = (label: string) => gq<boolean>(`(() => { const b = [...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const promptShown = async (): Promise<boolean> => { const ok = await wait(() => h.prompts.current()?.pluginId === ID, 15_000) && await wait(() => exists('.scrim .dlg')); await sleep(650); return ok; };
    const promptRows = () => q<{ l: string; v: string; bad: boolean }[]>(`[...document.querySelectorAll('.dlg .sum')].map(e => ({ l: e.querySelector('b, .l, :scope > span:first-child')?.textContent.trim() ?? '', v: e.textContent.trim(), bad: e.classList.contains('bad') }))`);
    ck('MSRC-install-click', await q<boolean>(`(() => { const b = ${cardJs(NAME)}?.querySelector('.ft .btn'); if (!b || b.classList.contains('dis')) return false; return true; })()`)
      && await gq<boolean>(`(() => { ${cardJs(NAME)}.querySelector('.ft .btn').click(); return true; })()`) && await promptShown());
    const rows = await promptRows();
    ck('MSRC-install-prompt-source', rows.some(r => r.v.includes('Source') && r.v.includes(GROUP)) && rows.some(r => r.bad && r.v.includes('Not reviewed')), J(rows));
    await shot('08-install-prompt');
    ck('MSRC-install-allow', await dlgClick('Allow') && await wait(async () => (await rowOf())?.version === '1.0.0', 15_000), J(await rowOf()));
    const row1 = await rowOf();
    ck('MSRC-installed-row', row1?.on === true && J(row1.source) === J({ id: src1.id, name: GROUP }) && h.host.registry.disabledBy(ID) === undefined, J(row1));
    ck('MSRC-installed-card', await wait(async () => (await call<MarketView>('market.view')).cards.some(c => c.id === ID && c.sourceName === GROUP && c.installed === '1.0.0')), J((await call<MarketView>('market.view')).cards.filter(c => c.id === ID)));
    await shot('09-installed');

    // ---- update from the bound source --------------------------------------------------------------------------------------------------------------------------------
    listV = ['1.1.0', '1.0.0'];
    await fake.control(scenario());
    await recheck(src1.id);
    const updRow = async () => (await call<PluginUpdatesView>('market.updates')).rows.find(r => r.id === ID);
    ck('MSRC-update-offered', await wait(async () => (await updRow())?.to === '1.1.0') && (await updRow())?.sourceName === GROUP && (await updRow())?.from === '1.0.0', J(await updRow()));
    ck('MSRC-update-row-on-plugins', await wait(async () => (await rowOf())?.update?.version === '1.1.0'), J(await rowOf()));
    ck('MSRC-update-updates-page-source', await click(h, '.rail .ri.host[title="Settings"]') && await click(h, '.snav .si[data-page="updates"]') && await wait(() => exists('.spage')) && await wait(async () => (await text1('.spage')).includes(GROUP)), (await text1('.spage')).slice(0, 300));
    await shot('10-updates-page');
    const upd = await callG<MarketUpdateResult>('market.update', { id: ID });
    if ('phase' in upd && upd.phase === 'applying') await sleep(500);
    ck('MSRC-update-applied', await wait(async () => (await rowOf())?.version === '1.1.0', 15_000) && (await rowOf())?.on === true && (await rowOf())?.update === undefined, J([upd, await rowOf()]));
    ck('MSRC-update-source-kept', J((await rowOf())?.source) === J({ id: src1.id, name: GROUP }) && h.host.registry.disabledBy(ID) === undefined);

    // ---- revoked by that source, then lifted -------------------------------------------------------------------------------------------------------------------------
    revoked = true;
    await fake.control(scenario());
    await recheck(src1.id);
    ck('MSRC-revoked-off', await wait(async () => (await rowOf())?.revoked === true, 15_000) && h.host.registry.disabledBy(ID) === 'revoked', J(await rowOf()));
    ck('MSRC-revoked-page', await openPlugins() && await wait(async () => (await exists(`.spage .tbl > div[data-plugin="${ID}"]`))), '');
    await shot('11-revoked-plugins');
    ck('MSRC-revoked-card', await openMarket() && await wait(async () => (await cardTxts(NAME, '.ft .tag')).some(t => t === `Revoked by ${GROUP}`)), J(await cardTxts(NAME, '.ft .tag')));
    await shot('12-revoked-card');
    revoked = false;
    await fake.control(scenario());
    await recheck(src1.id);
    ck('MSRC-revoke-lifted', await wait(async () => (await rowOf())?.revoked !== true && h.host.registry.disabledBy(ID) === undefined, 15_000), J(await rowOf()));

    // ---- remove the source: the plugin is off, nothing uninstalled ----------------------------------------------------------------------------------------------------
    const dlgH2 = () => text1(`${dlg} h2`);
    const menuOf = async (name: string): Promise<boolean> => (await q<boolean>(`(() => { const t = document.querySelector('#plugin-sources .tbl'); const cs = [...t.children].slice(10); for (let i = 0; i < cs.length; i += 5) if (cs[i].textContent.trim() === ${J(name)}) { cs[i + 4].querySelector('.ib[title="More"]').click(); return true; } return false; })()`)) && await wait(() => exists('.menu .mi'));
    const menuAct = (label: string) => q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim() === ${J(label)}); if (!m) return false; m.click(); return true; })()`);
    ck('MSRC-remove-dialog', await openPlugins() && await menuOf(GROUP) && await menuAct('Remove source') && await wait(() => exists(`${dlg} h2`)) && (await dlgH2()) === `Remove “${GROUP}”?`
      && (await texts(`${dlg} .req b`)).some(t => t.startsWith('Turned off: ')), J(await texts(`${dlg} .req b`)));
    await shot('13-remove-dialog');
    ck('MSRC-remove-run', await clickArmedG(h, `${dlg} .dlg-f .btn.bad`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 0));
    const offRow = async () => { await sleep(300); return rowOf(); };
    ck('MSRC-removed-plugin-off', await wait(async () => { const r = await rowOf(); return r !== undefined && r.tag === 'disabled' && r.source !== undefined && 'off' in r.source && r.source.off === 'removed'; }, 10_000)
      && h.host.registry.disabledBy(ID) === 'source_removed' && fs.existsSync(path.join(installedDir, ID)), J(await offRow()));
    ck('MSRC-removed-row-line', await wait(async () => (await text1(`.spage .tbl > div[data-plugin="${ID}"][data-col="status"] .tag`)) === 'Source removed'), await text1(`.spage .tbl > div[data-plugin="${ID}"][data-col="status"]`));
    await shot('14-removed-off');

    // ---- add it again: the plugin returns --------------------------------------------------------------------------------------------------------------------------
    // the row keeps host and path only, so the dialog is prefilled with an https address; this test source is http on loopback, so the run types the real one
    ck('MSRC-readd-prefill', await clickG(h, `.spage .tbl > div[data-plugin="${ID}"][data-col="act"] .btn.g`) && await wait(() => exists(`${dlg} input[data-repo-only]`))
      && (await q<string>(`document.querySelectorAll(${J(dlg + ' input')})[1].value`)) === INDEX_URL.replace('http://', 'https://'), J(await q<string[]>(`[...document.querySelectorAll(${J(dlg + ' input')})].map(i => i.value)`)));
    ck('MSRC-readd-check', await fill(GROUP, INDEX_URL, KEY) && (await checkIt()) === 'ok', J(await texts(`${dlg} .stl`)));
    await shot('15-readd-check');
    ck('MSRC-readd-run', await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 1));
    const src2 = (await sourcesView()).sources[0];
    ck('MSRC-readd-restored', await wait(async () => { const r = await rowOf(); return r?.on === true && r.source !== undefined && 'id' in r.source && r.source.id === src2?.id; }, 10_000) && src2?.id !== src1.id && h.host.registry.disabledBy(ID) === undefined && (await rowOf())?.version === '1.1.0', J(await rowOf()));
    await shot('16-readd-restored');

    // ---- a damaged sources.json: set aside, the plugin off, adding the source again restores it ----------------------------------------------------------------------
    const file = sourcesFile(userData);
    fs.writeFileSync(file, '{ this is not json');
    const store = h.sourceStore as unknown as { held: unknown; lastTry: number };
    const sp = h.sourcePlugins as unknown as { ready: boolean };
    store.held = null; store.lastTry = -Infinity; sp.ready = false; // the store reads its file once per start: this is that read, again
    h.sourcePlugins.refresh();
    ck('MSRC-damaged-aside', h.sourceStore.setAside() && !fs.existsSync(file) && fs.readdirSync(path.dirname(file)).some(n => n.startsWith('sources.json.corrupt-')) && h.sourceStore.list().length === 0);
    ck('MSRC-damaged-plugin-off', await wait(async () => { const r = await rowOf(); return r !== undefined && r.tag === 'disabled' && r.source !== undefined && 'off' in r.source && r.source.off === 'unknown'; }, 10_000)
      && h.host.registry.disabledBy(ID) === 'source_unknown' && fs.existsSync(path.join(installedDir, ID)), J(await rowOf()));
    ck('MSRC-damaged-notice', await wait(async () => (await sourcesView()).setAside === true), J((await sourcesView()).setAside));
    ck('MSRC-damaged-page', await openPlugins() && await wait(async () => (await text1(`.spage .tbl > div[data-plugin="${ID}"][data-col="status"] .tag`)) === 'Source not known'), await text1(`.spage .tbl > div[data-plugin="${ID}"][data-col="status"]`));
    await shot('17-damaged-off');
    ck('MSRC-damaged-readd', await openAdd() && await fill(GROUP, INDEX_URL, KEY) && (await checkIt()) === 'ok' && await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 1));
    ck('MSRC-damaged-restored', await wait(async () => (await rowOf())?.on === true && h.host.registry.disabledBy(ID) === undefined, 10_000) && (await rowOf())?.version === '1.1.0', J(await rowOf()));
    await shot('18-damaged-restored');
    // the plugin is still a normal one: nothing in the marketplace view is broken
    ck('MSRC-view-intact', (await call<MarketView>('market.view')).cards.some(c => c.id === ID));
  } catch (e) {
    console.log(`FAIL MSRC-mode ${String((e as Error)?.stack ?? e).slice(0, 800)}`);
    failed.push('MSRC-mode');
  } finally {
    try { await cleanup?.(); } catch { /* best effort */ }
    f?.stop();
    try { fs.rmSync(path.join(updaterStateDir(app.getPath('userData'), TEST_BUILD), 'updates.json'), { force: true }); } catch { /* the profile is a throwaway */ }
    delete process.env.EVECYNO_TEST_INDEX_URL;
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.join(' | '));
}
