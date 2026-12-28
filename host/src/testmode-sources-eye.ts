// --test=owner-eye-sources (test builds only; OPT-IN, never a test.sh step): the owner-eye screenshot walk of the private plugin sources.
// It takes screenshots only and judges nothing: a reviewer reads the PNGs afterwards against index.md, which names what every screen must show.
// It runs the same scenario as --test=ui-market-sources (testmode-market-private.ts): the real product on a fresh temporary profile, the fake release server's second
// source (test/fake-release/server.mjs, /src/fix/..., signed with a throwaway key made in the run; the Add dialog is given its public line) and a fixture plugin only that
// source lists. The page is the real renderer and the product's own wiring does the rest. Every key, name, id and address here is made up in the run.
//   FAKED: the listings of the two "taken id" cards (a bundled id, a copy added by hand, a copy installed from another source) and their pages: the host's `market.view` and
//   `market.entry` answers are scripted for those three states only (a private listing of a bundled id needs a signed index of its own, as in ui-market).
//   Everything else (add, refusals, check, install prompt, revocation, Home tile, Change key, Remove, add again with the same and with another key) is the real flow.
// Every state is photographed in four variants: NN-slug-<dark|light>-<wide|narrow>.png (wide 1280x900, narrow 960x900, the main window's minimum width; dark is the Cyno
// theme, light the bundled Catppuccin Latte). The revocation toast is a small window of its own: dark and light only. Output: EVECYNO_OWNER_EYE_OUT (scripts/owner-eye.sh
// sources sets it; default tmp/owner-eye-sources): the PNGs, index.md, log.txt.
//   Run it with: scripts/owner-eye.sh sources [out-dir]
import { app } from 'electron';
import type { WebContents } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { done } from './testmodes';
import { TEST_BUILD } from './buildinfo';
import { startFake, type Fake } from './testmode-updater';
import { pluginArchive } from './testmode-market';
import { clearWindowSpots, click, clickArmedG, clickG, loaded, page, pageG, until, booted } from './testmode-ui';
import { updaterStateDir } from './updater/wire';
import { marketDir } from './market/wire';
import { sourcesFile } from './market/sources';
import type { StartProduct } from './testmode-tray';
import type { MarketCard, MarketPage, MarketView, PluginRow, SourcesView } from '../shared/hostui';
import * as crypto from 'node:crypto';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');

type Scheme = 'dark' | 'light';
const WIDE = { tag: 'wide', w: 1280, h: 900 } as const;
const NARROW = { tag: 'narrow', w: 960, h: 900 } as const; // the main window's minimum width
const CAT = 'dev.evecyno.theme.catppuccin';
const LATTE = `pkg:${CAT}/latte`;

