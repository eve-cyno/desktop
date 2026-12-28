// --test=assets-host-shots (test builds only): the HOST's screens around the Assets plugin: the Home tile, Settings > Plugins > Assets (the manifest's settings form),
// Settings > Privacy (the plugin's characters and storage) and the plugin's rail entry, in the real product start (`start`, the real main window) with the real cynod,
// the fake SSO (two pilots signed in through the vault's own add round) and the fake ESI of tools/fake-assets-esi. Companion of --test=assets-shots (the plugin's own page).
//   EVECYNO_AS_SHOTS  the directory for <name>.png and <name>.txt (default tmp/assets-shots); run with tools/fake-assets-esi/run-shots.sh and EVECYNO_AS_MODE=assets-host-shots.
// EVECYNO_AS_SCENARIO=m3 runs the corporation data walk instead, in the same product start but with the product's own permission prompt: a 0.1.0 profile (an Assets record of the
// required part only) meets the manifest with corporation data and shows Assets' optional-only update prompt with the six rows; Allow; two pilots sign in; Settings > Characters shows the corporation data line
// off, Turn on for ONE pilot (held at the browser so the waiting state can be shot), then on; the plugin's scope menu shows the corporation read by that pilot. Shots are m3h-*.
// A failed scene prints `SCENE_FAIL <name>: <why>` and the run goes on.
import { clipboard } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GrantStore, ScriptedPrompter, ensureGrant } from './grants';
import { parseManifest } from './manifest';
import type { StartProduct } from './testmode-tray';
import { done, mkTemp } from './testmodes';
import type { RoundResult } from './vaultservice';
import { click, loaded, page, pageG, booted, until } from './testmode-ui';

const ID = 'dev.evecyno.assets';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const ONE = 90000101, TWO = 90000102;