export async function runSourcesEyeTest(start: StartProduct): Promise<void> {
  const out = path.resolve(process.env.EVECYNO_OWNER_EYE_OUT || path.join(__dirname, '..', '..', 'tmp', 'owner-eye-sources'));
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (/\.png$/.test(f) || f === 'index.md' || f === 'log.txt') fs.rmSync(path.join(out, f));
  const log = (s: string): void => { fs.appendFileSync(path.join(out, 'log.txt'), s + '\n'); console.log('EYE ' + s); };
  const problems: string[] = [];
  const timer = setTimeout(() => { log('TIMEOUT'); try { writeIndexRef.fn(); } catch { /* none */ } done(false, 'timeout'); }, Number(process.env.EVECYNO_EYE_LIMIT_MS || 1_500_000));
  let f: Fake | null = null;
  let cleanup: (() => Promise<void>) | null = null;
  const states: { n: number; slug: string; must: string; files: string[] }[] = [];
  const writeIndexRef: { fn: () => void } = { fn: () => {} };
  const writeIndex = (): void => {
    const lines = ['# Private plugin sources: owner-eye screens (DP3, row MC-11)', '',
      'Fake data only. Each state is photographed dark and light, wide (1280x900) and narrow (960x900): `NN-slug-<dark|light>-<wide|narrow>.png`.',
      'The revocation toast is its own small window: dark and light only. Dark is the Cyno theme, light the Catppuccin Latte theme.', ''];
    for (const s of states) lines.push(`## ${String(s.n).padStart(2, '0')} ${s.slug}`, '', `Must show: ${s.must}`, '', ...s.files.map(x => `- ${x}`), '');
    if (problems.length > 0) lines.push('## Not captured or off', '', ...problems.map(x => `- ${x}`), '');
    fs.writeFileSync(path.join(out, 'index.md'), lines.join('\n'));
  };
  writeIndexRef.fn = writeIndex;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { log('SKIP: the fake release server is not here (a packaged run)'); clearTimeout(timer); done(true); return; }
    clearWindowSpots();
    f = await startFake();
    const fake = f;
    const run = Date.now().toString(36);
    const ID = `dev.evecyno.test.eye${run}`;
    const NAME = 'Fixture Source Plugin';
    const GROUP = 'Corvane Holdings'; // 16 characters: the Home tile cuts a source name over 15
    const NOTIFY = { notifications: true };
    const archives: Record<string, Buffer> = { 'fix-1.0.0.zip': pluginArchive(ID, NAME, 'Fixture Authors', '1.0.0', NOTIFY) };
    const SRC = `${fake.base}/src/fix/`;
    const INDEX_URL = `${SRC}index.json`;
    const KEY = await fake.sourceKey('fix');
    const OTHER_KEY = await fake.sourceKey('fix-other');
    const base = Math.floor((Date.now() - 3 * 3_600_000) / 1000) * 1000;
    let genN = 0;
    let revoked = false;
    let signWith: 'own' | 'other' = 'own';
    const scenario = (): unknown => {
      const generated = stamp(base + ++genN * 1000);
      const expires = stamp(Date.parse(generated) + 60 * 86_400_000);
      const files: Record<string, { data: string }> = {};
      for (const [n, b] of Object.entries(archives)) files[n] = { data: b.toString('base64') };
      const versions = [{ version: '1.0.0', released: '2026-11-18', changes: 'Version 1.0.0.', archive: { url: `${SRC}archives/fix-1.0.0.zip`, sha256: sha(archives['fix-1.0.0.zip']), size: archives['fix-1.0.0.zip'].length }, engines: '^1.0.0', permissions: NOTIFY }];
      const plugin = { id: ID, type: 'plugin', name: NAME, author: 'Fixture Authors', summary: 'A fixture plugin of a private test source.', description: 'A fixture plugin of a private test source.', categories: ['tools'], source: 'https://code.example/fixture-authors/source-plugin', versions };
      return {
        index: { head: { schema: 1, generated, expires }, catalog: { schema: 1, generated, plugins: [], revoked: [] } },
        sources: { fix: { signWith, head: { schema: 1, generated, expires }, catalog: { schema: 1, generated, plugins: [plugin], revoked: revoked ? [{ id: ID, versions: '*', reason: 'The group pulled this fixture.', date: '2026-11-19' }] : [] }, archives: files } },
      };
    };

    const userData = app.getPath('userData');
    const installedDir = path.join(userData, 'plugins', 'installed');
    fs.mkdirSync(installedDir, { recursive: true });
    process.env.EVECYNO_TEST_INDEX_URL = `${fake.base}/v1/index.json`;
    const updatesFile = path.join(updaterStateDir(userData, TEST_BUILD), 'updates.json');
    fs.mkdirSync(path.dirname(updatesFile), { recursive: true });
    fs.rmSync(updatesFile, { force: true });
    try { fs.rmSync(sourcesFile(userData), { force: true }); for (const n of fs.readdirSync(marketDir(userData))) if (n.startsWith('sources.json.corrupt-')) fs.rmSync(path.join(marketDir(userData), n), { force: true }); } catch { /* none */ }
    await fake.control(scenario());
    await fake.clear();

    const h = await start({ hidden: false, dirs: [], installedDir, openExternal: async () => {} });
    h.toasts.setSnapshot(async () => null); // never read the real EVE windows
    const q = <T>(js: string) => page<T>(h, js);
    const gq = <T>(js: string) => pageG<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const wait = (fn: () => Promise<boolean> | boolean, ms = 8_000) => until(ms, fn);
    const call = <T>(m: string, p: unknown = {}) => q<T>(`window.evecyno.call(${J(m)}, ${J(p)})`);
    const ck = (name: string, ok: boolean, extra = ''): void => { log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ': ' + extra.slice(0, 300) : ''}`); if (!ok) problems.push(`step ${name} did not reach its state${extra ? ` (${extra.slice(0, 120)})` : ''}`); };

    // ---- the look: scheme and size, set before every capture ------------------------------------------------------------------------------------------------
    let scheme: Scheme = 'dark';
    const setScheme = async (s: Scheme): Promise<void> => {
      if (scheme === s) return;
      if (s === 'light' && !h.themes.list().some(p => p.id === CAT)) await h.appearance.addBundled(CAT);
      const t = s === 'dark' ? 'cyno' : LATTE;
      await h.appearance.set({ theme: t });
      await until(4_000, async () => (await page<string | null>(h, `document.documentElement.getAttribute('data-theme')`)) === t);
      scheme = s;
      await sleep(500);
    };
    const setSize = async (z: { w: number; h: number }): Promise<void> => { h.main()!.setBounds({ x: 40, y: 40, width: z.w, height: z.h }); await sleep(750); };
    const dlg = '.scrim .dlg';
    /** Rebuilds a state in the current scheme and size: the narrow layout and a theme switch mount the Settings page again, which closes an open dialog. Filled in below, by slug. */
    const redos: Record<string, () => Promise<unknown>> = {};
    let n = 0;
    /** Photographs the current state in the four variants; `dlgOpen` says a dialog must still be open in every variant (a theme switch must not lose it). */
    const shot = async (slug: string, must: string, o: { dlgOpen?: boolean; toast?: boolean } = {}): Promise<void> => {
      n++;
      const id = String(n).padStart(2, '0');
      const files: string[] = [];
      const grab = (wc: WebContents | undefined, file: string, tag: string): Promise<void> => (async () => {
        if (!wc || wc.isDestroyed()) { problems.push(`${id} ${slug}: ${tag} was not captured (the window was gone)`); return; }
        const img = await wc.capturePage();
        fs.writeFileSync(path.join(out, file), img.toPNG());
        files.push(file);
      })();
      const order: Scheme[] = scheme === 'dark' ? ['dark', 'light'] : ['light', 'dark'];
      let flip = false;
      await sleep(500); // the opening motion
      for (const s of order) {
        await setScheme(s);
        if (o.toast) { await grab(h.toasts.open()[0]?.view.webContents, `${id}-${slug}-${s}.png`, s); continue; }
        for (const z of flip ? [NARROW, WIDE] : [WIDE, NARROW]) {
          await setSize(z);
          try { await redos[slug]?.(); } catch (e) { problems.push(`${id} ${slug}: rebuilding the state in ${s} ${z.tag} failed (${String((e as Error)?.message ?? e).slice(0, 100)})`); }
          await sleep(450);
          if (o.dlgOpen && !(await exists(dlg))) problems.push(`${id} ${slug}: the dialog was gone in ${s} ${z.tag}`);
          await grab(h.mainWindow.hostView()?.webContents, `${id}-${slug}-${s}-${z.tag}.png`, `${s} ${z.tag}`);
        }
        flip = true;
      }
      states.push({ n, slug, must, files });
      log(`shot ${id}-${slug} (${files.length})`);
    };

    // ---- the page helpers (the same as ui-market-sources) ---------------------------------------------------------------------------------------------------
    const handlers = (h.server as unknown as { handlers: Map<string, (p: unknown, ...rest: unknown[]) => unknown> }).handlers;
    let checksDone = 0;
    { const real = handlers.get('market.sources.check')!; handlers.set('market.sources.check', async (p, ...rest) => { try { return await real(p, ...rest); } finally { checksDone++; } }); }
    const recheck = (sourceId: string): Promise<void> => (h.sourcePlugins as unknown as { d: { sources: { checkNow(id: string): Promise<void> } } }).d.sources.checkNow(sourceId);
    const setInput = (sel: string, nth: number, v: string) => q<boolean>(`(() => { const i = document.querySelectorAll(${J(sel)})[${nth}]; if (!i) return false; i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const rowOf = async (): Promise<PluginRow | undefined> => (await call<PluginRow[]>('plugins.list')).find(r => r.id === ID);
    const sourcesView = () => call<SourcesView>('market.sources.list');
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const tbl = '#plugin-sources .tbl';
    const addBtn = '#plugin-sources > div > .btn';

    cleanup = async (): Promise<void> => {
      try { await call('plugins.uninstall', { id: ID }); } catch { /* not installed */ }
      for (const x of h.sourceStore.list()) { try { h.sourcePlugins.remove(x.id); } catch { /* gone */ } }
    };
    ck('load', await wait(() => loaded(h), 15_000) && await wait(() => booted(h), 10_000));
    await setSize(WIDE);

    const openPlugins = async (): Promise<boolean> => {
      if (!(await exists('.snav .si[data-page="plugins"]'))) { if (!(await click(h, '.rail .ri.host[title="Settings"]')) || !(await wait(() => exists('.snav .si[data-page="plugins"]')))) return false; }
      await q(`document.querySelector('.snav .si[data-page="appearance"]')?.click()`); // a remount, so the slab and the rows are read again
      await sleep(150);
      return (await click(h, '.snav .si[data-page="plugins"]')) && (await wait(() => exists(`${tbl}`)));
    };
    const openAdd = async (): Promise<boolean> => (await clickG(h, addBtn)) && await wait(() => exists(`${dlg} input[data-repo-only]`));
    const closeDlg = async (): Promise<boolean> => (await clickG(h, `${dlg} .dlg-f .btn`)) && await wait(async () => !(await exists(dlg)));
    const fill = async (name: string, url: string, key: string): Promise<boolean> =>
      (await setInput(`${dlg} input`, 0, name)) && (await setInput(`${dlg} input`, 1, url)) && (await setInput(`${dlg} input`, 2, key)) && await wait(async () => !(await exists(`${dlg} .dlg-f .btn.g.dis`)));
    /** Presses the dialog's main button (Check the source / Change key's check) and waits for an outcome: the refusals, the failure line, the result slab or the restore choice. */
    const checkIt = async (): Promise<'err' | 'fail' | 'ok' | 'timeout'> => {
      const before = checksDone;
      if (!(await exists(`${dlg} input[data-repo-only]`)) || !(await clickG(h, `${dlg} .dlg-f .btn.g`))) return 'timeout';
      await wait(() => checksDone > before, 15_000);
      await sleep(300);
      let r: 'err' | 'fail' | 'ok' | 'timeout' = 'timeout';
      await wait(async () => { r = (await exists(`${dlg} .err`)) ? 'err' : (await exists(`${dlg} .stl.ok`)) ? 'ok' : (await exists(`${dlg} .stl`)) ? 'fail' : 'timeout'; return r !== 'timeout'; }, 15_000);
      return r;
    };
    // the source table has five columns wide and three narrow; a row's More button is its last cell
    const menuOf = async (name: string): Promise<boolean> => (await q<boolean>(`(() => { const t = document.querySelector(${J(tbl)}); const k = getComputedStyle(t).gridTemplateColumns.split(' ').length; const cs = [...t.children].slice(k * 2); for (let i = 0; i < cs.length; i += k) if (cs[i].textContent.trim().startsWith(${J(name)})) { const b = cs[i + k - 1].querySelector('.ib[title="More"]'); if (!b) return false; b.click(); return true; } return false; })()`)) && await wait(() => exists('.menu .mi'));
    const menuAct = (label: string) => q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim() === ${J(label)}); if (!m) return false; m.click(); return true; })()`);
    const cardJs = (name: string) => `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === ${J(name)})`;
    const cardTxts = (name: string, sel: string) => q<string[]>(`[...(${cardJs(name)}?.querySelectorAll(${J(sel)}) ?? [])].map(e => e.textContent.trim())`);
    const openMarket = async (): Promise<boolean> => { await click(h, '.top .ib[title="Marketplace"]'); return wait(async () => (await route()) === 'market' && (await exists('.main .tscroll .pc'))); };
    const pick = (label: string) => q<boolean>(`(() => { const e = [...document.querySelectorAll('.cats:has(> .lbl) .cat')].find(x => x.textContent.trim() === ${J(label)}); if (!e) return false; e.click(); return true; })()`);
    const showCard = (name: string) => q<boolean>(`(() => { const c = ${cardJs(name)}; if (!c) return false; c.scrollIntoView({ block: 'center' }); return true; })()`);
    const openCard = async (name: string): Promise<boolean> => { if (!(await wait(() => q<boolean>(`!!${cardJs(name)}`), 8_000))) return false; await q<boolean>(`(() => { ${cardJs(name)}.click(); return true; })()`); return wait(async () => (await exists('.pg h1')) && (await text1('.pg h1')) === name); };
    const backToList = async (): Promise<boolean> => { await click(h, '.pg .crumb span'); return wait(async () => (await route()) === 'market' && (await exists('.main .tscroll .pc')), 5_000); };
    const dlgClick = (label: string) => gq<boolean>(`(() => { const b = [...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);

    /** Add again from the row: the dialog's own check, then the answer (the plain result, or the choice of restoring when the old key differs). */
    const readd = async (key: string): Promise<boolean> => {
      if (await exists(dlg)) await closeDlg();
      if (!(await clickG(h, `.spage .tbl > div[data-plugin="${ID}"][data-col="act"] .btn.g`)) || !(await wait(() => exists(`${dlg} input[data-repo-only]`)))) return false;
      if (!(await fill(GROUP, INDEX_URL, key))) return false;
      const before = checksDone;
      if (!(await clickG(h, `${dlg} .dlg-f .btn.g`))) return false;
      await wait(() => checksDone > before, 15_000);
      return wait(async () => (await exists(`${dlg} .opt`)) || (await exists(`${dlg} .stl.ok`)), 10_000);
    };
    const pickFirstOption = (): Promise<boolean> => q<boolean>(`(() => { const o = document.querySelector(${J(dlg + ' .opt')}); if (!o) return false; o.click(); return true; })()`);
    const marketOf = async (): Promise<void> => { await openMarket(); await pick(GROUP); };
    // ---- how each dialog or page state is rebuilt in a given scheme and size (a state that needs nothing is not listed) -----------------------------------------------
    const addDlg = async (name: string, url: string, key: string, check: boolean): Promise<void> => { if (await exists(dlg)) await closeDlg(); await openPlugins(); await openAdd(); if (name !== '') await fill(name, url, key); if (check) await checkIt(); };
    redos['add-dialog-empty'] = () => addDlg('', '', '', false);
    redos['add-dialog-filled'] = () => addDlg(GROUP, INDEX_URL, KEY, false);
    redos['refused-official-address'] = () => addDlg(GROUP, 'https://data.eve-cyno.dev/plugins/index.json', KEY, true);
    redos['refused-malformed-key'] = () => addDlg(GROUP, INDEX_URL, 'RWshort', true);
    redos['refused-key-not-verified'] = () => addDlg(GROUP, INDEX_URL, OTHER_KEY, true);
    redos['add-dialog-checked'] = () => addDlg(GROUP, INDEX_URL, KEY, true);
    redos['refused-name-and-address-taken'] = () => addDlg(GROUP, INDEX_URL, KEY, true);
    redos['source-row'] = () => openPlugins();
    redos['plugin-sources-empty'] = () => openPlugins();
    redos['installed-from-source-plugins-row'] = () => openPlugins();
    redos['row-menu'] = async () => { await openPlugins(); await menuOf(GROUP); };
    const keyDlg = async (fillKey: boolean, check: boolean): Promise<void> => { if (await exists(dlg)) await closeDlg(); await openPlugins(); const m = await menuOf(GROUP); const a = m && await menuAct('Change key'); const o = await wait(() => exists(`${dlg} input[data-repo-only]`)); log(`redo key-dialog menu ${m} act ${a} open ${o}`); if (fillKey) await setInput(`${dlg} input`, 0, OTHER_KEY); if (check) await checkIt(); };
    redos['change-key-empty'] = () => keyDlg(false, false);
    redos['change-key-filled'] = () => keyDlg(true, false);
    redos['change-key-checked'] = () => keyDlg(true, true);
    redos['after-change-key'] = () => openPlugins();
    redos['remove-dialog-with-plugin'] = async () => { await openPlugins(); await menuOf(GROUP); await menuAct('Remove source'); await wait(() => exists(`${dlg} h2`)); };
    redos['source-removed-plugin-off'] = () => openPlugins();
    redos['readd-same-key-result'] = async () => { await openPlugins(); await readd(OTHER_KEY); };
    redos['readd-restored'] = () => openPlugins();
    redos['readd-restore-rotated-key'] = async () => { await openPlugins(); await readd(KEY); };
    redos['readd-rotated-chosen'] = async () => { await openPlugins(); await readd(KEY); await pickFirstOption(); };
    redos['rotated-restored'] = () => openPlugins();
    redos['market-private-card'] = async () => { await marketOf(); await showCard(NAME); };
    redos['market-listing-page'] = async () => { await marketOf(); await openCard(NAME); };
    redos['market-taken-cards'] = async () => { await marketOf(); await showCard('Bundled Twin'); };
    redos['market-card-revoked-by-source'] = async () => { await marketOf(); await showCard(NAME); };
    redos['market-page-revoked-by-source'] = async () => { await marketOf(); await openCard(NAME); };
    redos['home-tile-revoked-by-source'] = async () => { await click(h, '.rail .ri.host[title="Home"]'); await wait(() => exists(`.tile[data-id="${ID}"]`), 10_000); };

    // ---- 1. the slab, then the Add dialog: empty, filled, the refusals, the check ----------------------------------------------------------------------------
    ck('slab', await openPlugins() && (await text1('#plugin-sources h4')) === 'Plugin sources' && (await sourcesView()).sources.length === 0);
    await shot('plugin-sources-empty', 'Settings > Plugins: the "Plugin sources" slab with no private source (only the EVE-Cyno Marketplace row), the "0 of N private sources" count, the privacy note, an enabled "Add source" button.');
    ck('add-open', await openAdd());
    await shot('add-dialog-empty', 'The Add a plugin source dialog: three empty fields (name, address, public key), the lead text, the privacy note with the check interval, "Check the source" disabled.', { dlgOpen: true });
    ck('add-fill', await fill(GROUP, INDEX_URL, KEY));
    await shot('add-dialog-filled', 'The same dialog with the name, address and public key typed in; "Check the source" enabled; nothing checked yet and no error line.', { dlgOpen: true });

    ck('refuse-official', await fill(GROUP, 'https://data.eve-cyno.dev/plugins/index.json', KEY) && (await checkIt()) === 'err', J(await texts(`${dlg} .err`)));
    await shot('refused-official-address', 'The address field marked bad with the line that EVE-Cyno\'s own address cannot be added as a source; the other fields stay as typed; the button is disabled until a field changes.', { dlgOpen: true });
    ck('refuse-key', await fill(GROUP, INDEX_URL, 'RWshort') && (await checkIt()) === 'err', J(await texts(`${dlg} .err`)));
    await shot('refused-malformed-key', 'The public key field marked bad with the host\'s line for a key that is not a minisign key; the name and address stay as typed.', { dlgOpen: true });
    ck('fail-key', await fill(GROUP, INDEX_URL, OTHER_KEY) && (await checkIt()) === 'fail', await text1(`${dlg} .stl span`));
    await shot('refused-key-not-verified', 'The failure line (red, shield icon) saying the plugin list is not signed by the key pasted; nothing was added.', { dlgOpen: true });
    ck('check-ok', await fill(GROUP, INDEX_URL, KEY) && (await checkIt()) === 'ok');
    await shot('add-dialog-checked', 'The green "The list is signed by the key you pasted." line and the slab: Name, Address, Key id (16 hex characters), the fingerprint (64 hex characters in groups, wrapping inside the dialog without clipping), Lists "1 plugin"; "Add source" is the main button.', { dlgOpen: true });
    ck('add-run', await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 1));
    const src1 = (await sourcesView()).sources[0];
    await wait(async () => (await sourcesView()).sources[0]?.state.phase === 'ok');
    ck('source-row', src1?.name === GROUP && await wait(() => exists(`${tbl} .btn`)));
    await shot('source-row', 'The slab with one source row: the name, the address (host and path), the 16-character key id, the state tag (Up to date) and a More button; the count reads "1 of N private sources". At narrow width the table shows three columns.');

    // the same name and address again: refused as taken
    ck('taken-open', await openAdd() && await fill(GROUP, INDEX_URL, KEY) && (await checkIt()) === 'err', J(await texts(`${dlg} .err`)));
    await shot('refused-name-and-address-taken', 'Two bad fields: the name line "A source called ... already exists" and the address line "This address is already added as ..."; the dialog stays open.', { dlgOpen: true });
    await closeDlg();

    // ---- 2. Marketplace: the private card, the listing page, the install prompt ------------------------------------------------------------------------------
    ck('market', await openMarket() && await wait(async () => (await cardTxts(NAME, '.by')).length === 2) && await pick(GROUP), J(await texts('.main .tscroll .pc .pn')));
    await showCard(NAME);
    await shot('market-private-card', 'The Marketplace list filtered to the source: the card of the fixture plugin with the second line "Source: <name>", the tag "Not reviewed" and "signed by source"; the Source filter row names the source as a chip.');
    ck('page', await openCard(NAME));
    await shot('market-listing-page', 'The plugin page of a private listing: the tags "Source: <name>" and "Not reviewed", the red "Not reviewed" line (EVE-Cyno does not review plugins from this source), Install, the facts slab (Source, Code, Signed "by the key pinned for this source", Feedback "Ask the operators of this source"); no "Report on Discord".');
    ck('install-click', await gq<boolean>(`(() => { const b = document.querySelector('.pg .btn.lg.p'); if (!b || b.classList.contains('dis')) return false; b.click(); return true; })()`) && await wait(() => h.prompts.current()?.pluginId === ID, 15_000) && await wait(() => exists('.scrim .dlg')));
    await sleep(700);
    await shot('permission-prompt-source-line', 'The permission prompt of the install: a "Source" line naming the source and a red "Not reviewed" line next to the permission lines; Deny and Allow buttons.', { dlgOpen: true });
    ck('allow', await dlgClick('Allow') && await wait(async () => (await rowOf())?.version === '1.0.0', 15_000), J(await rowOf()));
    await wait(async () => (await call<MarketView>('market.view')).cards.some(c => c.id === ID && c.installed === '1.0.0'));
    await sleep(500);
    ck('plugins-row', await openPlugins() && await wait(() => exists(`.spage .tbl > div[data-plugin="${ID}"]`)));
    await shot('installed-from-source-plugins-row', 'Settings > Plugins: the row of the fixture plugin with its source name under the plugin name, switched on.');

    // ---- 3. the three "id already taken" cards and pages (scripted listings) --------------------------------------------------------------------------------
    const realView = handlers.get('market.view')!;
    const realEntry = handlers.get('market.entry')!;
    const metaOf = { gesture: false };
    const real = await Promise.resolve(realView({}, 'main', 0, metaOf)) as MarketView;
    const tpl = real.cards.find(c => c.id === ID && c.sourceId === src1.id);
    if (!tpl) throw new Error('the fixture card is not in the market view');
    const mkCard = (id: string, name: string, taken: NonNullable<MarketCard['idTaken']>): MarketCard => ({ ...tpl, id, name, author: 'Fixture Authors', summary: `${name} from ${GROUP}.`, installed: null, update: null, revoked: false, idTaken: taken });
    const cInstalled = mkCard('dev.evecyno.test.eye.moon', 'Moon Planner', { by: 'Brask Logistics', origin: 'source' });
    const cBundled = mkCard('dev.evecyno.test.eye.bundled', 'Bundled Twin', { by: null, origin: 'bundled' });
    const cHand = mkCard('dev.evecyno.test.eye.hand', 'Hand Twin', { by: null, origin: 'manual' });
    const scripted: MarketView = { ...real, cards: [...real.cards, cInstalled, cBundled, cHand] };
    handlers.set('market.view', () => scripted);
    handlers.set('market.entry', async (p: unknown, ...rest: unknown[]) => {
      const o = (p ?? {}) as { id?: string; sourceId?: string };
      const cd = scripted.cards.find(x => x.id === o.id && x.sourceId === o.sourceId);
      if (!cd || cd.idTaken === undefined) return realEntry(p, ...rest);
      const pg = await Promise.resolve(realEntry({ id: ID, sourceId: src1.id }, ...rest)) as MarketPage;
      return { ...pg, ...cd, description: cd.summary };
    });
    h.server.emit('market.changed', scripted, 'main');
    ck('taken-cards', await openMarket() && await pick(GROUP) && await wait(async () => (await cardTxts('Hand Twin', '.ft .tag')).length > 0), J(await texts('.main .tscroll .pc .pn')));
    await showCard('Bundled Twin');
    await shot('market-taken-cards', 'The source-filtered list with the three taken-id cards: "Installed from <source>" (Moon Planner), "Built in the app" (Bundled Twin, MD-5) and "Installed by hand" (Hand Twin), each with "cannot install" and no Install button; the real card of the installed plugin next to them.');
    const takenPage = async (name: string, slug: string, must: string): Promise<void> => {
      redos[slug] = async () => { await marketOf(); await openCard(name); };
      ck(`page-${slug}`, await openCard(name));
      await shot(slug, must);
      await backToList();
      await wait(() => exists('.main .tscroll .pc'));
    };
    await takenPage('Moon Planner', 'page-installed-from-source', 'The page of a listing whose id is installed from the source: Install is off (greyed) and the note says "Installed from <source>. Uninstall that copy first, or update it from its own source."');
    await takenPage('Bundled Twin', 'page-bundled-id', 'The page of a listing of a bundled plugin\'s id (MD-5): Install is off and the note reads "This plugin comes with the app, so this listing is not offered."');
    await takenPage('Hand Twin', 'page-manual-id', 'The page of a listing whose id was installed by hand: Install is off and the note reads "A copy you added by hand is installed. Remove it first to install this one."');
    handlers.set('market.view', realView);
    handlers.set('market.entry', realEntry);
    h.server.emit('market.changed', await Promise.resolve(realView({}, 'main', 0, metaOf)) as MarketView, 'main');

    // ---- 4. revoked by the source: the notice, the Home tile, the card, the page ------------------------------------------------------------------------------
    revoked = true;
    await fake.control(scenario());
    await recheck(src1.id);
    ck('revoked', await wait(async () => (await rowOf())?.revoked === true, 15_000) && h.host.registry.disabledBy(ID) === 'revoked', J(await rowOf()));
    ck('toast', await wait(() => h.toasts.open().length > 0 && h.toasts.open()[0].shown === true, 10_000), String(h.toasts.open().length));
    await sleep(600);
    await shot('revocation-notice', 'The toast: "<plugin> was revoked by “<source>” and disabled" with the body that its data stays on this computer; the source name sits inside curly quotes.', { toast: true });
    h.toasts.closeAll();
    ck('home', await click(h, '.rail .ri.host[title="Home"]') && await wait(() => exists(`.tile[data-id="${ID}"]`), 10_000));
    await wait(async () => (await text1(`.tile[data-id="${ID}"] .sbox`)).startsWith('Revoked'));
    ck('home-tile-text', (await text1(`.tile[data-id="${ID}"] .sbox`)).startsWith('Revoked by Corvane Holdin'), await text1(`.tile[data-id="${ID}"] .sbox`));
    await shot('home-tile-revoked-by-source', 'The Home tile of the revoked plugin (stale look, no badge, no Pause): the status box reads "Revoked by Corvane Holdin…" (the 16-character source name cut to 14 and an ellipsis); the tile does not open.');
    ck('revoked-card', await openMarket() && await pick(GROUP) && await wait(async () => (await cardTxts(NAME, '.ft .tag')).some(t => t === `Revoked by ${GROUP}`)), J(await cardTxts(NAME, '.ft .tag')));
    await showCard(NAME);
    await shot('market-card-revoked-by-source', 'The card of the revoked plugin: the red tag "Revoked by <source>" and the revoked look; no Install button.');
    ck('revoked-page', await openCard(NAME));
    await shot('market-page-revoked-by-source', 'The page banner: "<plugin> was revoked by “<source>”." and the line that it cannot be installed and is turned off, with the reason, "Only plugins from that source can be revoked by it."');
    await backToList();
    revoked = false;
    await fake.control(scenario());
    await recheck(src1.id);
    ck('lifted', await wait(async () => (await rowOf())?.revoked !== true && h.host.registry.disabledBy(ID) === undefined, 15_000), J(await rowOf()));

    // ---- 5. Change key (the source now signs with its other key) -----------------------------------------------------------------------------------------------
    signWith = 'other';
    await fake.control(scenario());
    ck('key-menu', await openPlugins() && await menuOf(GROUP));
    await shot('row-menu', 'The row\'s menu open under the More button: the source name as its header, then Check now, Change key and Remove source (the last in the red danger style).');
    ck('key-open', await menuAct('Change key') && await wait(() => exists(`${dlg} input[data-repo-only]`)));
    await shot('change-key-empty', 'The Change key dialog: the Source, Address and Current key rows (the current key id), one empty "New public key" field, "Add a second key" and "Change key" disabled.', { dlgOpen: true });
    ck('key-fill', await setInput(`${dlg} input`, 0, OTHER_KEY) && await wait(async () => !(await exists(`${dlg} .dlg-f .btn.g.dis`))));
    await shot('change-key-filled', 'The same dialog with the new key pasted; the main button enabled.', { dlgOpen: true });
    const keyCheck = await checkIt();
    ck('key-check', keyCheck === 'ok', await text1(`${dlg} .stl span`));
    await shot('change-key-checked', 'The check result: the green signed-by line, the current key and the New key id and its Fingerprint (64 hex characters in groups, wrapping inside the narrow dialog without clipping); "Change key" is the main button.', { dlgOpen: true });
    ck('key-run', await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources[0]?.keys[0]?.keyId !== src1.keys[0]?.keyId), J((await sourcesView()).sources[0]?.keys));
    await wait(async () => (await sourcesView()).sources[0]?.state.phase === 'ok');
    await shot('after-change-key', 'The slab after the change: the source row shows the new key id (different from the one of the first source-row screen); the dialog is closed; the plugin\'s row is still on.');

    // ---- 6. Remove: the plugin list in the dialog, "Source removed", add again (same key, then another key) ----------------------------------------------------
    ck('remove-open', await openPlugins() && await menuOf(GROUP) && await menuAct('Remove source') && await wait(() => exists(`${dlg} h2`)));
    await shot('remove-dialog-with-plugin', 'The Remove dialog: the title Remove “<source>”? and the lists "Turned off: <plugin>" and "Kept"; the Remove source button is red and acts only after a short arming pause.', { dlgOpen: true });
    ck('remove-run', await clickArmedG(h, `${dlg} .dlg-f .btn.bad`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 0));
    ck('removed-off', await wait(async () => (await text1(`.spage .tbl > div[data-plugin="${ID}"][data-col="status"] .tag`)) === 'Source removed', 10_000));
    await shot('source-removed-plugin-off', 'Settings > Plugins: the fixture plugin\'s row with the tag "Source removed", its switch off and not usable, the line with the source address, and the buttons "Add the source again" and "Uninstall"; the slab shows no source and a note about the removed source above the list.');
    ck('readd-same-key', await readd(OTHER_KEY));
    await shot('readd-same-key-result', 'The add-again dialog for the same key: the green signed-by line, Name, Address, Key id and the grouped fingerprint, the "Not reviewed" line and the privacy note; "Add source" is the main button (no restore choice appears when the key is the one the plugin is bound to).', { dlgOpen: true });
    ck('readd-run', await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 1));
    const src2 = (await sourcesView()).sources[0];
    ck('readd-restored', await wait(async () => { const r = await rowOf(); return r?.on === true && r.source !== undefined && 'id' in r.source && r.source.id === src2?.id; }, 10_000), J(await rowOf()));
    await openPlugins();
    await shot('readd-restored', 'The plugin row on again with the source name under it, the slab with the source row (a new source id, same name); no "Source removed" tag.');

    // the source rotates its key: remove again, the source signs with its first key, add again with that key (the rotated confirmation)
    ck('remove-again', await menuOf(GROUP) && await menuAct('Remove source') && await wait(() => exists(`${dlg} h2`)) && await clickArmedG(h, `${dlg} .dlg-f .btn.bad`) && await wait(async () => (await sourcesView()).sources.length === 0));
    await wait(async () => (await text1(`.spage .tbl > div[data-plugin="${ID}"][data-col="status"] .tag`)) === 'Source removed', 10_000);
    signWith = 'own';
    await fake.control(scenario());
    ck('readd-rotated', await readd(KEY));
    // the old key id and its fingerprint are two lines (the cell breaks after the id), not one run-together string
    ck('readd-rotated-oldkey-lines', await q<boolean>(`(() => { const hr = [...document.querySelectorAll(${J(dlg + ' .hr')})].find(x => x.querySelector('.lbl')?.textContent === 'Old key id'); if (!hr) return false; const n = [...hr.children[1].childNodes]; return n.length >= 3 && n[0].nodeType === 3 && n[1].nodeName === 'BR' && n[2].nodeName === 'SPAN' && !/\\s$/.test(n[0].textContent); })()`));
    await shot('readd-restore-rotated-key', 'The add-again dialog for a source whose key changed (MD-7): "Old key id" with the old key id and its grouped 64-hex fingerprint, then "New key id" and "New fingerprint" with the new ones; the two fingerprints differ; the grouped fingerprints wrap inside the narrow dialog without clipping or overlap; the restore option names the plugin and says it is bound to the new key.', { dlgOpen: true });
    ck('readd-rotated-choose', await q<boolean>(`(() => { const o = document.querySelector(${J(dlg + ' .opt')}); if (!o) return false; o.click(); return true; })()`) && await wait(async () => !(await exists(`${dlg} .dlg-f .btn.g.dis`))));
    await shot('readd-rotated-chosen', 'The rotated-key dialog with the restore option chosen and the main button enabled.', { dlgOpen: true });
    ck('readd-rotated-run', await clickG(h, `${dlg} .dlg-f .btn.g`) && await wait(async () => !(await exists(dlg))) && await wait(async () => (await sourcesView()).sources.length === 1)
      && await wait(async () => (await rowOf())?.on === true, 10_000), J(await rowOf()));
    await openPlugins();
    await shot('rotated-restored', 'After restoring with the rotated key: the plugin row is on with the source name; the source row shows the new key id.');
  } catch (e) {
    log(`FAIL ${String((e as Error)?.stack ?? e).slice(0, 800)}`);
    problems.push(`the run stopped early: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  } finally {
    try { await cleanup?.(); } catch { /* best effort */ }
    f?.stop();
    try { fs.rmSync(path.join(updaterStateDir(app.getPath('userData'), TEST_BUILD), 'updates.json'), { force: true }); } catch { /* the profile is a throwaway */ }
    delete process.env.EVECYNO_TEST_INDEX_URL;
    writeIndex();
  }
  clearTimeout(timer);
  const pngs = fs.readdirSync(out).filter(x => x.endsWith('.png')).length;
  log(`done: ${pngs} PNGs, ${problems.length} problems`);
  done(pngs > 0, problems.join(' | '));
}