export async function runAssetsHostShotsTest(start: StartProduct): Promise<void> {
  const SHOTS = process.env.EVECYNO_AS_SHOTS ?? path.resolve(__dirname, '..', '..', 'tmp', 'assets-shots');
  fs.mkdirSync(SHOTS, { recursive: true });
  const failed: string[] = [];
  const timer = setTimeout(() => done(false, 'timeout'), 600_000);
  const fakeEsi = process.env.EVECYNO_TEST_ESI_BASE_URL ?? '';
  const meta = process.env.EVECYNO_TEST_SSO_METADATA_URL ?? '';
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(fakeEsi) || meta === '') { clearTimeout(timer); return done(false, 'the fake SSO / ESI environment is not set (tools/fake-assets-esi/run-shots.sh sets it)'); }
  const sso = new URL(meta).origin;
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'assets', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) { clearTimeout(timer); return done(false, 'plugin not built (node plugins/assets/scripts/build.mjs)'); }
  const installed = mkTemp('evecyno-installed-');
  fs.cpSync(src, path.join(installed, ID), { recursive: true });

  const callbackOrigin = `http://localhost:${process.env.EVECYNO_CALLBACK_PORT ?? ''}`;
  const m3 = process.env.EVECYNO_AS_SCENARIO === 'm3';
  let gate: Promise<void> = Promise.resolve();   // m3: a Turn on round waits here, so its waiting state can be shot
  const openExternal = async (u: string): Promise<void> => {
    const url = new URL(u);
    if (url.origin !== 'https://login.eveonline.com') return;
    void (async () => {
      await gate;   // the browser is open (the dialog shows its waiting screen); the sign-in answers once the gate is released
      const a = await fetch(new URL(url.pathname + url.search, sso), { redirect: 'manual' });
      const loc = a.headers.get('location');
      if (a.status !== 302 || loc === null || new URL(loc).origin !== callbackOrigin) throw new Error('bad redirect');
      await (await fetch(loc)).text();
    })().catch(e => console.log(`BROWSER_STUB ${String((e as Error).message).slice(0, 80)}`));
  };
  if (m3) {
    // a 0.1.0 profile: the Assets record holds the required part only (version 0.1.0, no `declined`); the manifest of the next build adds the six per-character scopes as optional items
    const base = JSON.parse(fs.readFileSync(path.join(src, 'plugin.json'), 'utf8')) as { permissions: Record<string, unknown> };
    const perms010 = { ...base.permissions }; delete perms010.optional;
    const m010 = parseManifest({ ...base, version: '0.1.0', engines: { 'eve-cyno-api': '^1.13' }, permissions: perms010 });
    const grantsFile = path.join(process.env.EVECYNO_TEST_USER_DATA ?? '', 'grants.json');
    if (process.env.EVECYNO_TEST_USER_DATA === undefined) { clearTimeout(timer); return done(false, 'EVECYNO_TEST_USER_DATA is not set'); }
    const gs = new GrantStore(grantsFile); gs.load();
    await ensureGrant(gs, new ScriptedPrompter([{ decision: 'allow' }]), m010, {}, undefined, { source: 'bundled', builtIn: true });
    console.log('INFO seeded a 0.1.0 Assets record');
  }
  const h = await start({ hidden: false, dirs: [installed], ...(m3 ? {} : { prompter: new ScriptedPrompter([{ decision: 'allow' }]) }), openExternal, esiGet: async () => ({ status: 404, body: null }) });
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const text = () => q<string>('document.body.innerText');
  async function shot(name: string): Promise<void> {
    await sleep(500);
    const wc = h.mainWindow.hostView()?.webContents;
    if (!wc) throw new Error('no host page');
    for (let i = 0; i < 20; i++) {
      try {
        const img = await wc.capturePage();
        if (!img.isEmpty()) { fs.writeFileSync(path.join(SHOTS, `${name}.png`), img.toPNG()); fs.writeFileSync(path.join(SHOTS, `${name}.txt`), await text()); console.log(`SHOT ${name} ${img.getSize().width}x${img.getSize().height}`); return; }
      } catch { /* a surface is re-created */ }
      await sleep(150);
    }
    throw new Error('empty capture');
  }
  async function scene(name: string, f: () => Promise<void>): Promise<void> {
    try { await f(); console.log(`SCENE_OK ${name}`); } catch (e) { console.log(`SCENE_FAIL ${name}: ${String((e as Error)?.message ?? e).slice(0, 300)}`); failed.push(name); try { await shot(`zz-fail-${name}`); } catch { /* gone */ } }
  }

  // ---- Corporation data (EVECYNO_AS_SCENARIO=m3)
  const dlgBtn = (label: string) => `[...document.querySelectorAll('.scrim .dlg .dlg-f .btn')].find(b => b.textContent.trim() === ${J(label)})`;
  const sixRows = ['Read your corporation roles', 'Read corporation assets', 'Read corporation divisions', 'Read corporation market orders', 'Read corporation industry jobs', 'Read corporation wallets'];
  /** The 0.1.0 profile meets the manifest with corporation data: one optional-only update prompt, six rows, the Allow-starts-no-sign-in note; Allow. */
  async function m3Prompt(): Promise<void> {
    await scene('m3h-prompt', async () => {
      if (!(await until(30_000, () => exists('.scrim .dlg')))) throw new Error('no permission prompt appeared');
      await sleep(900);
      const t = await q<string>(`document.querySelector('.scrim .dlg').innerText`);
      const missing = sixRows.filter(r => !t.includes(r));
      if (missing.length > 0) throw new Error(`rows missing from the prompt: ${missing.join(' | ')}`);
      if (!/Allow starts no sign-in/.test(t)) throw new Error('the Allow-starts-no-sign-in note is not shown');
      if (!(await q<boolean>(`!!${dlgBtn('Not now')}`))) throw new Error(`no "Not now" button: ${J(await q<string[]>(`[...document.querySelectorAll('.scrim .dlg .dlg-f .btn')].map(b => b.textContent.trim())`))}`);
      await shot('m3h-01-optional-only-prompt');
      // the list is read to its end before Allow unlocks (the compact dialog): End on the list, then the end of it with the note is shot
      await q(`(() => { const l = document.querySelector('.dlg-l'); l.focus(); l.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); return true; })()`);
      if (!(await until(5_000, () => exists('.dlg-l.end')))) throw new Error('the list did not reach its end');
      await sleep(600);
      await shot('m3h-01b-optional-only-prompt-end-of-list');
      if (!(await pageG<boolean>(h, `(() => { const b = ${dlgBtn('Allow')}; if (!b) return false; b.click(); return true; })()`))) throw new Error('no Allow button');
      if (!(await until(10_000, async () => !(await exists('.scrim .dlg'))))) throw new Error('the prompt did not close after Allow');
    });
  }
  async function m3Walk(): Promise<void> {
    const line = (id: number) => `.spage .hr[data-id="${id}"] .gr > .stl`;
    const lineText = (id: number) => q<string>(`document.querySelector(${J(line(id))})?.innerText ?? ''`);
    // the corporation data line lives in Settings > Characters (the page the per-character switches are on), not on the Characters overview
    const toCharacters = async (): Promise<void> => {
      await click(h, '.rail .ri.host[title="Settings"]'); await until(5_000, () => exists('.snav .si[data-page="characters"]'));
      await click(h, '.snav .si[data-page="characters"]'); await until(5_000, () => exists('.spage .hr[data-id]')); await sleep(800);
    };
    await scene('m3h-characters-off', async () => {
      await toCharacters();
      await until(8_000, async () => /corporation data/.test(await lineText(ONE)));
      const a = await lineText(ONE), b = await lineText(TWO);
      if (!/corporation data · off/.test(a) || !/corporation data · off/.test(b)) throw new Error(`both lines should read off: ${J([a, b])}`);
      await shot('m3h-02-characters-corporation-data-off');
    });
    let release: () => void = () => undefined;
    await scene('m3h-turn-on', async () => {
      await toCharacters();
      await fetch(`${sso}/__control`, { method: 'POST', body: J({ next: ONE }) });
      gate = new Promise<void>(r => { release = r; });
      const turn = `${line(ONE)} .lnk`;
      if (!(await click(h, turn))) throw new Error('no Turn on on the first pilot');
      if (!(await until(8_000, () => exists('.scrim .dlg')))) throw new Error('the turn-on dialog did not open');
      await sleep(900);
      const t = await q<string>(`document.querySelector('.scrim .dlg').innerText`);
      if (!/Adds for Assets/.test(t)) throw new Error(`the dialog does not name what it adds: ${J(t.slice(0, 200))}`);
      await shot('m3h-03-turn-on-dialog-waiting');
      const waiting = await until(5_000, async () => /waiting for the sign-in/.test(await lineText(ONE)));
      if (!waiting) throw new Error(`the line does not wait: ${J(await lineText(ONE))}`);
      release(); gate = Promise.resolve();
      // the round finishes through the fake SSO; the dialog then closes by itself or offers Done
      await until(30_000, async () => /corporation data · on/.test(await lineText(ONE)));
      await sleep(600);
      await shot('m3h-04-turn-on-done');
      await q(`(() => { const b = ${dlgBtn('Done')} ?? ${dlgBtn('Close')}; b?.click(); return true; })()`);
      await until(5_000, async () => !(await exists('.scrim')));
      const a = await lineText(ONE), b = await lineText(TWO);
      if (!/corporation data · on/.test(a)) throw new Error(`the first pilot's line should read on: ${J(a)}`);
      if (!/corporation data · off/.test(b)) throw new Error(`the second pilot's line should stay off: ${J(b)}`);
      await shot('m3h-05-characters-one-on-one-off');
    });
    release(); gate = Promise.resolve();   // a failed turn-on scene must not leave the browser held
    await scene('m3h-assets-reads-corporation', async () => {
      if (!(await click(h, `.rail .ri[data-id="${ID}"]`))) throw new Error('no rail entry of the Assets plugin');
      await until(10_000, () => Promise.resolve(h.host.isReady(ID))); await sleep(2500);
      const ev = <T>(code: string) => h.host.evalIn(ID, code) as Promise<T>;
      await ev(`[...document.querySelectorAll('button')].find(b => /Start first sync/.test(b.textContent))?.click()`);
      const synced = await until(240_000, async () => /Assets: done/.test(String(await ev<string>('document.body.innerText'))));
      if (!synced) throw new Error('the first sync did not finish');
      await ev(`[...document.querySelectorAll('button')].find(b => /Open Assets/.test(b.textContent) && !b.disabled)?.click()`);
      const shotPlugin = async (name: string): Promise<void> => { await sleep(500); const img = await h.host.viewOf(ID)!.webContents.capturePage(); fs.writeFileSync(path.join(SHOTS, `${name}.png`), img.toPNG()); fs.writeFileSync(path.join(SHOTS, `${name}.txt`), String(await ev<string>('document.body.innerText'))); console.log(`SHOT ${name} ${img.getSize().width}x${img.getSize().height}`); };
      const menuText = () => ev<string>(`(() => { document.querySelector('.as-scope')?.click(); return new Promise(r => setTimeout(() => r((document.querySelector('.as-menu') || {}).innerText || ''), 500)); })()`);
      const ok = await until(240_000, async () => { const t = await menuText(); await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); if (/Corp: Testcorp Alpha\s*\u00b7\s*read by Pilot One/.test(t)) return true; await sleep(4000); return false; });
      if (!ok) throw new Error('the scope menu never named Testcorp Alpha read by Pilot One');
      await ev(`document.querySelector('.as-scope')?.click(); true`); await sleep(600);
      await shotPlugin('m3h-06-assets-s22-after-turn-on');
    });
  }
  try {
    if (!(await until(20_000, () => loaded(h))) || !(await until(10_000, () => booted(h)))) throw new Error('the main page did not load');
    if (m3) await m3Prompt();
    const results: RoundResult[] = [];
    h.vault.onRound(r => results.push(r));
    for (const pilot of [ONE, TWO]) {
      await fetch(`${sso}/__control`, { method: 'POST', body: J({ next: pilot }) });
      const round = await h.vault.startAddRound();
      await until(30_000, () => results.some(r => r.roundId === round.roundId));
      if (results.find(r => r.roundId === round.roundId)?.characterId !== pilot) throw new Error(`sign-in of ${pilot} failed`);
    }
    console.log('INFO two pilots signed in');
    if (m3) { await m3Walk(); clearTimeout(timer); console.log(`SCENES ${failed.length} failed scene(s): ${failed.join(',')}`); return done(failed.length === 0, failed.join(' | ')); }
    await scene('home-before-sync', async () => { await click(h, '.rail .ri.host[title="Home"]'); await until(8_000, () => exists('.tiles')); await shot('h01-home-before-start'); });
    // Start the first sync from the plugin's own page (its first-run screen), the way a user does.
    await until(30_000, () => Promise.resolve(h.host.isReady(ID)));
    await h.host.evalIn(ID, `[...document.querySelectorAll('button')].find(b => /Start first sync/.test(b.textContent))?.click()`);
    const synced = await until(240_000, async () => /Assets: done/.test(String(await h.host.evalIn(ID, 'document.body.innerText'))));
    console.log(`INFO first sync ${synced ? 'done' : 'NOT done within 240 s'}`);
    await sleep(15_000);
    await scene('home-tile', async () => { await click(h, '.rail .ri.host[title="Home"]'); await until(8_000, () => exists(`.tile[data-id="${ID}"]`)); await shot('h02-home-tile-after-sync'); });
    await scene('settings-plugins', async () => {
      await click(h, '.rail .ri.host[title="Settings"]'); await until(5_000, () => exists('.snav .si[data-page="plugins"]'));
      await click(h, '.snav .si[data-page="plugins"]'); await until(5_000, () => exists('.spage .tbl > div[data-plugin]'));
      await shot('h03-settings-plugins-table');
      if (!(await click(h, `.spage .tbl > div[data-plugin="${ID}"][data-col="act"] .btn[aria-label^="Settings of"]`))) throw new Error('no Settings button on the Assets row');
      await until(5_000, () => exists('.spage .sph .pname, .spage .hp-t')); await sleep(600);
      await shot('h04-settings-plugin-form');
    });
    await scene('settings-privacy', async () => {
      await click(h, '.rail .ri.host[title="Settings"]'); await until(5_000, () => exists('.snav .si[data-page="privacy"]'));
      await click(h, '.snav .si[data-page="privacy"]'); await until(5_000, () => exists('.spage .slab[data-plugin]'));
      await shot('h05-settings-privacy');
    });
    await scene('settings-characters', async () => {
      await click(h, '.rail .ri.host[title="Characters"]'); await sleep(1500); await shot('h06-characters-page');
    });
    // The clipboard risk in the real product start: Ctrl+C awaits Worker windows before it asks for the clipboard. Select all rows of the Items table, copy, read the host clipboard.
    await scene('copy-items', async () => {
      if (!(await click(h, `.rail .ri[data-id="${ID}"]`))) throw new Error('no rail entry of the Assets plugin');
      await until(10_000, () => Promise.resolve(h.host.isReady(ID))); await sleep(2500);
      const pv = () => h.host.viewOf(ID)!.webContents;
      const ev = <T>(code: string) => h.host.evalIn(ID, code) as Promise<T>;
      await ev(`[...document.querySelectorAll('button')].find(b => /Open Assets/.test(b.textContent) && !b.disabled)?.click()`);
      await until(30_000, () => ev<boolean>(`document.querySelectorAll('[role="grid"] [role="row"]').length > 2`));
      const at = await ev<{ x: number; y: number } | null>(`(() => { const e = [...document.querySelectorAll('[role="grid"] [role="row"]')][3]; if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + 60), y: Math.round(b.top + b.height / 2) }; })()`);
      if (!at) throw new Error('no grid row');
      pv().sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 }); pv().sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      await sleep(400);
      const key = async (k: string): Promise<void> => { pv().sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: ['control'] }); pv().sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: ['control'] }); await sleep(200); };
      await key('a'); await sleep(800);
      const t = String(await ev<string>('document.body.innerText'));
      const sel = /([\d,]+) selected/.exec(t), total = /([\d,]+) items/.exec(t);
      console.log(`INFO items table: ${total ? total[1] : '?'} items, ${sel ? sel[1] : '?'} selected`);
      if (!sel) throw new Error('Ctrl+A selected nothing the count line shows');
      const want = Number(sel[1]!.replace(/,/g, ''));
      await clipboard.writeText('SENTINEL-before-ctrl-c');
      const t0 = Date.now();
      await key('c');
      const changed = await until(60_000, async () => (await clipboard.readText()) !== 'SENTINEL-before-ctrl-c');
      const clip = await clipboard.readText();
      const lines = clip.split('\n').length;
      console.log(`COPY_CHECK host selected=${want} clipboardLines=${lines} chars=${clip.length} changed=${changed} after ${Date.now() - t0} ms; first line: ${J(clip.split('\n')[0]!.slice(0, 120))}`);
      if (!changed) throw new Error('the clipboard never changed after Ctrl+C');
      if (lines !== want) throw new Error(`Ctrl+C: clipboard has ${lines} rows, ${want} were selected`);
      console.log(`CLIPBOARD_OK host ctrl-c ${want} rows`);
      await shot('h07-items-select-all-copied');
    });
  } catch (e) {
    console.log(`FATAL ${String((e as Error)?.stack ?? e).slice(0, 500)}`); failed.push('fatal');
  }
  clearTimeout(timer);
  console.log(`SCENES ${failed.length} failed scene(s): ${failed.join(',')}`);
  done(failed.length === 0, failed.join(' | '));
}
