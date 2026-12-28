// --test=fitmanager: the SHIPPED Fit manager (plugins/fitmanager/dist/dev.evecyno.fitmanager, `node plugins/fitmanager/scripts/build.mjs`, no --dev) in the real host with the real
// `cynod engine` child (cynod/bin/test/cynod) and its embedded SDE type data. The manifest the plugin ships decides the grant, the plugin's own engine client
// calls eveCyno.fit, and a Hawk EFT goes in through the page's own paste and Import dialog (a synthetic paste event, a click on Read, on Local and on Import), then the fit is opened.
// Only FMR-esi fakes anything: the vault's character list and `esi.get` answer from this file (over the real cynod, every other call goes through), and the engine is held back at
// plugin start so it is `starting` while the character is opened. The engine, the plugin, its page and its manifest are real.
// Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. On a failure the page text is printed (FM_PAGE) so the cause is readable in the log.
//   FMR-engine   the status line says Engine: ready (an `absent` engine is the missing `fit` permission in the manifest)
//   FMR-names    the opened fit shows the module names of its EFT and no "Unknown item" anywhere in the page
//   FMR-fits     a Hawk that fits with all-V skills is "Can fly", not "Does not fit" (read in the editor and rail panes: the library filter chip has that label too); the rail has positive DPS, EHP and capacitor numbers, no NaN or undefined
//   FMR-esi      ESI fittings (a fake esi.get/vault behind the real host, the engine held back at plugin start): while the engine starts the character says "Waiting for the
//                fitting engine to start", never "Not read" (tmp/fitmanager-esi-waiting.png); when it turns ready the ESI fittings appear in the library by name with no refresh,
//                after at least one esi.get (tmp/fitmanager-esi.png)
//   FMR-ring     the slot ring fills the editor's centre stage: in the real Chromium `.fm-ring` is square, within 3 % of (and never above) the stage's content edge min(width, height) clamped to 160..760 px, centred, fully inside its stage, the overheat bar right under it, and it follows when the plugin view is resized (1280x800, 1100x600, 1100x900, 900x600, 1340x1230, and the stacked 898x400, 880x300, 540x420, 540x700 with the bar never in the ring); every fitted slot is a button named by its module, charge and state (aria-label, no title) with a marker that differs per module, one tab stop (arrow keys, Enter opens the menu, Escape returns to the slot), and hover or focus lights the ring slot and its list row together
//   FMR-tank     the Tank block draws Shield | Armor | Hull side by side (same top, left to right, equal widths) at 900x600, 1280x800, 1920x1000 and 700x900, no sideways scroll of the rail, 12 real meters, a gauge on one line from a 390 px wrapper; shots fm-tank-<size>.png and the light scheme
//   FMR-why      with 250 fits in the library and an over-CPU fit, the Why panel opens inside the viewport with no scrolling, and the ring keeps more than its 160 px floor, fully inside the stage; the same at 1100x600 (bar below the ring, no clipped slot, panel in the view); the list (.fm-mb-l) >= 96 px and the ring > 160 px at the real plugin slot, the FULL_VIEW_SLOTS cases (rail closed and open) (main window 1280x720 and 960x600, text 100 and 150 %; testslots.ts, measured by ui-views)
//   FMR-hull     (hull picture, module icons, slot bands, tips), with a FAKE image server installed by the check itself (removed in a finally): a protocol handler on the plugin
//                session answers https://images.evetech.net (no network in tests; every other https request fails at once, as it does offline). A request reaches the fake only when the plugin
//                CSP (img-src) and the network grant allow it, so a manifest without the grant fails the icon step; the host's webRequest allowlist must refuse none of them (host.blockedCount stays 0).
//                NOT proven here: the egress proxy (the fake answers inside the browser process, before the network stack, so no request reaches the proxy). At a large window size (window 2560x1440, run under
//                scripts/headless.sh; on a smaller display the large-window steps are skipped with a log line and a 1340x1230 view stands in): the Hawk shows its silhouette (an img of the plugin's own hulls
//                folder, loaded, not the star), centred in the ring and inside the rig band; every fitted slot chip and list row shows its icon (the fake got each request); the slot centres of one group
//                share one radius within 2 px of the ring centre, the main groups share one band, no box touches the dotted track, the outer circle, the hull or a tier label, and no two chips overlap; one
//                name tip at a time, placed off every other filled slot and the controls, inside the stage, and never hidden (a crowded ring takes the least-cost place); the picture switch shows the render
//                (the fake got the request), keeps the focus and the choice across a page reload; a render that answers 404 falls back to the silhouette with a quiet note (announced in the status region, off
//                every chip at 900x600 and 1100x600); icons that answer 404 leave the initials and the names (after a reload, since a failed picture is remembered for the session); a Megathron (8/6/8 slots, real
//                engine, real type ids; icons loaded and failed) keeps every band, no overlapping chips or badges, no tier letter over the initials of a shrunk chip, and every tip within max(12 px, .08 ring) of its chip; after every page load the character row reads (never "Not read" or "ESI 0"); a light-scheme shot. Screenshots go to tmp/fm-shots (fm-hull-*).
//   FMR-overfit  an overfitted Hawk (large modules the hull cannot power, too many launchers) IS shown as "Does not fit" with a resource over its capacity, so the check above cannot pass vacuously
//   FM-esi-skills three invented pilots (tools/fake-sso: Alpha Fixture, active below trained; Beta Fixture, an expert system; Gamma Fixture, plain) are signed in through the fake SSO into the REAL vault (cynod vault.beginAdd, the stub-browser redirect, vault.wait, as
//                testmode-e2e.ts does; not through the vault.list proxy of FMR-esi), then the plugin's own esi.get reads one character's skills and implants through the real broker. From here the proxy lets vault.list and esi.get through to the real cynod.
//                Needs the e2e environment (EVECYNO_TEST_SSO_METADATA_URL, EVECYNO_TEST_ESI_BASE_URL, EVECYNO_TEST_SECRETS_FILE, EVECYNO_CALLBACK_PORT, which reach cynod at spawn: test.sh starts the fake for this step).
//   FM-skills    the Skills picker on the Hawk: the numbers change with the source (all skills V, then each character); Alpha is Cannot fly with the missing Caldari Frigate V (has IV) and the below-trained notice, Beta is Can fly: temporary with the expert-system notice, Gamma is Can fly with neither
//   FM-flyas     the editor's Fly as strip and the library's Fly as button are present; the strip shows each character's result (Cannot fly with 1 missing, Can fly: temporary, Can fly), "2 of 3 characters can fly it", Estimated; choosing a pilot shows the chosen-pilot line until Reset; Compare all opens "{fit} for 3 characters"
//   FM-skills-states a forced 500 on one character's skills is the could-not-read notice with Try again (and Try again recovers), a forced 403 is the sign-in-again notice. The declined states need the user to switch the optional items off in the permission prompt, which this driver does not do: the unit tests cover it (test/optional-wiring.test.ts, test/skilldeclined.test.ts)
//   FM-implants  implant sets end to end: the Implants menu; a named set (Nirvana: the rail line and the EHP change); the jump clone consent (reading clones is declined at the plugin's first start, then a refused Allow,
//                then an allowed one, which restarts the plugin); the jump clone list of Gamma Fixture (clone name and implant count only, no location) and a clone chosen (rail line and EHP follow); a custom set built in the
//                builder, saved, used, still in My sets after a page load while the choice itself is gone, then deleted; the profile scan (host/src/testmode-privacy.ts scanForLeaks): after the walk no clone implant, clone
//                id or name, location, date, skill point value or total is on disk (the electron profile and the cynod data dir), only the custom set's type ids and name, which the scan first finds in the plugin's db (positive control).
//                Needs a cynod built with gofa.ImplantSets (engine method `implantSets`, API 1.20.0) and the fake SSO's /clones route (tools/fake-sso). Screenshots: tmp/fm-shots/fm-impl-*.
//   FMR-implant-shots  shots of the Implant sets detail pane, a saved custom set expanded in My sets and the rail Details popover at 1280x800 and 640x700 in the dark and the light scheme (tmp/fm-shots/implshots-<state>-<w>x<h>-<scheme>.png); the pane text is not empty and a Whole set line has a ' · ' target suffix; the custom set is deleted at the end
//   FM-solver    a Hawk with a Damage Control II does not fit for Gamma Fixture (no Hull Upgrades): Fix from the row menu says No fit keeps 98 % with Limited by Hull Upgrades not trained, Lower the bar to 90 % finds a fit and Open draft adds one draft; Downgrade finds a fit; the same fit for Alpha Fixture is Limited by Caldari Frigate not trained. No console error, no host method beyond the vault and the ESI broker, no host but the image server and the Data API
//   FM-batch     a two-fit doctrine file imported as a Corporation collection, Convert for Gamma Fixture from the collection menu (3 hulls, 6 pairs): the report has 6 rows with outcomes and the delta columns, 6 drafts in "Conversion results {date} · Gamma Fixture"; a second run over every flyable hull (90 pairs) cancelled while it runs keeps the drafts it finished in a second results folder. Same no-error, no-AI, no-network watch
//   FM-search-range a query over the FMR doctrine drafts, result 1 ticked by a real click, a real Shift-click on result 3: three rows stay ticked after 500 ms, no text selection, the editor shows the same fit
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { FitEngine, realDeps as fitRealDeps } from './fitengine';
import type { FitEngineLike } from './fitengine';
import { cynodBin } from './paths';
import { PluginHost } from './plugins';
import { FULL_VIEW_SLOTS, slotName } from './testslots';
import { textZoom } from './textzoom';
import type { TextSize } from './textsize';
import { waitVaultUsable } from './vaultwait';
import { copyPlugin, done } from './testmodes';
import { ScriptedPrompter } from './grants';
import type { Answer } from './grants';
import { holdsToken, scanForLeaks } from './testmode-privacy';
import type { LeakNeedle } from './testmode-privacy';
import { AIC_ID, aiChecks, prepareAi, startTally } from './testmode-fitmanager-ai';

const ID = 'dev.evecyno.fitmanager';
const CLONES_SCOPE = 'esi-clones.read_clones.v1';

/**
 * The plugin's permission questions. 'start' (the first question, the plugin's start): allow everything except reading jump clones, so FM-implants begins at the consent step; after it the mode is 'allow'
 * (what allowAll() did). 'deny': a refusal. 'other': allow, but count it: a question the walk did not expect.
 */
class SwitchPrompter extends ScriptedPrompter {
  mode: 'start' | 'allow' | 'deny' | 'other' = 'start';
  readonly unexpected: number[] = [];
  constructor() { super([{ decision: 'allow' }]); }
  override async ask(): Promise<Answer> {
    this.calls++;
    switch (this.mode) {
      case 'start': this.mode = 'allow'; return { decision: 'allow', declined: { esi: [CLONES_SCOPE] } };
      case 'deny': return { decision: 'deny' };
      case 'other': this.unexpected.push(this.calls); return { decision: 'allow' };
      default: return { decision: 'allow' };
    }
  }
}
/** The Cyno dark theme as the host hands it to a plugin (the colours of the design), so the real page is themed in the review screenshots. */
const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 2,
  colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  fonts: { display: '"Space Grotesk", system-ui, sans-serif', body: '"Space Grotesk", system-ui, sans-serif', mono: '"JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace' },
};
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// A Hawk with all-V skills: CPU 217 of 237.5, PG 50.9 of 56.25, 4 of 4 launchers, 4 of 5 high slots used, no violation (checked with a direct `cynod engine` evaluate).
export const GOOD = [
  '[Hawk, FMR good]', 'Ballistic Control System II', 'Ballistic Control System II', '',
  'Medium Shield Extender II', '1MN Afterburner II', 'Warp Scrambler II', '',
  'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', '',
  'Small Core Defense Field Extender I', 'Small Core Defense Field Extender I', '',
].join('\n');
const GOOD_MODULES = ['Ballistic Control System II', 'Medium Shield Extender II', '1MN Afterburner II', 'Warp Scrambler II', 'Rocket Launcher II', 'Small Core Defense Field Extender I'];
// A Megathron (8 high, 6 mid, 8 low, 3 rig slots): the big-hull ring case.
export const BIG = [
  '[Megathron, FMR mega]', 'Damage Control II', 'Magnetic Field Stabilizer II', 'Magnetic Field Stabilizer II', 'Magnetic Field Stabilizer II', 'Magnetic Field Stabilizer II', 'Magnetic Field Stabilizer II', 'Magnetic Field Stabilizer II', '',
  'Warp Scrambler II', '10MN Afterburner II', 'Large Shield Extender II', 'Sensor Booster II', 'Cap Recharger II', 'Cap Recharger II', '',
  'Mega Pulse Laser II', 'Mega Pulse Laser II', 'Mega Pulse Laser II', 'Mega Pulse Laser II', 'Mega Pulse Laser II', 'Mega Pulse Laser II', 'Mega Pulse Laser II', 'Mega Pulse Laser II', '',
  'Large Core Defense Field Extender I', 'Large Core Defense Field Extender I', 'Large Core Defense Field Extender I', '',
].join('\n');
// The same hull with 7 launchers in 5 high slots, a capital shield extender and two large ones: slots, launchers, CPU and PG all violated.
export const BAD = [
  '[Hawk, FMR bad]', 'Capital Shield Extender I', 'Large Shield Extender II', 'Large Shield Extender II', '',
  ...Array<string>(7).fill('Heavy Assault Missile Launcher II'), '',
].join('\n');

// A Hawk with a Damage Control II: the Fit manager's fixture pilots have no Hull Upgrades, so it does not fit for any of them, and Fix finds a fit with one swap (checked with a direct `cynod engine` solve).
export const FIX = [
  '[Hawk, FMR fix]', 'Ballistic Control System II', 'Damage Control II', '',
  'Medium Shield Extender II', '1MN Afterburner II', 'Warp Scrambler II', '',
  'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', '',
  'Small Core Defense Field Extender I', 'Small Core Defense Field Extender I', '',
].join('\n');
// A Tengu (T3 hull) with all four subsystems (names of the engine contract test, in the engine's SDE): the filled Core slot opens the module browser.
export const TENGU = [
  '[Tengu, FMR tengu]', 'Damage Control II', '',
  'Medium Shield Extender II', '1MN Afterburner II', '',
  'Heavy Missile Launcher II, Scourge Heavy Missile', '',
  'Medium Core Defense Field Extender I', '',
  'Tengu Defensive - Amplification Node', 'Tengu Offensive - Accelerated Ejection Bay', 'Tengu Core - Electronic Efficiency Gate', 'Tengu Propulsion - Fuel Catalyst',
].join('\n');
// A Hawk with three launchers that each hold a charge, a module that takes none (the afterburner) and empty slots around them.
export const CHG = [
  '[Hawk, FMR chg]', 'Ballistic Control System II', '',
  '1MN Afterburner II', '',
  'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', '',
  'Small Core Defense Field Extender I', '',
].join('\n');
// A Megathron with five blasters that hold a charge, two that hold none and one empty high slot, three rigs: the dense ring with a loaded launcher, a No charge box and an empty slot.
export const CHGD = [
  '[Megathron, FMR chgd]', 'Damage Control II', '',
  'Warp Scrambler II', '10MN Afterburner II', '',
  'Neutron Blaster Cannon II, Void L', 'Neutron Blaster Cannon II, Void L', 'Neutron Blaster Cannon II, Void L', 'Neutron Blaster Cannon II, Void L', 'Neutron Blaster Cannon II, Void L', 'Neutron Blaster Cannon II', 'Neutron Blaster Cannon II', '',
  'Large Core Defense Field Extender I', 'Large Core Defense Field Extender I', '',
].join('\n');
// A tiny doctrine file: two Caldari frigate fits in one doctrine. Imported as a Corporation collection, it is the source of FM-batch.
export const DOCTRINE = [
  '// doctrine: FMR doctrine', '// role: Skirmish', '[Hawk, FMR doc A]', 'Ballistic Control System II', '', 'Medium Shield Extender II', '1MN Afterburner II', '',
  'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', '', 'Small Core Defense Field Extender I', '', '',
  '// role: Brawl', '[Kestrel, FMR doc B]', 'Ballistic Control System II', '', '1MN Afterburner II', '', 'Rocket Launcher II, Scourge Rocket', 'Rocket Launcher II, Scourge Rocket', '', '',
].join('\n');

export async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(50);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

export async function runFitManagerTest(cynod: Cynod) {
  let current = 'setup'; // the check that is running, named when the run times out
  let pageNow: (() => Promise<string>) | null = null;
  setTimeout(() => {
    void (async () => {
      let text = '';
      try { text = pageNow ? await Promise.race([pageNow(), sleep(3_000).then(() => '')]) : ''; } catch { /* the page is gone */ }
      console.log(`FM_PAGE ${JSON.stringify(text.slice(0, 3000))}`);
      done(false, `timeout in ${current}`);
    })();
  }, 900_000); // armed first: nothing below may hang the run
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'fitmanager', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/fitmanager/scripts/build.mjs)');
  if (fs.existsSync(path.join(src, 'engine', 'fake.js'))) return done(false, 'dist holds a development build (engine/fake.js): this mode tests the shipped variant, build without --dev');

  const win = new BaseWindow({ width: 1280, height: 800, title: 'EVE-Cyno fit manager' });
  const engine = new FitEngine(fitRealDeps(cynodBin(), l => console.log('FIT_ENGINE', l)));
  const esiFake = fakeEsiSetup(cynod, engine);   // FMR-esi: a fake vault character and esi.get over the real cynod, and the engine held back until the character was seen waiting
  const prompter = new SwitchPrompter();
  const aiRig = await prepareAi();                // AI (testmode-fitmanager-ai.ts): the AI service over a fake Ollama; AI Chat itself joins only after the earlier checks
  const host = new PluginHost(win, esiFake.cynod, () => undefined, { prompter, fit: esiFake.gated, ai: aiRig.ai, dataApi: aiRig.dataApi, isBuiltIn: id => id === ID || id === AIC_ID, sourceOfPlugin: () => 'bundled' });   // the product's ask for a bundled built-in (main.ts): { source: 'bundled', builtIn: true }
  const tally = startTally(host, ID);             // every host method the Fit page calls, and every service call and service activation in the host, from before the page starts
  host.themeFor = () => THEME;
  host.grants.revoke(ID); // the profile outlives a run: the grant must come from this manifest
  const js = async <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  const page = (): Promise<string> => js<string>(`document.body.innerText`);
  pageNow = page;
  /** The editor pane and the stats rail (the library pane's own filter chip says "Does not fit" too, so a verdict is read here only). */
  const editor = (): Promise<string> => js<string>(`[...document.querySelectorAll('.fm-ed-pane, .fm-rail-pane')].map(e => e.innerText).join('\\n')`);

  // Page helpers, evaluated in the plugin page. Every click is an element.click() on a real element of the shipped page.
  const clickText = (sel: string, text: string): Promise<boolean> => js<boolean>(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled); if (!e) return false; e.click(); return true; })()`);
  const has = (sel: string): Promise<boolean> => js<boolean>(`document.querySelector(${JSON.stringify(sel)}) !== null`);
  /** The dialog draws its title first and fills the body when the stored sets have been read (5-200 ms later, longer when the
   *  call budget is drained): wait for a row, the empty line or the error line before anything is asserted about the list. */
  const mySetsListed = (): Promise<unknown> => waitFor('the My sets list', 10_000, () => has('.fm-dlg [role="listitem"], .fm-dlg .fm-empty, .fm-dlg [role="alert"]'));
  /** A PNG of the plugin view into EVECYNO_FM_SHOTS (default tmp/fm-shots); capturePage can fail while a surface is re-created, so a few tries. */
  const SHOTS = process.env.EVECYNO_FM_SHOTS ?? path.resolve(__dirname, '..', '..', 'tmp', 'fm-shots');
  async function shot(name: string): Promise<void> {
    let last: unknown;
    for (let i = 0; i < 20; i++) {
      try {
        const img = await host.viewOf(ID)!.webContents.capturePage();
        if (!img.isEmpty()) { fs.mkdirSync(SHOTS, { recursive: true }); const f = path.join(SHOTS, `${name}.png`); fs.writeFileSync(f, img.toPNG()); console.log(`INFO shot ${f} ${img.getSize().width}x${img.getSize().height}`); return; }
        last = new Error('empty capture');
      } catch (e) { last = e; }
      await sleep(100);
    }
    throw last;
  }

  /** A click on the tree row whose name contains NAME (a folder toggles, a fit opens in the editor). */
  const clickRow = (name: string): Promise<boolean> => js<boolean>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${JSON.stringify(name)})); if (!e) return false; e.click(); return true; })()`);
  /** Opens a fit of the Unfiled folder by its name (the folder is opened first unless the row is already there). */
  async function openFit(name: string): Promise<void> {
    // Poll for the row first (the tree may still be filling); open the folder only when it is collapsed (tree-view.ts: aria-expanded="false"), never toggle an open one.
    try { await waitFor('the fit row', 4_000, () => clickRow(name)); return; } catch { /* not there: the folder is closed */ }
    await waitFor('the Unfiled folder opened', 8_000, () => js<boolean>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes('Unfiled')); if (!e) { const root = [...document.querySelectorAll('[role="treeitem"]')].find(x => /^\\s*LOCAL/i.test(x.textContent)); if (root && root.getAttribute('aria-expanded') === 'false') root.click(); return false; } if (e.getAttribute('aria-expanded') === 'false') e.click(); return true; })()`));
    await waitFor('the fit row', 10_000, () => clickRow(name));
  }
  /** Pastes EFT as a page-level paste event (what Ctrl+V does outside a text field), reads it and imports it into Local. */
  async function importEft(eft: string, count: number): Promise<void> {
    await js(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(eft)}); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    await waitFor('the Import dialog with the text', 10_000, () => has('[role="dialog"] textarea'));
    await waitFor('the Read button', 5_000, () => clickText('[role="dialog"] button', 'Read'));
    await waitFor('the preview with Local', 30_000, () => js<boolean>(`document.querySelectorAll('[role="dialog"] input[type="radio"]').length >= 3`));
    await js(`(() => { const r = [...document.querySelectorAll('[role="dialog"] input[type="radio"]')].find(x => /^\\s*Local\\s*$/.test((x.closest('label') ?? x.parentElement ?? x).textContent)); if (!r) throw new Error('no Local radio'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor('the Import button', 5_000, () => clickText('[role="dialog"] button', 'Import'));
    await waitFor('the import toast', 30_000, async () => (await page()).includes((count === 1 ? "Imported 1 fit into Local." : `Imported ${count} fits into Local.`)));
  }
  /** The page stops its pollers and in-flight validations on pagehide (pages/main.ts); the engine is stopped only after that, so no call reaches a stopped engine. */
  const hidePage = async (): Promise<void> => { try { await js(`window.dispatchEvent(new Event('pagehide'))`); } catch { /* the page is gone */ } };
  const fail = async (name: string, e: unknown): Promise<void> => {
    let text = ''; try { text = await page(); } catch { /* the page is gone */ }
    console.log(`FM_PAGE ${JSON.stringify(text.slice(0, 3000))}`);
    try { console.log(`FM_EDITOR ${JSON.stringify((await editor()).slice(0, 3000))}`); } catch { /* the page is gone */ }
    if (esiSeen.error !== '') console.log(`FM_ESI_WATCHER ${esiSeen.error}`);
    await hidePage();
    await engine.stopAll();
    tally.stop(); await aiRig.close();
    done(false, `${name}: ${String((e as Error)?.message ?? e)}`);
  };

  /** A fake of https://images.evetech.net on the plugin session (the only host the plugin is granted besides the Data API): small SVGs for icons and renders, a 404 or a dead connection on request. */
  const imagesFake = {
    icons: 'ok' as 'ok' | '404' | 'offline', render: 'ok' as 'ok' | '404' | 'offline', requests: [] as string[],
    install(ses: Electron.Session): void {
      ses.protocol.handle('https', async (req) => {
        const u = new URL(req.url);
        if (u.host !== 'images.evetech.net') return Response.error();             // no network in tests: any other https request fails as it does offline
        this.requests.push(`${u.pathname}${u.search}`);
        const m = /^\/types\/(\d+)\/(icon|render)$/.exec(u.pathname);
        if (m === null) return new Response('', { status: 404 });
        const kind = m[2] as 'icon' | 'render', mode = kind === 'icon' ? this.icons : this.render;
        if (mode === 'offline') return Response.error();
        if (mode === '404') return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
        const hue = Number(m[1]) % 360;
        const svg = kind === 'icon'
          ? `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue},30%,16%)"/><circle cx="32" cy="32" r="18" fill="none" stroke="hsl(${hue},70%,62%)" stroke-width="6"/><path d="M32 8v48M8 32h48" stroke="hsl(${hue},70%,72%)" stroke-width="4"/></svg>`
          : `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><radialGradient id="g" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#6d7c96"/><stop offset=".6" stop-color="#26334a"/><stop offset="1" stop-color="#0c121d"/></radialGradient></defs><rect width="512" height="512" fill="url(#g)"/><path d="M256 60 300 210 440 270 310 320 300 450 256 400 212 450 202 320 72 270 212 210Z" fill="#9fb0cc" opacity=".85"/></svg>`;
        return new Response(svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' } });   // no-store: the page must ask again after the fake changes its answer
      });
    },
  };
  // Tank helpers (FMR-tank and FMR-tank-rail): the layer columns, the gauges, the rail's width.
  type T = { wrap: number; rail: [number, number]; railPane: [number, number]; stacked: boolean; lay: Array<{ left: number; top: number; width: number }>; gauges: number; meters: number; gh: number[]; oneRow: boolean[]; vOut: boolean[]; hp: string[] };
  const place = async (w: number, h: number): Promise<void> => {
    win.setContentSize(w, h); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: w, height: h } });
    await waitFor(`the page to fill ${w}x${h} (a window manager may have clamped the window: ${JSON.stringify(win.getContentBounds())})`, 8_000, () => js<boolean>(`Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2 && innerWidth === ${w} && innerHeight === ${h}`));
    await sleep(300);
  };
  const measure = (): Promise<T> => js<T>(`(() => {
    const wrap = document.querySelector('.fm-lays'), rail = document.querySelector('.fm-rail'), pane = document.querySelector('.fm-rail-pane') || rail;
    if (!wrap || !rail) throw new Error('no .fm-lays or .fm-rail: the Tank block is not drawn');
    const lays = [...wrap.querySelectorAll(':scope > .fm-lay')], gs = [...wrap.querySelectorAll('.fm-gauge')];
    const r = (e) => e.getBoundingClientRect();
    const ed = document.querySelector('.fm-ed-pane');
    return { wrap: r(wrap).width, rail: [rail.scrollWidth, rail.clientWidth], railPane: [pane.scrollWidth, pane.clientWidth],
      stacked: !!ed && Math.abs(r(ed).left - r(pane).left) < 4,
      lay: lays.map((l) => ({ left: r(l).left, top: r(l).top, width: r(l).width })), gauges: gs.length, meters: gs.filter((g) => g.getAttribute('role') === 'meter' && g.getAttribute('aria-valuemin') === '0' && g.getAttribute('aria-valuemax') === '100' && /^\\d+$/.test(g.getAttribute('aria-valuenow') || '')).length,
      gh: gs.map((g) => r(g).height), oneRow: gs.map((g) => Math.abs((r(g.querySelector('.fm-gauge-bar')).top + r(g.querySelector('.fm-gauge-bar')).height / 2) - (r(g.querySelector('.fm-gauge-v')).top + r(g.querySelector('.fm-gauge-v')).height / 2)) < 5),
      vOut: lays.flatMap((l) => [...l.querySelectorAll('.fm-gauge-v')].map((v) => r(v).right > r(l).right + 0.5 || r(v).left < r(l).left - 0.5)),
      hp: lays.map((l) => l.querySelector('.fm-lay-h b').textContent) };
  })()`);
  const verify = (m: T, what: string): void => {
    if (m.lay.length !== 3) throw new Error(`${what}: ${m.lay.length} layer columns, want 3`);
    if (m.gauges !== 12 || m.meters !== 12) throw new Error(`${what}: ${m.gauges} gauges and ${m.meters} proper meters (role, aria-valuemin 0, aria-valuemax 100, whole aria-valuenow), want 12 and 12`);
    if (m.rail[0] > m.rail[1] || m.railPane[0] > m.railPane[1]) throw new Error(`${what}: the rail scrolls sideways (rail ${m.rail.join('/')}, pane ${m.railPane.join('/')})`);
    // Side by side at every width the check reaches, the narrowest rail included: one top, left to right without overlap, and no gauge value sticks out of its column.
    if (Math.max(...m.lay.map((l) => l.top)) - Math.min(...m.lay.map((l) => l.top)) > 2) throw new Error(`${what}: the three columns do not share a top (${m.lay.map((l) => l.top.toFixed(1)).join(', ')}) at a wrapper of ${m.wrap.toFixed(0)} px`);
    if (!(m.lay[0]!.left < m.lay[1]!.left && m.lay[1]!.left < m.lay[2]!.left)) throw new Error(`${what}: the columns do not run left to right (${m.lay.map((l) => l.left.toFixed(1)).join(', ')})`);
    if (!(m.lay[0]!.left + m.lay[0]!.width <= m.lay[1]!.left + 1 && m.lay[1]!.left + m.lay[1]!.width <= m.lay[2]!.left + 1)) throw new Error(`${what}: the columns overlap (${m.lay.map((l) => `${l.left.toFixed(1)}+${l.width.toFixed(1)}`).join(', ')})`);
    if (m.vOut.length !== 12 || m.vOut.some((o) => o)) throw new Error(`${what}: ${m.vOut.filter((o) => o).length} of ${m.vOut.length} gauge values stick out of their column at a wrapper of ${m.wrap.toFixed(0)} px`);
    if (Math.max(...m.lay.map((l) => l.width)) - Math.min(...m.lay.map((l) => l.width)) > 2) throw new Error(`${what}: the three columns differ in width (${m.lay.map((l) => l.width.toFixed(1)).join(', ')})`);
    if (m.wrap >= 390 && (m.gh.some((h) => h > 16.5) || m.oneRow.some((o) => !o))) throw new Error(`${what}: a gauge is not one line at a wrapper of ${m.wrap.toFixed(0)} px (heights ${m.gh.map((h) => h.toFixed(1)).join(', ')})`);
    if (m.wrap < 390 && m.wrap >= 100 && m.oneRow.some((o) => o)) throw new Error(`${what}: a gauge is on one row at a wrapper of ${m.wrap.toFixed(0)} px, want key and value over the bar under 390 px`);
  };
  const info = (what: string, m: T): void => console.log(`INFO tank ${what}: wrapper=${m.wrap.toFixed(1)} columns=${m.lay.map((l) => `${l.left.toFixed(0)}+${l.width.toFixed(1)}`).join(' ')} gauge h=${Math.min(...m.gh).toFixed(1)}..${Math.max(...m.gh).toFixed(1)} stacked=${m.stacked} rail=${m.rail.join('/')} hp=${m.hp.join(' | ')}`);
  /** Runs FN with the light scheme on the page, written the way applyTheme writes it (as FMR-tank does), and puts the dark one back. */
  const LIGHT_VARS = { '--fm-window': '#dce0e8', '--fm-bg': '#eff1f5', '--fm-surface': '#e6e9ef', '--fm-raised': '#ccd0da', '--fm-line': '#acb0be', '--fm-text': '#4c4f69', '--fm-text-muted': '#5c5f77', '--fm-text-dim': '#6c6f85', '--fm-ok': '#40a02b', '--fm-warn': '#df8e1d', '--fm-bad': '#d20f39', '--fm-own': '#1e66f5' };
  async function inLight(fn: () => Promise<void>): Promise<void> {
    const was = await js<Record<string, string>>(`Object.fromEntries(Object.keys(${JSON.stringify(LIGHT_VARS)}).map((k) => [k, document.documentElement.style.getPropertyValue(k)]))`);
    await js(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(LIGHT_VARS)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.setProperty('color-scheme', 'light'); document.querySelector('.fm').setAttribute('data-scheme', 'light'); })()`);
    await sleep(300);
    try { await fn(); }
    finally { await js(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(was)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.setProperty('color-scheme', 'dark'); document.querySelector('.fm').setAttribute('data-scheme', 'dark'); })()`); await sleep(200); }
  }
  let good = '';
  const checks: [string, () => Promise<void>][] = [
    ['FMR-engine', async () => {
      current = 'FMR-engine';
      await esiPhase;                                  // the FMR-esi watcher lets the held-back engine go (it always does, also when it failed)
      await waitFor('the page ready', 20_000, () => host.isReady(ID));
      const status = (): Promise<string> => js<string>(`([...document.querySelectorAll('.fm-status')].map((e) => e.innerText).join(' ') || document.body.innerText).trim()`);
      try { await waitFor('Engine: ready in the status line', 40_000, async () => (await status()).includes('Engine: ready')); }
      catch (e) { throw new Error(`${String((e as Error).message)}; the status line says "${await status()}" (a shipped manifest without the fit permission leaves the engine unavailable)`); }
      if (/demo numbers/i.test(await page())) throw new Error('the page shows the demo numbers text (Engine: demo numbers): this is a development build');
    }],
    ['FMR-names', async () => {
      current = 'FMR-names';
      await importEft(GOOD, 1);
      await waitFor('the Open button of the toast', 5_000, () => clickText('.fm-toast button', 'Open'));
      await openFit('FMR good');
      await waitFor('the editor with the fit', 20_000, async () => (await editor()).includes('Rocket Launcher II'));
      await waitFor('the numbers of the fit', 20_000, async () => /\bEHP\b/.test(await editor()) && /Capacity\n[\d,.]+ GJ/.test(await editor()));
      await waitFor('the verdict badge', 20_000, async () => /Can fly|Does not fit/.test(await editor()));
      good = await editor();
      for (const m of GOOD_MODULES) if (!good.includes(m)) throw new Error(`the module name "${m}" is not on the page`);
      const whole = await page();
      if (/unknown item/i.test(whole)) throw new Error('the page says "Unknown item"');
      if (process.env.EVECYNO_FM_DUMP) console.log('FM_DUMP', JSON.stringify(good));
    }],
    ['FMR-fits', async () => {
      current = 'FMR-fits';
      if (!good.includes('Can fly')) throw new Error('the valid Hawk is not marked "Can fly"');
      if (/does not fit/i.test(good)) throw new Error('the valid Hawk is shown as "Does not fit"');
      const rail = (re: RegExp, what: string): number => {
        const m = re.exec(good);
        const n = m === null ? NaN : Number(m[1].replace(/,/g, ''));
        if (!(n > 0)) throw new Error(`${what} is not a positive number (${m?.[0]?.replace(/\n/g, ' ') ?? 'row missing'})`);
        return n;
      };
      const dps = rail(/DAMAGE\n([\d,.]+) DPS/, 'DAMAGE DPS');
      const ehp = rail(/TANK\n([\d,.]+) EHP/, 'TANK EHP');
      const cap = rail(/Capacity\n([\d,.]+) GJ/, 'CAPACITOR capacity');
      const rech = rail(/Recharge time\n([\d,.]+) s/, 'CAPACITOR recharge');
      if (/NaN|undefined|Infinity|\bnull\b/.test(good)) throw new Error(`the rail holds NaN, undefined, Infinity or null: ${/.{0,30}(NaN|undefined|Infinity|\bnull\b).{0,30}/.exec(good)?.[0]}`);
      console.log(`INFO dps=${dps} ehp=${ehp} capacity=${cap} recharge=${rech}`);
    }],
    ['FMR-ring', async () => {
      current = 'FMR-ring';
      type M = { ring: number; ringH: number; edge: number; stage: [number, number]; slots: number; tier: number; chg: number; dx: number; dy: number; inside: boolean; body: [number, number]; stacked: boolean; bar: number };
      const measure = (): Promise<M> => js<M>(`(() => {
        const st = document.querySelector('.fm-stage'), r = document.querySelector('.fm-ring'), bw = document.querySelector('.fm-ed-bw'), sl = document.querySelector('.fm-sl'), bar = document.querySelector('.fm-ohbar');
        if (!st || !r || !bw) throw new Error('no .fm-stage, .fm-ring or .fm-ed-bw: the editor is not in the Ring view');
        const c = getComputedStyle(st), n = (v) => parseFloat(v) || 0, b = st.getBoundingClientRect();
        const w = b.width - n(c.paddingLeft) - n(c.paddingRight) - n(c.borderLeftWidth) - n(c.borderRightWidth);
        const h = b.height - n(c.paddingTop) - n(c.paddingBottom) - n(c.borderTopWidth) - n(c.borderBottomWidth);
        const rb = r.getBoundingClientRect(), t = document.querySelector('.fm-tier-l'), g = document.querySelector('.fm-chg'), bb = bw.getBoundingClientRect(), br = bar.getBoundingClientRect();
        const dx = (rb.left + rb.width / 2) - (b.left + n(c.paddingLeft) + n(c.borderLeftWidth) + w / 2), dy = (rb.top + rb.height / 2) - (b.top + n(c.paddingTop) + n(c.borderTopWidth) + h / 2);
        return { dx, dy, ring: rb.width, ringH: rb.height, edge: c.containerType === 'size' ? Math.min(760, Math.max(160, Math.min(w, h))) : Math.min(560, Math.max(160, w)), stage: [Math.round(w), Math.round(h)],
          inside: rb.left >= b.left - 0.5 && rb.right <= b.right + 0.5 && rb.top >= b.top - 0.5 && rb.bottom <= b.bottom + 0.5, body: [Math.round(bb.width), Math.round(bb.height)], stacked: !!sl && sl.getBoundingClientRect().top >= b.bottom - 1, bar: br.top - rb.bottom,
          slots: document.querySelectorAll('.fm-ring .fm-slot').length, tier: t ? n(getComputedStyle(t).fontSize) : 0, chg: g ? g.getBoundingClientRect().width : 0 };
      })()`);
      const verify = (m: M, what: string): void => {
        if (m.slots === 0) throw new Error(`${what}: the ring has no slots`);
        if (Math.abs(m.ring - m.ringH) > 1) throw new Error(`${what}: the ring is not square (${m.ring} x ${m.ringH})`);
        if (m.ring > m.edge + 1.5 || m.ring < 0.97 * m.edge) throw new Error(`${what}: ring ${m.ring.toFixed(1)} px, stage content ${m.stage.join(' x ')} px, expected 0.97 to 1.0 of ${m.edge.toFixed(1)} px`);
        if (Math.abs(m.dx) > 3 || Math.abs(m.dy) > 3) throw new Error(`${what}: the ring is not centred in the stage (off by ${m.dx.toFixed(1)}, ${m.dy.toFixed(1)} px; ring ${m.ring.toFixed(1)}, stage content ${m.stage.join(' x ')})`);
        if (!m.inside && m.stage[0] >= 160 && m.stage[1] >= 160) throw new Error(`${what}: the ring is not fully inside its stage (ring ${m.ring.toFixed(1)}, stage content ${m.stage.join(' x ')})`);
        if (m.tier < 8 || m.tier > 13.5 || (m.chg > 0 && (m.chg < 6 || m.chg > 40))) throw new Error(`${what}: tier font ${m.tier} px or charge pip/box width ${m.chg} px outside the legible range`)   // a pip bar is 64 % of the slot wide (3 px high, checked in FMR-charge-pips), a No charge box 8..16.5 px, a dense No charge strip like the bar;
        if (m.bar < -1 || m.bar > 40) throw new Error(`${what}: the overheat bar is ${m.bar.toFixed(0)} px below the ring, want it right under it`);
      };
      const info = (what: string, m: M): void => console.log(`INFO ring ${what}: ring=${m.ring.toFixed(1)} stage=${m.stage.join('x')} body=${m.body.join('x')} stacked=${m.stacked} edge=${m.edge.toFixed(1)} off=${m.dx.toFixed(1)},${m.dy.toFixed(1)} bar=${m.bar.toFixed(0)} tierFont=${m.tier} chg=${m.chg.toFixed(1)}`);
      // The view at a given size: the window follows (a window manager may clamp it, so the size reached is asserted), the page fills it, then the layout settles.
      const place = async (w: number, h: number): Promise<void> => {
        win.setContentSize(w, h); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: w, height: h } });
        await waitFor(`the page to fill ${w}x${h} (a window manager may have clamped the window: ${JSON.stringify(win.getContentBounds())})`, 8_000, () => js<boolean>(`Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2 && innerWidth === ${w} && innerHeight === ${h}`));
        await sleep(300);
      };
      await waitFor('the ring view', 10_000, () => has('.fm-ring .fm-slot'));
      await sleep(300);
      const big = await measure(); verify(big, '1280x800'); info('1280x800', big);
      // At the default window the list stays beside the ring (stacking would not give a ring that is at least 10 % larger).
      if (big.stacked) throw new Error(`1280x800: the slot list is under the ring (body ${big.body.join(' x ')}), want it beside the ring`);
      // A desktop window of 917..1174 px is not a narrow layout: the list stays beside the ring when the body is landscape.
      await place(1100, 600);
      const mid = await measure(); verify(mid, '1100x600'); info('1100x600', mid);
      if (mid.stacked) throw new Error(`1100x600: the slot list is under the ring (body ${mid.body.join(' x ')}), want it beside the ring`);
      await shot('fm-editor-1100x600');
      await place(1100, 900);
      const mid2 = await measure(); verify(mid2, '1100x900'); info('1100x900', mid2);
      // 900 px of content is the stacked-pane layout (a scrolling page, the ring follows the width only).
      await place(900, 600);
      const small = await measure(); verify(small, '900x600'); info('900x600', small);
      await shot('fm-editor-900x600');
      // Below 900 px the panes stack in a scrolling page; the overheat bar must never ride into the ring, down to a short and a narrow window.
      for (const [w, h, name] of [[898, 400, ''], [880, 300, ''], [540, 420, ''], [540, 700, 'fm-editor-540x700']] as const) {
        await place(w, h);
        const m = await measure(); verify(m, `${w}x${h}`); info(`${w}x${h}`, m);
        if (name !== '') await shot(name);
      }
      // A tall pane (editor ~620 wide, ~1150 high): the page must fill the view (html/body height), the ring stays centred and takes the pane.
      await place(1340, 1230);
      const tall = await measure(); verify(tall, '1340x1230'); info('1340x1230', tall);
      const pane = await js<number[]>(`(() => { const b = document.querySelector('.fm-ed-pane').getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })()`);
      console.log(`INFO editor pane at 1340x1230: ${pane.join('x')}`);
      if (pane[1]! < 1000) throw new Error(`the editor pane is ${pane[1]} px high in a 1230 px view: the page does not fill the view`);
      // 0.735 (measured 0.741; it was 0.72) since the Implants control of the Fly as strip (implant sets): at a 615 px pane the Implants button (148 px) beside the toggle (57 px) leaves .fm-fly-cur (flex-basis 100% - 8em) no room on the first line, so the strip header wraps to two lines (54 px instead of ~28) as the design says ("the strip wraps, the control stays a button"); the body box drops 1057 -> 1013 and the height-limited ring 479.4 -> 455.9 px = 0.741 x 615, still 74 % of the pane width. Before: 0.75 since the FC disclaimer footer (one 26 px line under the status lines takes 22 px off the body box and the ring follows: 0.76 here); before it 0.77, not 0.8: the design itself gave 0.779 here. Rendered at a 615 px pane with the body box 615 x 1057 (designs ring-scale + hull-icons 42 px stage top + the tags row of
      // library-menus), the design's ring is 479.4 px, 479.4 / 615 = 0.779, the same as the port (479.4 px); without the tags row (body 615 x 1088) the board gives 0.806. The tags row (+30 px) and
      // the picture switch band (+30 px, `.fm-stage{padding-top:42px}`) take height from the height-limited ring; the portrait rule gives the stage 1.15 / 2.15 of the body.
      if (tall.ring < 0.735 * Math.min(tall.body[0], tall.body[1])) throw new Error(`1340x1230: ring ${tall.ring.toFixed(1)} px is below 0.735 x the body box ${tall.body.join(' x ')}: the ring does not fill the pane`);
      if (!tall.stacked) throw new Error('1340x1230: the slot list is beside the ring in a portrait body, want it under the ring');
      // Every fitted slot of the ring is named by its module (aria-label, no title) and shows a marker, not a bare glyph; one tab stop; hover or focus lights the ring slot and its list row together.
      const slots = await js<{ label: string | null; title: string | null; text: string; empty: boolean; tab: string | null; role: string | null }[]>(`[...document.querySelectorAll('.fm-ring .fm-slot')].map(s => ({ label: s.getAttribute('aria-label'), title: s.getAttribute('title'), text: s.firstChild ? s.firstChild.textContent : '', empty: s.classList.contains('is-empty'), tab: s.getAttribute('tabindex'), role: s.getAttribute('role') }))`);
      const fitted = slots.filter(x => !x.empty);
      if (fitted.length !== 11) throw new Error(`${fitted.length} fitted ring slots, want 11 (2 + 3 + 2 + 4... of the Hawk): ${JSON.stringify(fitted)}`);
      const byName = new Map<string, string>();
      for (const x of fitted) {
        if (x.label === null || x.title !== null || !GOOD_MODULES.includes(x.label.split(', ')[0]!)) throw new Error(`a ring slot is not named by its module (aria-label, no title): ${JSON.stringify(x)}`);
        if (x.role !== 'button') throw new Error(`a ring slot is not a button: ${JSON.stringify(x)}`);
        if (x.text.length < 1 || x.text.length > 4 || /^[◆◈+]$/.test(x.text)) throw new Error(`a ring slot shows "${x.text}", want a marker of ${x.label}`);
        const module = x.label.split(', ')[0]!;
        if ((byName.get(module) ?? x.text) !== x.text) throw new Error(`${module} shows two markers`);
        byName.set(module, x.text);
      }
      if (new Set(byName.values()).size !== byName.size) throw new Error(`two different modules show one marker: ${JSON.stringify([...byName])}`);
      if (slots.filter(x => x.tab === '0').length !== 1) throw new Error(`${slots.filter(x => x.tab === '0').length} ring slots in the tab order, want 1 (roving tabindex)`);
      if (slots.filter(x => x.empty).some(x => !/^Empty \w+ slot$/.test(x.label ?? ''))) throw new Error(`an empty ring slot has no name: ${JSON.stringify(slots.filter(x => x.empty))}`);
      const link = await js<{ ring: number; rows: number; tip: string; same: boolean; mark: boolean }>(`(() => { const s = document.querySelector('.fm-ring .fm-slot:not(.is-empty)'); s.focus();
        return { ring: document.querySelectorAll('.fm-ring .fm-slot.is-hot').length, rows: document.querySelectorAll('.fm-slr.is-hot').length, tip: getComputedStyle(s.querySelector('.fm-slot-nm')).display, same: [...document.querySelectorAll('.fm-slr.is-hot .fm-sln')].every(n => s.getAttribute('aria-label').startsWith(n.textContent)), mark: [...document.querySelectorAll('.fm-slr.is-hot .fm-sli')].every(n => n.textContent === s.firstChild.textContent) }; })()`);
      if (link.ring !== 1 || link.rows !== 1 || !link.same || !link.mark || link.tip === 'none') throw new Error(`focus on a ring slot does not light its list row (same name and marker) and show its name: ${JSON.stringify(link)}`);
      const back = await js<number>(`(() => { document.querySelector('.fm-ring .fm-slot:not(.is-empty)').blur(); const r = document.querySelector('.fm-slr:not(.is-empty)'); r.dispatchEvent(new MouseEvent('mouseenter')); const n = document.querySelectorAll('.fm-ring .fm-slot.is-hot').length; r.dispatchEvent(new MouseEvent('mouseleave')); return n; })()`);
      if (back !== 1) throw new Error(`hover on a list row lights ${back} ring slots, want 1`);
      // The arrow keys walk the ring (one tab stop moves), Enter opens the slot's menu and Escape returns the focus to that slot.
      const key = (k: string): Promise<string> => js<string>(`(() => { const a = document.activeElement; a.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return [...document.querySelectorAll('.fm-ring .fm-slot')].indexOf(document.activeElement) + '|' + document.querySelectorAll('.fm-ring .fm-slot[tabindex="0"]').length; })()`);
      await js(`document.querySelector('.fm-ring .fm-slot:not(.is-empty)').focus()`);
      const at = slots.findIndex(x => !x.empty);
      const moved = await key('ArrowRight');
      if (moved !== `${at + 1}|1`) throw new Error(`ArrowRight on ring slot ${at} did not move the focus to slot ${at + 1} with one tab stop (got ${moved})`);
      const slotIndex = `[...document.querySelectorAll('.fm-ring .fm-slot')].indexOf(document.activeElement)`;
      const opened = await js<number>(`(() => { const a = document.activeElement; a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return ${slotIndex}; })()`);
      if (opened < 0) throw new Error('Enter on a ring slot: the focus left the ring');
      await waitFor('the slot menu', 5_000, () => has('[role="menu"]'));
      await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await waitFor('the focus back on the ring slot', 5_000, async () => (await js<number>(slotIndex)) === opened);
      // Screenshots of the real page for review (EVECYNO_FM_SHOTS=<dir>, default tmp/fm-shots).
      for (const [name, w, h] of [['fm-editor-tall-1340x1230', 1340, 1230], ['fm-editor-wide', 1900, 1000]] as const) {
        await place(w, h);
        await js(`document.querySelector('.fm-ring .fm-slot:not(.is-empty)').focus()`);
        await sleep(200);
        await shot(name);
      }
      await place(1280, 800);
      await waitFor('the ring to grow back', 5_000, async () => Math.abs((await measure()).ring - big.ring) < 1.5);
    }],
    ['FMR-tank', async () => {
      current = 'FMR-tank';
      // The Tank block draws Shield | Armor | Hull side by side in `.fm-lays`; a gauge is key and value over a bar, and one line from a 390 px wrapper (the container query `fmtank`).
      await waitFor('the Tank layers', 10_000, () => has('.fm-lays .fm-gauge'));
      const reveal = (): Promise<unknown> => js(`document.querySelector('.fm-lays').scrollIntoView({ block: 'center' })`);
      for (const [w, h] of [[900, 600], [1280, 800], [1920, 1000], [700, 900]] as const) {
        await place(w, h);
        await reveal(); await sleep(200);
        const m = await measure(); verify(m, `${w}x${h}`); info(`${w}x${h}`, m);
        if (!m.hp.every((x) => /^[\d,​]+ HP$/.test(x))) throw new Error(`${w}x${h}: a layer HP is not a number with HP: ${JSON.stringify(m.hp)}`);
        await shot(`fm-tank-${w}x${h}`);
      }
      // The light scheme, written the way applyTheme writes it (as FMR-hull does): the bar fills are mixed toward black.
      await place(1280, 800); await reveal();
      const LIGHT = { '--fm-window': '#dce0e8', '--fm-bg': '#eff1f5', '--fm-surface': '#e6e9ef', '--fm-raised': '#ccd0da', '--fm-line': '#acb0be', '--fm-text': '#4c4f69', '--fm-text-muted': '#5c5f77', '--fm-text-dim': '#6c6f85', '--fm-ok': '#40a02b', '--fm-warn': '#df8e1d', '--fm-bad': '#d20f39', '--fm-own': '#1e66f5' };
      const was = await js<Record<string, string>>(`Object.fromEntries(Object.keys(${JSON.stringify(LIGHT)}).map((k) => [k, document.documentElement.style.getPropertyValue(k)]))`);
      await js(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(LIGHT)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.setProperty('color-scheme', 'light'); document.querySelector('.fm').setAttribute('data-scheme', 'light'); })()`);
      await sleep(300);
      try { verify(await measure(), '1280x800 light'); await shot('fm-tank-light-1280x800'); }
      finally { await js(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(was)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.setProperty('color-scheme', 'dark'); document.querySelector('.fm').setAttribute('data-scheme', 'dark'); })()`); }
      await place(1280, 800);
    }],
    // Extra: the rail at its narrowest desktop width (the wrapper near 200 px, three columns still equal) and at 1600x900 (the two-line gauge form just under 390 px).
    ['FMR-tank-rail', async () => {
      current = 'FMR-tank-rail';
      await waitFor('the Tank layers', 10_000, () => has('.fm-lays .fm-gauge'));
      const reveal = (): Promise<unknown> => js(`document.querySelector('.fm-lays').scrollIntoView({ block: 'center' })`);
      const seen: Array<{ w: number; wrap: number }> = [];
      for (let w = 900; w <= 916; w += 2) {
        await place(w, 600); await reveal(); await sleep(150);
        const m = await measure(); verify(m, `${w}x600`); info(`${w}x600`, m);
        seen.push({ w, wrap: m.wrap });
      }
      console.log(`INFO tank-rail wrapper by window width: ${seen.map((s) => `${s.w}=>${s.wrap.toFixed(1)}`).join(' ')}`);
      const near = seen.reduce((a, b) => Math.abs(b.wrap - 220) < Math.abs(a.wrap - 220) ? b : a);
      await place(near.w, 600); await reveal(); await sleep(200);
      const m220 = await measure(); verify(m220, `${near.w}x600 (nearest to a 220 px wrapper)`);
      console.log(`INFO tank-rail nearest to 220: window ${near.w}x600, wrapper ${m220.wrap.toFixed(1)} px, rail ${m220.rail.join('/')}, columns ${m220.lay.map((l) => l.width.toFixed(1)).join(' ')}`);
      await shot(`fm-tank-rail220-${near.w}x600`);
      await place(1600, 900); await reveal(); await sleep(200);
      const wide = await measure(); verify(wide, '1600x900'); info('1600x900', wide);
      if (!(wide.wrap < 390 && wide.wrap >= 300)) throw new Error(`1600x900: the Tank wrapper is ${wide.wrap.toFixed(1)} px, not the 300..390 px of the two-line gauge form (rail ${wide.rail.join('/')}); the state this shot is for cannot be reached at this size`);
      await shot('fm-tank-1600x900');
      await place(1280, 800);
    }],
    ['FMR-overfit', async () => {
      current = 'FMR-overfit';
      await importEft(BAD, 1);
      await openFit('FMR bad');
      await waitFor('the editor with the overfit', 20_000, async () => (await editor()).includes('Capital Shield Extender I'));
      await waitFor('the verdict', 20_000, async () => /does not fit/i.test(await editor()));
      await waitFor('the rail to leave Updating stats', 20_000, async () => !/Updating stats/.test(await editor()));
      const bad = await editor();
      if (!/over by/.test(bad) || !/Launcher hardpoints 7 \/ 4/.test(bad)) throw new Error('the overfit is marked, but no resource is shown over its capacity: ' + JSON.stringify(bad.replace(/\s+/g, ' ').slice(0, 1500)));
      if (bad.includes('Can fly')) throw new Error('the overfit Hawk is marked "Can fly"');
      if (process.env.EVECYNO_FM_DUMP) console.log('FM_DUMP', JSON.stringify(bad));
    }],
    ['FMR-esi', async () => { current = 'FMR-esi'; await esiCheck(); }],
    // With a long library the Why panel must open where the user is looking, inside the viewport, with no scrolling.
    ['FMR-why', async () => {
      current = 'FMR-why';
      const SEED = Array.from({ length: 250 }, (_, i) => [`[Rifter, Seed ${String(i + 1).padStart(3, '0')}]`, '', '', '', '', '', '', `Hobgoblin II x${i + 1}`, ''].join('\n')).join('\n');
      await importEft(SEED, 250); // each fit differs by its drone count: the import merges identical fits
      await waitFor('252 fits in Local', 10_000, async () => /local\s+252\b/i.test(await page()));
      await openFit('FMR bad');
      await waitFor('the over-CPU fit in the editor', 20_000, async () => (await editor()).includes('Capital Shield Extender I'));
      /** The sum of scrollTop over the editor and everything above it: the view must not have scrolled to show the panel. */
      const scrolled = (): Promise<number> => js<number>(`(() => { let n = 0; for (let e = document.querySelector('.fm-ed'); e; e = e.parentElement) n += e.scrollTop; return n; })()`);
      const before = await scrolled();
      await waitFor('a Why button in the rail', 20_000, () => clickText('.fm-rail-pane button', 'Why'));
      await waitFor('the Why panel', 10_000, () => has('.fm-mb'));
      await sleep(400);
      const r = await js<{ top: number; left: number; bottom: number; right: number; vh: number; vw: number; pane: number; rows: number; page: number; ring: number; ringIn: boolean }>(`(() => { const b = document.querySelector('.fm-mb').getBoundingClientRect(), p = document.querySelector('.fm-ed-pane').getBoundingClientRect(), rg = document.querySelector('.fm-ring').getBoundingClientRect(), sg = document.querySelector('.fm-stage').getBoundingClientRect();
        return { top: b.top, left: b.left, bottom: b.bottom, right: b.right, vh: innerHeight, vw: innerWidth, pane: p.bottom, rows: document.querySelectorAll('[role="treeitem"]').length, page: document.scrollingElement.scrollHeight, ring: rg.width, ringIn: rg.left >= sg.left - 0.5 && rg.right <= sg.right + 0.5 && rg.top >= sg.top - 0.5 && rg.bottom <= sg.bottom + 0.5 }; })()`);
      console.log(`INFO why panel ring=${r.ring.toFixed(0)} top=${r.top.toFixed(0)} bottom=${r.bottom.toFixed(0)} viewport=${r.vw}x${r.vh} editorPaneBottom=${r.pane.toFixed(0)} pageHeight=${r.page} treeRows=${r.rows}`);
      await shot('fm-why-open');
      // With the panel open the ring keeps its size (the body box decides the layout, not the whole editor): above the 160 px floor, fully inside its stage.
      if (r.ring <= 160.5 || !r.ringIn) throw new Error(`with the Why panel open the ring is ${r.ring.toFixed(1)} px (inside its stage: ${r.ringIn}), want more than the 160 px floor, fully inside`);
      if (r.top < 0 || r.left < 0 || r.bottom > r.vh + 0.5 || r.right > r.vw + 0.5) throw new Error(`the Why panel is outside the viewport: ${JSON.stringify(r)}`);
      if (r.page > r.vh + 1) throw new Error(`the page is ${r.page} px high in a ${r.vh} px view: the Why panel sits below the fold`);
      if ((await scrolled()) !== before) throw new Error('the view had to scroll to show the Why panel');
      // The same at a laptop window (1100x600): the body keeps a floor, the ring stays above 160 px, the bar sits below it, no slot is clipped, the panel stays inside the view.
      win.setContentSize(1100, 600); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: 1100, height: 600 } });
      await waitFor('the page to fill 1100x600', 8_000, () => js<boolean>(`innerWidth === 1100 && innerHeight === 600 && Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2`));
      await sleep(400);
      const q = await js<{ ring: number; bar: number; clipped: string[]; top: number; bottom: number; right: number; vh: number; vw: number; page: number }>(`(() => { const sg = document.querySelector('.fm-stage').getBoundingClientRect(), rg = document.querySelector('.fm-ring').getBoundingClientRect(), br = document.querySelector('.fm-ohbar').getBoundingClientRect(), pn = document.querySelector('.fm-mb').getBoundingClientRect();
        const clipped = [...document.querySelectorAll('.fm-ring .fm-slot')].filter((s) => { const b = s.getBoundingClientRect(); return b.left < sg.left - 0.5 || b.right > sg.right + 0.5 || b.top < sg.top - 0.5 || b.bottom > sg.bottom + 0.5; }).map((s) => s.getAttribute('aria-label'));
        return { ring: rg.width, bar: br.top - rg.bottom, clipped, top: pn.top, bottom: pn.bottom, right: pn.right, vh: innerHeight, vw: innerWidth, page: document.scrollingElement.scrollHeight }; })()`);
      console.log(`INFO why panel at 1100x600: ring=${q.ring.toFixed(0)} bar=${q.bar.toFixed(0)} panel=${q.top.toFixed(0)}..${q.bottom.toFixed(0)} page=${q.page} clipped=${q.clipped.length}`);
      await shot('fm-why-open-1100x600');
      if (q.ring <= 160.5) throw new Error(`1100x600 with the Why panel open: the ring is ${q.ring.toFixed(1)} px, want more than the 160 px floor`);
      if (q.bar < -1) throw new Error(`1100x600 with the Why panel open: the overheat bar is ${q.bar.toFixed(0)} px into the ring`);
      if (q.clipped.length > 0) throw new Error(`1100x600 with the Why panel open: ring slots outside the stage: ${q.clipped.join(' | ')}`);
      if (q.top < 0 || q.bottom > q.vh + 0.5 || q.right > q.vw + 0.5 || q.page > q.vh + 1) throw new Error(`1100x600 with the Why panel open: the panel leaves the view: ${JSON.stringify(q)}`);
      // The Why sheet at the REAL plugin slot (FULL_VIEW_SLOTS, measured by ui-views): the list (.fm-mb-l) must stay >= 96 px and the ring above its 160 px floor. Every case logs its numbers, pass or fail.
      const ki11: string[] = [];
      const oldText = textZoom.get(), oldSize = win.getContentSize(), oldBounds = host.viewOf(ID)!.getBounds();
      try {
        for (const s of FULL_VIEW_SLOTS) {
          const [cw, ch] = s.css, tag = slotName(s);
          textZoom.set(s.text as TextSize);
          const f = textZoom.factor(), dw = Math.floor(cw * f), dh = Math.floor(ch * f);
          win.setContentSize(Math.max(dw, 1280), Math.max(dh, 800)); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: dw, height: dh } });
          await waitFor(`the page to fill ${cw}x${ch} at text ${s.text} (a window manager may have clamped the window: ${JSON.stringify(win.getContentBounds())})`, 8_000, () => js<boolean>(`innerWidth === ${cw} && innerHeight === ${ch} && Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2`));
          await sleep(600);
          const k = await js<{ list: number | null; sheet: number | null; ringW: number; ringH: number; vh: number; vw: number; x: Record<string, unknown> }>(`(() => { const l = document.querySelector('.fm-mb-l'), m = document.querySelector('.fm-mb'), rg = document.querySelector('.fm-ring').getBoundingClientRect();
            const ed = m ? m.parentElement : document.querySelector('.fm-ed'), bw = document.querySelector('.fm-ed-bw'), st = document.querySelector('.fm-stage'), er = ed.getBoundingClientRect(), sr = st ? st.getBoundingClientRect() : null;
            const below = [...document.querySelectorAll('.fm *')].filter((e) => { const b = e.getBoundingClientRect(); return b.height > 0 && b.top >= er.bottom - 0.5 && e.parentElement && !(e.parentElement.getBoundingClientRect().top >= er.bottom - 0.5 && e.parentElement.closest('.fm') !== e.parentElement); }).map((e) => e.className + ':' + e.getBoundingClientRect().height.toFixed(0));
            const x = { edH: er.height, edScroll: ed.scrollHeight, edClient: ed.clientHeight, head: bw ? bw.getBoundingClientRect().top - er.top : null, bw: bw ? bw.getBoundingClientRect().height : null, stageH: sr ? sr.height : null, stageW: sr ? sr.width : null, sheetHead: m && l ? m.getBoundingClientRect().height - l.getBoundingClientRect().height : null, sheetBottom: m ? m.getBoundingClientRect().bottom : null, innerH: innerHeight, below: Math.max(0, innerHeight - er.bottom), belowEls: below.slice(0, 8) };
            const covering = !!m && m.classList.contains('is-sheet') && getComputedStyle(m).position === 'absolute', why = [...document.querySelectorAll('.fm-rail-pane button')].find((b) => b.textContent.trim() === 'Why');
            x.covering = covering; x.bwInert = !!bw && bw.inert === true; x.whyInInert = why ? why.closest('[inert]') !== null : null;
            return { list: l ? l.getBoundingClientRect().height : null, sheet: m ? m.getBoundingClientRect().height : null, ringW: rg.width, ringH: rg.height, vh: innerHeight, vw: innerWidth, x }; })()`);
          console.log(`INFO why sheet at slot ${tag}: viewport=${k.vw}x${k.vh} list(.fm-mb-l)=${k.list === null ? 'missing' : k.list.toFixed(1)} sheet(.fm-mb)=${k.sheet === null ? 'missing' : k.sheet.toFixed(1)} ring(.fm-ring)=${k.ringW.toFixed(1)}x${k.ringH.toFixed(1)} want list>=96 ringH>160 K11=${JSON.stringify(k.x)}`);
          await shot(`fm-why-slot-${tag}`);
          if (k.list === null || k.list < 96) ki11.push(`slot ${tag} (${cw}x${ch} css) with the Why sheet open: the list (.fm-mb-l) is ${k.list === null ? 'missing' : k.list.toFixed(1) + ' px'}, want at least 96 px (KI-11)`);
          if (k.x.covering === true && (k.x.bwInert !== true || k.x.whyInInert === true)) ki11.push(`slot ${tag}: the sheet covers the editor body, but the body is ${k.x.bwInert === true ? '' : 'not '}inert and the rail Why button is ${k.x.whyInInert === true ? '' : 'not '}inside an inert subtree`);
          if (k.ringH <= 160) ki11.push(`slot ${tag} with the Why sheet open: the ring is ${k.ringH.toFixed(1)} px high, want more than the 160 px floor`);
        }
      } finally {
        textZoom.set(oldText); win.setContentSize(oldSize[0], oldSize[1]); host.placeView(ID, { win, bounds: oldBounds });
        // the next step starts on a settled view: the plugin viewport is back at the size of the placed bounds
        // innerWidth/innerHeight are CSS px; the bounds are DIP: at a text size other than 100% they differ by the zoom factor
        const want = textZoom.cssSize(oldBounds);
        await waitFor('the view back at its earlier size', 5_000, async () => JSON.stringify(host.viewOf(ID)!.getBounds()) === JSON.stringify(oldBounds)
          && (await host.evalIn(ID, `Math.abs(innerWidth - ${want.width}) <= 1 && Math.abs(innerHeight - ${want.height}) <= 1`)) === true).catch((e: unknown) => console.warn(`WARN KI-11 restore: ${String((e as Error)?.message ?? e)}`));
      }
      if (ki11.length > 0) throw new Error(ki11.join('; '));
    }],
    ['FMR-hull', async () => {
      current = 'FMR-hull';
      const ses = host.viewOf(ID)!.webContents.session;
      ses.protocol.unhandle('https');                                    // the offline handler of the other checks goes, the fake image server comes
      if (process.env.FM_NOFAKE !== '1') imagesFake.install(ses); else ses.protocol.handle('https', () => Response.error());
      const refusedBefore = host.blockedCount(ID);
      try {
      let stepName = 'start';
      const J = <T>(code: string): Promise<T> => host.evalIn(ID, code).then((v) => v as T).catch((e: unknown) => { throw new Error(`${stepName}: ${String((e as Error)?.message ?? e)} in ${code.replace(/\s+/g, ' ').slice(0, 160)}`); });
      /** What the hull picture, the switch and the chips look like now: appended to the message of a wait that ran out. */
      const state = async (): Promise<string> => { try { return await host.evalIn(ID, `JSON.stringify({ pressed: [...document.querySelectorAll('.fm-hull-mode')].map((b) => b.dataset.mode + '=' + b.getAttribute('aria-pressed')), imgs: [...document.querySelectorAll('.fm-hull-img')].map((i) => [i.className, i.getAttribute('src'), i.complete, i.naturalWidth]), note: document.querySelector('.fm-hull-note')?.textContent ?? null, slots: document.querySelectorAll('.fm-ring .fm-slot:not(.is-empty)').length, mico: [...document.querySelectorAll('.fm-ring .fm-mico')].map((i) => [i.getAttribute('src'), i.complete, i.naturalWidth, i.className]).slice(0, 3) })`) as string; } catch (e) { return `(no state: ${String(e)})`; } };
      const place = async (w: number, h: number): Promise<void> => {
        win.setContentSize(w, h); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: w, height: h } });
        await waitFor(`the page to fill ${w}x${h}`, 8_000, () => J<boolean>(`Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2 && innerWidth === ${w} && innerHeight === ${h}`));
        await sleep(300);
      };
      type Geo = { R: number; bands: Record<string, { n: number; spread: number; mean: number; near: number; far: number }>; hull: { dx: number; dy: number; w: number; h: number; loaded: boolean; src: string; star: boolean };
        labelHits: string[]; labelOut: string[]; chipOverlaps: string[]; slotW: number[]; ed: [number, number]; view: [number, number] };
      const geo = (forceBad = false): Promise<Geo> => J<Geo>(`(() => {
        const forced = ${forceBad} ? [...document.querySelectorAll('.fm-ring .fm-slot:not(.is-bad)')] : [];
        for (const s of forced) s.classList.add('is-bad');      // the over-fit badge sticks out of its chip: measure it on every chip
        const ring = document.querySelector('.fm-ring'), rb = ring.getBoundingClientRect(), R = rb.width, cx = rb.left + R / 2, cy = rb.top + R / 2;
        const near = (b) => { const x = Math.max(b.left - cx, 0, cx - b.right), y = Math.max(b.top - cy, 0, cy - b.bottom); return Math.hypot(x, y); };
        const far = (b) => Math.max(...[[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom]].map(([x, y]) => Math.hypot(x - cx, y - cy)));
        const bands = {};
        for (const s of ring.querySelectorAll('.fm-slot')) {
          const b = s.getBoundingClientRect(), t = s.dataset.tier, r = Math.hypot(b.left + b.width / 2 - cx, b.top + b.height / 2 - cy);
          const o = bands[t] ??= { rs: [], near: 1e9, far: 0 };
          o.rs.push(r); o.near = Math.min(o.near, near(b)); o.far = Math.max(o.far, far(b));
        }
        const out = {};
        for (const [t, o] of Object.entries(bands)) out[t] = { n: o.rs.length, spread: Math.max(...o.rs) - Math.min(...o.rs), mean: o.rs.reduce((a, b) => a + b, 0) / o.rs.length, near: o.near, far: o.far };
        const sl0 = [...ring.querySelectorAll('.fm-slot')], slots = sl0.map((s) => s.getBoundingClientRect());
        const labelHits = [], labelOut = [];
        for (const l of ring.querySelectorAll('.fm-tier-l')) {
          if (getComputedStyle(l).display === 'none') continue;
          const b = l.getBoundingClientRect();
          const hit = slots.findIndex((s) => b.left < s.right && b.right > s.left && b.top < s.bottom && b.bottom > s.top);
          if (hit >= 0) { const s = slots[hit]; labelHits.push(l.textContent + ' over ' + sl0[hit].dataset.tier + hit + ' (label ' + [b.left, b.top, b.right, b.bottom].map((v) => Math.round(v - cx)).join(',') + ' slot ' + [s.left, s.top, s.right, s.bottom].map((v) => Math.round(v - cx)).join(',') + ' from the ring centre)'); }
          if (l.dataset.tier !== 'r' && near(b) < R * .465 - 1.5) labelOut.push(l.textContent + ' ' + (near(b) / R).toFixed(3));
        }
        const chipOverlaps = [], sl = [...ring.querySelectorAll('.fm-slot')];
        const px = (v) => parseFloat(v) || 0;
        const badges = sl.map((s, i) => { if (!s.classList.contains('is-bad')) return null; const cs = getComputedStyle(s, '::before'), b = slots[i]; return { left: b.right - px(cs.right) - px(cs.width), right: b.right - px(cs.right), top: b.top + px(cs.top), bottom: b.top + px(cs.top) + px(cs.height) }; });
        badges.forEach((bd, i) => { if (bd) for (let j = 0; j < sl.length; j++) { const b = slots[j]; if (j !== i && bd.left < b.right - 0.01 && bd.right > b.left + 0.01 && bd.top < b.bottom - 0.01 && bd.bottom > b.top + 0.01) chipOverlaps.push('badge of ' + sl[i].dataset.tier + i + ' over ' + sl[j].dataset.tier + j); } });
        for (let i = 0; i < sl.length; i++) for (let j = i + 1; j < sl.length; j++) { const a = slots[i], b = slots[j]; if (a.left < b.right - 0.01 && a.right > b.left + 0.01 && a.top < b.bottom - 0.01 && a.bottom > b.top + 0.01) chipOverlaps.push(sl[i].dataset.tier + i + '/' + sl[j].dataset.tier + j); }
        for (const s of forced) s.classList.remove('is-bad');
        const hi = ring.querySelector('.fm-hull-img'), hb = (ring.querySelector('.fm-hull') ?? ring.querySelector('.fm-hullsvg')).getBoundingClientRect();
        const ed = document.querySelector('.fm-ed-pane').getBoundingClientRect();
        return { R, bands: out, hull: { dx: hb.left + hb.width / 2 - cx, dy: hb.top + hb.height / 2 - cy, w: hb.width, h: hb.height, loaded: !!hi && hi.complete && hi.naturalWidth > 0, src: hi ? hi.getAttribute('src') : '', star: !!ring.querySelector('.fm-hullsvg') },
          labelHits, labelOut, chipOverlaps, slotW: [...ring.querySelectorAll('.fm-slot')].map((s) => Math.round(s.getBoundingClientRect().width * 10) / 10), ed: [Math.round(ed.width), Math.round(ed.height)], view: [innerWidth, innerHeight] };
      })()`);
      /** The band rules (2026-11-07): one radius per group within 2 px, the main groups on one band, no box on the dotted track, the outer circle, the hull or a label. */
      const verifyBands = (g: Geo, what: string, full = false): void => {
        const R = g.R;
        for (const [t, b] of Object.entries(g.bands)) if (b.spread > 2) throw new Error(`${what}: the ${t} slots sit on uneven radii (spread ${b.spread.toFixed(1)} px, mean ${b.mean.toFixed(1)})`);
        const main = ['h', 'm', 'l'].map((t) => g.bands[t]).filter((b) => b !== undefined);
        for (const b of main) if (Math.abs(b.mean - 0.385 * R) > 2 || b.near < 0.305 * R - 0.5 || b.far > 0.465 * R) throw new Error(`${what}: a main slot group leaves its band: mean ${b.mean.toFixed(1)} (want ${(0.385 * R).toFixed(1)}), nearest ${(b.near / R).toFixed(3)}, farthest ${(b.far / R).toFixed(3)} of the ring edge (want .305 to .465)`);
        const rig = g.bands['r'];
        if (rig !== undefined && (Math.abs(rig.mean - 0.215 * R) > 2 || rig.far > 0.29 * R || rig.near < 0.16 * R - 0.5)) throw new Error(`${what}: the rig slots leave their band: mean ${rig.mean.toFixed(1)} (want ${(0.215 * R).toFixed(1)}), nearest ${(rig.near / R).toFixed(3)}, farthest ${(rig.far / R).toFixed(3)} (want .16 to .29)`);
        if (g.labelHits.length > 0) throw new Error(`${what}: a tier label covers a slot: ${g.labelHits.join(', ')}`);
        if (g.labelOut.length > 0) throw new Error(`${what}: a tier label touches the outer circle: ${g.labelOut.join(', ')}`);
        if (Math.abs(g.hull.dx) > 2 || Math.abs(g.hull.dy) > 2) throw new Error(`${what}: the hull is not centred in the ring (off by ${g.hull.dx.toFixed(1)}, ${g.hull.dy.toFixed(1)} px)`);
        if (g.hull.w > 0.32 * R + 1 || g.hull.w < 0.2 * R) throw new Error(`${what}: the hull picture is ${g.hull.w.toFixed(0)} px wide in a ${R.toFixed(0)} px ring (want about .32 of it)`);
        if (g.chipOverlaps.length > 0) throw new Error(`${what}: slot chips overlap: ${g.chipOverlaps.join(', ')}`);
        if (g.slotW.some((w) => w < 0.045 * R - 1 || w > 0.092 * R + 1)) throw new Error(`${what}: a slot chip is not .045 to .092 of the ring: ${g.slotW.join(' ')}`);
        if (full && g.slotW.some((w) => w < 0.07 * R - 1)) throw new Error(`${what}: a small fit must keep the full chip size (.07 to .092 of the ring): ${g.slotW.join(' ')}`);
      };
      /** Focus every fitted ring slot in turn: its tip is shown (a crowded ring takes the least-cost place), inside the stage, off every other filled slot and off the picture switch and the bar (it may cover an empty chip or the hull); only one slot has a tip. Returns how many slots had no tip. */
      const verifyTips = async (what: string, all: boolean): Promise<number> => {
        const keys = await J<number>(`document.querySelectorAll('.fm-ring .fm-slot:not(.is-empty)').length`);
        let hidden = 0, covering = 0;
        for (let i = 0; i < keys; i++) {
          const r = await J<{ tips: number; tip: boolean; hit: string; inside: boolean; name: string; gap: number; ring: number; where: string }>(`(() => { const s = document.querySelectorAll('.fm-ring .fm-slot:not(.is-empty)')[${i}]; s.focus();
            const all = [...document.querySelectorAll('.fm-ring .fm-slot')], tips = all.filter((x) => x.classList.contains('is-tip')), nm = s.querySelector('.fm-slot-nm');
            const shown = s.classList.contains('is-tip') && nm && getComputedStyle(nm).display !== 'none';
            if (!shown) return { tips: tips.length, tip: false, hit: '', inside: true, name: s.getAttribute('aria-label'), gap: 0, ring: 0, where: '' };
            const t = nm.getBoundingClientRect(), st = document.querySelector('.fm-stage').getBoundingClientRect(), sb = s.getBoundingClientRect();
            const boxes = [...all.filter((x) => x !== s && !x.classList.contains('is-empty')), document.querySelector('.fm-ohbar'), document.querySelector('.fm-hull-pick')].filter(Boolean).map((x) => [x.getAttribute('aria-label') ?? x.className, x.getBoundingClientRect()]);
            const hit = boxes.filter(([, b]) => t.left < b.right && t.right > b.left && t.top < b.bottom && t.bottom > b.top).map(([n]) => n).join(' | ');
            const gap = Math.max(0, t.left - sb.right, sb.left - t.right, t.top - sb.bottom, sb.top - t.bottom); const rg = document.querySelector('.fm-ring').getBoundingClientRect(); const where = 'slot centre ' + Math.round(sb.left + sb.width / 2 - rg.left - rg.width / 2) + ',' + Math.round(sb.top + sb.height / 2 - rg.top - rg.height / 2) + ' tip ' + Math.round(t.width) + 'x' + Math.round(t.height) + ' at ' + Math.round(t.left + t.width / 2 - rg.left - rg.width / 2) + ',' + Math.round(t.top + t.height / 2 - rg.top - rg.height / 2) + ' stage ' + Math.round(st.left - rg.left) + ',' + Math.round(st.top - rg.top) + ',' + Math.round(st.right - rg.left) + ',' + Math.round(st.bottom - rg.top); return { tips: tips.length, tip: true, hit, gap, where, ring: document.querySelector('.fm-ring').getBoundingClientRect().width, inside: t.left >= st.left - 0.5 && t.right <= st.right + 0.5 && t.top >= st.top - 0.5 && t.bottom <= st.bottom + 0.5, name: s.getAttribute('aria-label') }; })()`);
          if (r.tips > 1) throw new Error(`${what}: ${r.tips} name tips at once`);
          if (!r.tip) { hidden++; continue; }
          if (r.hit !== '') {
            // a crowded ring has no free place within reach of every chip: the tip then covers the least costly thing there (an empty chip, then a filled chip), never the controls
            if (/Overheat|fm-hull-pick|fm-hull-seg/.test(r.hit)) throw new Error(`${what}: the tip of "${r.name}" covers the controls: ${r.hit}`);
            covering++;
          }
          if (!r.inside) throw new Error(`${what}: the tip of "${r.name}" leaves the stage`);
          if (r.ring >= 240 && r.gap > Math.max(12, 0.08 * r.ring) + 1.5) throw new Error(`${what}: the tip of "${r.name}" floats ${r.gap.toFixed(0)} px off its chip (at most ${Math.max(12, 0.08 * r.ring).toFixed(0)}); ${r.where}`);
          if (!all) break;
        }
        await J(`document.activeElement && document.activeElement.blur()`);
        console.log(`INFO tips ${what}: ${covering} of ${keys} cover a filled chip (no clear place within reach)`);
        if (covering > Math.ceil(keys * 0.4)) throw new Error(`${what}: ${covering} of ${keys} tips cover a filled chip`);
        return hidden;
      };
      // the large size: window 2560x1440 (the screen may clamp it: the achieved size is asserted), the view 2470 px wide
      let ownerOk = true;
      const tag = (): string => (ownerOk ? 'owner' : 'wide');
      const placeOwner = async (): Promise<void> => {
        win.setContentSize(2560, 1440);
        await sleep(400);
        const cb = win.getContentBounds();
        console.log(`INFO owner window: asked 2560x1440, content ${cb.width}x${cb.height}`);
        if (cb.width < 2470 || cb.height < 1250) {
          ownerOk = false;
          console.log(`INFO owner-size steps run at 1340x1230 instead: this display gives ${cb.width}x${cb.height} and the owner's size needs 2470x1250 or more (run under scripts/headless.sh, a 2560x1440 display); the shots are named fm-hull-wide-*`);
          await place(1340, 1230);
          return;
        }
        ownerOk = true;
        const w = 2470, h = cb.height;
        host.placeView(ID, { win, bounds: { x: 0, y: 0, width: w, height: h } });
        await waitFor(`the page to fill ${w}x${h}`, 8_000, () => J<boolean>(`innerWidth === ${w} && innerHeight === ${h} && Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2`));
        await sleep(400);
      };
      const reopenGood = async (what = 'after a reload'): Promise<void> => {
        await waitFor('the page ready', 20_000, () => host.isReady(ID));
        await waitFor('the library to show', 30_000, () => has('[role="treeitem"]'));
        for (let k = 0; ; k++) { try { await openFit('FMR good'); break; } catch (e) { if (k >= 3) throw e; await sleep(2000); } }   // a page just reloaded may still be filling its tree
        await waitFor('the ring of the Hawk', 20_000, () => has('.fm-ring .fm-slot:not(.is-empty)'));
        await sleep(500);
        await charRowOk(what);
      };
      /** After a page load the character row (the host may be busy for a moment after a reload) must come to a read: never "Not read", never "ESI 0", never an ESI blame for a host-call failure. */
      const charRowOk = async (what: string): Promise<void> => {
        const rowJs = `(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => x.textContent.includes(${JSON.stringify(ESI_CHAR_NAME)})); return e ? e.innerText : ''; })()`;
        await waitFor(`the character row (${what})`, 30_000, async () => {
          if ((await J<string>(rowJs)) !== '') return true;
          await J(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => x.textContent.includes('My characters')); if (e && e.getAttribute('aria-expanded') === 'false') e.click(); })()`);
          return false;
        });
        await J(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => x.textContent.includes(${JSON.stringify(ESI_CHAR_NAME)})); if (e) e.click(); })()`);      // a click reads the character
        const bad = /Not read|ESI 0|ESI: 0|Could not read/;
        for (let i = 0; i < 16; i++) {
          const text = (await J<string>(rowJs)) + '\n' + (await J<string>(`document.body.innerText`));
          if (/ESI 0|Could not read fittings/.test(text)) throw new Error(`${what}: after the page load the page says "${(/ESI 0|Could not read fittings[^\n]*/.exec(text) ?? [''])[0]}": a busy host must be asked again, not shown as an ESI failure`);
          if (i >= 6 && !bad.test(await J<string>(rowJs))) return;
          await sleep(500);
        }
        throw new Error(`${what}: the character row still says: ${(await J<string>(rowJs)).replace(/\s+/g, ' ')}`);
      };
      const loadedIcons = (): Promise<{ n: number; pic: number; chips: number; rows: number; rowsPic: number; initials: boolean; names: boolean }> => J(`(() => { const sl = [...document.querySelectorAll('.fm-ring .fm-slot:not(.is-empty)')], rows = [...document.querySelectorAll('.fm-slr:not(.is-empty) .fm-sli')].filter((c) => c.querySelector('.fm-mico') || c.classList.contains('is-pic'));
        return { n: sl.length, pic: sl.filter((s) => { const i = s.querySelector('.fm-mico'); return i && i.classList.contains('is-pic') && i.complete && i.naturalWidth > 0 && getComputedStyle(i).opacity === '1'; }).length, chips: sl.filter((s) => s.querySelector('.fm-mico')).length,
          rows: rows.length, rowsPic: rows.filter((c) => { const i = c.querySelector('.fm-mico'); return i && i.classList.contains('is-pic') && i.naturalWidth > 0; }).length,
          initials: sl.every((s) => s.firstChild && s.firstChild.textContent.length >= 1 && s.firstChild.textContent.length <= 4), names: sl.every((s) => (s.getAttribute('aria-label') ?? '').length > 3) }; })()`);

      // ---- 1: the silhouette and the icons, with a fake server that answers ----
      await place(1280, 800);
      // a page remembers the pictures that failed while the earlier checks ran offline: this check starts on a fresh page
      imagesFake.requests.length = 0;
      await J(`location.reload()`);
      await sleep(1500);
      await reopenGood();
      await openFit('FMR good');
      await waitFor('the hull picture switch', 10_000, () => has('.fm-hull-mode'));
      await J(`(() => { try { localStorage.removeItem('fm.hullMode'); } catch (e) { /* none */ } })()`);       // the profile outlives a run: no saved mode from an earlier one
      // a page opened with a mode saved as "render" is put back to the default (the default itself is asserted by the unit tests)
      if ((await J<string>(`document.querySelector('.fm-hull-mode[data-mode="render"]').getAttribute('aria-pressed')`)) === 'true') { await J(`document.querySelector('.fm-hull-mode[data-mode="silhouette"]').click()`); await sleep(300); }
      await waitFor('the ring of the Hawk', 20_000, () => has('.fm-ring .fm-slot:not(.is-empty)'));
      await waitFor('the silhouette loaded', 10_000, () => J<boolean>(`(() => { const i = document.querySelector('.fm-hull-img.is-sil'); return !!i && i.complete && i.naturalWidth > 0; })()`));
      await waitFor('the icons loaded in the ring chips', 15_000, async () => { const i = await loadedIcons(); return i.n > 0 && i.pic === i.n; }).catch(async (e) => { throw new Error(`${String((e as Error).message)}; ${await state()}`); });
      let g = await geo();
      if (g.hull.star) throw new Error('the Hawk shows the generic star, not its silhouette');
      if (g.hull.src !== 'hulls/11379.svg') throw new Error(`the hull picture is "${g.hull.src}", want hulls/11379.svg (the Hawk)`);
      verifyBands(g, '1280x800', true); console.log(`INFO bands 1280x800: ${JSON.stringify(Object.fromEntries(Object.entries(g.bands).map(([k, v]) => [k, `${v.n}x r=${(v.mean / g.R).toFixed(3)} spread=${v.spread.toFixed(2)} near=${(v.near / g.R).toFixed(3)} far=${(v.far / g.R).toFixed(3)}`])))} ring=${g.R.toFixed(0)}`);
      stepName = 'loadedIcons'; let icons = await loadedIcons();
      if (!icons.initials || !icons.names) throw new Error(`the chips lost their initials or names: ${JSON.stringify(icons)}`);
      await waitFor('the icons in the list rows', 10_000, async () => { const i = await loadedIcons(); return i.rows > 0 && i.rowsPic === i.rows; });
      stepName = 'icon ids'; const iconReq = imagesFake.requests.filter((u) => /\/icon\?size=64$/.test(u));
      const ids = await J<number[]>(`[...new Set([...document.querySelectorAll('.fm-ring .fm-mico')].map((i) => Number(/types\\/(\\d+)\\/icon/.exec(i.getAttribute('src'))[1])))]`);
      for (const id of ids) if (!iconReq.includes(`/types/${id}/icon?size=64`)) throw new Error(`the fake image server never got /types/${id}/icon?size=64 (the CSP or the network grant refused it)`);
      for (const u of imagesFake.requests) if (!/^\/types\/\d+\/(icon\?size=64|render\?size=512)$/.test(u)) throw new Error(`a request left the plugin with an unexpected URL: ${u} (of ${imagesFake.requests.length})`);
      stepName = 'tips 1280x800'; const hidden0 = await verifyTips('1280x800', true); console.log(`INFO tips 1280x800: ${hidden0} slot(s) with no tip`);
      if (hidden0 > 0) throw new Error(`1280x800: ${hidden0} slot(s) show no name tip (a crowded ring must take the least-cost place)`);
      await shot('fm-hull-sil-icons-1280x800');
      stepName = 'owner size';
      // ---- the large size ----
      await placeOwner();
      g = await geo();
      console.log(`INFO owner size: view ${g.view.join('x')}, editor pane ${g.ed.join('x')}, ring ${g.R.toFixed(0)}`);
      verifyBands(g, tag() + ' size', true); icons = await loadedIcons();
      if (icons.pic !== icons.n || icons.n < 9) throw new Error(`owner size: icons ${icons.pic} of ${icons.n} loaded`);
      const hiddenOwner = await verifyTips('owner size', true);
      if (g.R >= 500 && hiddenOwner > 0) throw new Error(`owner size: ${hiddenOwner} tip(s) could not be placed in a ${g.R.toFixed(0)} px ring`);
      await J(`document.querySelectorAll('.fm-ring .fm-slot:not(.is-empty)')[2].focus()`);
      await sleep(250);
      await shot(`fm-hull-${tag()}-silhouette-icons`);
      await J(`document.activeElement.blur()`);
      stepName = 'game render';
      // ---- the game render ----
      imagesFake.requests.length = 0;
      await J(`document.querySelector('.fm-hull-mode[data-mode="render"]').focus(); document.querySelector('.fm-hull-mode[data-mode="render"]').click()`);
      await waitFor('the render loaded', 10_000, () => J<boolean>(`(() => { const i = document.querySelector('.fm-hull-img.is-render'); return !!i && i.complete && i.naturalWidth > 0; })()`));
      if (!imagesFake.requests.includes('/types/11379/render?size=512')) throw new Error(`the fake image server never got the Hawk render (${JSON.stringify(imagesFake.requests)})`);
      if ((await J<string>(`document.querySelector('.fm-hull-mode[data-mode="render"]').getAttribute('aria-pressed')`)) !== 'true') throw new Error('the Render part of the switch is not pressed in game mode');
      if (!(await J<boolean>(`document.activeElement === document.querySelector('.fm-hull-mode[data-mode="render"]')`))) throw new Error('the focus did not stay on the Render button after the picture was rebuilt');
      g = await geo(); verifyBands(g, tag() + ' size, render', true);
      const saved = await J<string>(`(() => { try { return localStorage.getItem('fm.hullMode') ?? 'null'; } catch (e) { return 'throws ' + e.message; } })()`);
      console.log(`INFO saved mode after the toggle: ${saved}`);
      await sleep(250);
      await shot(`fm-hull-${tag()}-game`);
      stepName = 'render fails';
      // ---- a render that fails: the silhouette is back with a quiet note, no broken image ----
      imagesFake.render = '404';
      // a page keeps an image it has loaded for the same URL, so the failure is met on a fresh page: the saved mode is "render", the server now answers 404
      await J(`location.reload()`);
      await sleep(1500);
      await reopenGood();
      await waitFor('the note about the render', 10_000, () => has('.fm-hull-note')).catch(async (e) => { throw new Error(`${String((e as Error).message)}; ${await state()}`); });
      const fb = await J<{ sil: boolean; render: boolean; note: string; role: string | null; broken: number }>(`(() => ({ sil: !!document.querySelector('.fm-hull-img.is-sil'), render: !!document.querySelector('.fm-hull-img.is-render'), note: document.querySelector('.fm-hull-note').textContent, role: ([...document.querySelectorAll('.fm-sr-only[role="status"]')].map((e) => e.textContent || '').find((t) => t.trim() !== '') || ''), broken: [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src')).length }))()`);
      if (!fb.sil || fb.render || (fb.role ?? "").trim() !== fb.note || !/Render not available/.test(fb.note)) throw new Error(`a failed render does not fall back to the silhouette with a note that the status region announces: ${JSON.stringify(fb)}`);
      await waitFor('the silhouette after the failed render', 5_000, () => J<boolean>(`(() => { const i = document.querySelector('.fm-hull-img.is-sil'); return !!i && i.complete && i.naturalWidth > 0; })()`));
      await sleep(250);
      await shot(`fm-hull-${tag()}-render-failed`);
      stepName = 'note off the chips';
      // the quiet line and the switch sit above the ring: at the square stages they must cover no chip or label, and every chip must still be the element under its own centre
      for (const [w, h] of [[900, 600], [1100, 600]] as const) {
        await place(w, h);
        await waitFor('the note about the render', 10_000, () => has('.fm-hull-note'));
        const bad = await J<string[]>(`(() => { const n = document.querySelector('.fm-hull-note').getBoundingClientRect(), p = document.querySelector('.fm-hull-pick').getBoundingClientRect(), st = document.querySelector('.fm-stage').getBoundingClientRect(), bad = [];
          for (const x of document.querySelectorAll('.fm-ring .fm-slot, .fm-ring .fm-tier-l')) { const b = x.getBoundingClientRect(); for (const [nm, r] of [['note', n], ['switch', p]]) if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) bad.push(nm + ' over ' + (x.getAttribute('aria-label') || x.textContent)); }
          for (const x of document.querySelectorAll('.fm-ring .fm-slot')) { const b = x.getBoundingClientRect(), mx = b.left + b.width / 2, my = b.top + b.height / 2; if (mx >= innerWidth || my >= Math.min(innerHeight, document.querySelector('.fm-main').getBoundingClientRect().bottom)) continue; /* below the fold of a short window: the main area scrolls; the status lines and the FC disclaimer footer sit under it, so the fold is the bottom of .fm-main, not of the window */ const e = document.elementFromPoint(mx, my); if (!e || !x.contains(e)) bad.push('not hittable: ' + (x.getAttribute('aria-label') || x.textContent) + ' (the element there is ' + (e ? e.tagName + '.' + e.className : 'none') + '; slot ' + [b.left, b.top, b.right, b.bottom].map(Math.round).join(',') + ' in a ' + innerWidth + 'x' + innerHeight + ' view, stage ' + [st.left, st.top, st.right, st.bottom].map(Math.round).join(',') + ')'); }
          if (p.left < st.left - 0.5 || p.right > st.right + 0.5 || (n.width > 0 && (n.top < st.top - 0.5 || n.right > st.right + 0.5))) bad.push('the switch or its note leaves the stage'); return bad; })()`);
        if (bad.length > 0) throw new Error(`${w}x${h} with the render note shown: ${bad.join(' | ')}`);
        // the note appearing must not move the ring (it sits in the gap between the switch and the ring)
        const jump = await J<number>(`(() => { const ring = document.querySelector('.fm-ring'), n = document.querySelector('.fm-hull-note'), a = ring.getBoundingClientRect().top; n.style.display = 'none'; const b = ring.getBoundingClientRect().top; n.style.display = ''; return Math.abs(a - b); })()`);
        if (jump > 0.5) throw new Error(`${w}x${h}: the ring moves ${jump.toFixed(1)} px when the render note appears`);
        if (w === 900) await shot('fm-hull-note-900x600');
      }
      await placeOwner();
      stepName = 'reload';
      // ---- the choice survives a reload (render saved), and icons that fail leave the initials ----
      imagesFake.render = 'ok';
      imagesFake.icons = '404'; imagesFake.requests.length = 0;   // set before the reload: the page may restore the open fit at once
      await J(`location.reload()`);
      await sleep(1500);
      await reopenGood();
      const persisted = await J<boolean>(`!!document.querySelector('.fm-hull-img.is-render') || document.querySelector('.fm-hull-mode[data-mode="render"]')?.getAttribute('aria-pressed') === 'true'`);
      if (!persisted) throw new Error(`the hull mode was not kept over a reload (saved: ${saved}): the toggle starts unpressed`);
      await waitFor('the icon requests to fail', 10_000, async () => (await J<number>(`document.querySelectorAll('.fm-ring .fm-slot:not(.is-empty)').length`)) > 0 && (await J<number>(`document.querySelectorAll('.fm-ring .fm-mico').length`)) === 0).catch(async (e) => { throw new Error(`${String((e as Error).message)}; ${await state()}`); });
      icons = await loadedIcons();
      if (icons.pic !== 0 || !icons.initials || !icons.names) throw new Error(`failed icons: ${JSON.stringify(icons)}: the initials and names must stay`);
      if (imagesFake.requests.filter((u) => /\/icon\?/.test(u)).length < 1) throw new Error('the failed-icon case never asked the fake server (it would pass without the grant)');
      const bro = await J<number>(`[...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src')).length`);
      if (bro > 0) throw new Error(`${bro} broken image(s) stay in the page`);
      g = await geo(); verifyBands(g, tag() + ' size, icons failed', true);
      const widths = g.slotW.join(' ');
      console.log(`INFO chips with failed icons keep their size: ${widths}`);
      await sleep(250);
      await shot(`fm-hull-${tag()}-icons-failed`);
      await J(`document.querySelector('.fm-hull-mode[data-mode="silhouette"]').click()`); await sleep(300);          // back to the silhouette for the shots below
      await place(1280, 800);
      await shot('fm-hull-sil-icons-failed-1280x800');
      stepName = 'light scheme';
      // the light theme as the host sends it (the colours of the design's light frame), written the way applyTheme writes them
      const LIGHT = { '--fm-window': '#dce0e8', '--fm-bg': '#eff1f5', '--fm-surface': '#e6e9ef', '--fm-raised': '#ccd0da', '--fm-line': '#acb0be', '--fm-text': '#4c4f69', '--fm-text-muted': '#5c5f77', '--fm-text-dim': '#6c6f85', '--fm-ok': '#40a02b', '--fm-warn': '#df8e1d', '--fm-bad': '#d20f39', '--fm-own': '#1e66f5' };
      const was = await J<Record<string, string>>(`Object.fromEntries(Object.keys(${JSON.stringify(LIGHT)}).map((k) => [k, document.documentElement.style.getPropertyValue(k)]))`);
      await J(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(LIGHT)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.setProperty('color-scheme', 'light'); document.querySelector('.fm').setAttribute('data-scheme', 'light'); })()`);
      await sleep(300);
      const lf = await J<string>(`getComputedStyle(document.querySelector('.fm-hull-img.is-sil')).filter`);
      if (!/brightness/.test(lf)) throw new Error(`the light scheme does not darken the silhouette (filter: ${lf})`);
      await shot('fm-hull-light-1280x800');
      await J(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(was)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.setProperty('color-scheme', 'dark'); document.querySelector('.fm').setAttribute('data-scheme', 'dark'); })()`);
      // the bands also hold at the stacked and small sizes
      for (const [w, h] of [[1100, 600], [1340, 1230], [900, 600], [540, 700]] as const) {
        await place(w, h); g = await geo(); verifyBands(g, `${w}x${h}`);
        const hid = await verifyTips(`${w}x${h}`, true);
        if (hid > 0 && g.R >= 240) throw new Error(`${w}x${h}: ${hid} slot(s) show no name tip in a ${g.R.toFixed(0)} px ring`);
        console.log(`INFO ${w}x${h}: ring ${g.R.toFixed(0)}, bands ok, ${hid} slot(s) with no placeable tip`);
      }
      stepName = 'big hull';
      // a battleship with many slots (Megathron, 641; real engine, real type ids): every band holds and no two chips overlap, at the small and the wide size, with the icons loaded and with them failed
      await place(1280, 800);
      await importEft(BIG, 1);
      const bigRun = async (what: string, iconsOk: boolean): Promise<void> => {
        imagesFake.icons = iconsOk ? 'ok' : '404'; imagesFake.requests.length = 0;          // set before the reload: a page remembers a failed picture, and keeps a loaded one
        await J(`location.reload()`);
        await sleep(1500);
        await reopenGood(`the big hull, ${what}`);
        await openFit('FMR mega');
        await waitFor('the ring of the Megathron', 20_000, () => J<boolean>(`document.querySelectorAll('.fm-ring .fm-slot').length >= 20`));
        if (iconsOk) await waitFor('the icons of the Megathron', 15_000, async () => { const i = await loadedIcons(); return i.n >= 20 && i.pic === i.n; }).catch(async (e) => { throw new Error(`${String((e as Error).message)}; ${JSON.stringify(await loadedIcons())}`); });
        else await waitFor('the icons of the Megathron to fail', 10_000, async () => (await J<number>(`document.querySelectorAll('.fm-ring .fm-mico').length`)) === 0);
        await sleep(600);
        for (const [w, h] of [[1280, 800], [1340, 1230]] as const) {
          await place(w, h); g = await geo();
          const counts = Object.fromEntries(Object.entries(g.bands).map(([k, v]) => [k, v.n]));
          const total = Object.values(counts).reduce((a, b) => a + b, 0);
          console.log(`INFO big hull ${what} ${w}x${h}: slots ${JSON.stringify(counts)}, ring ${g.R.toFixed(0)}, chips ${[...new Set(g.slotW)].join('/')} px`);
          if (total < 20 || (counts['h'] ?? 0) < 7) throw new Error(`the Megathron shows ${JSON.stringify(counts)}: the big-hull case needs 7 or more high slots and 20 slots in all`);
          if (g.hull.star || g.hull.src !== 'hulls/641.svg') throw new Error(`the Megathron shows "${g.hull.src}" (star: ${g.hull.star}), want hulls/641.svg`);
          verifyBands(g, `Megathron ${what} ${w}x${h}`);
          verifyBands(await geo(true), `Megathron ${what} ${w}x${h} with an over-fit badge on every chip`);
          const dense = await J<{ dense: boolean; letters: number }>(`(() => ({ dense: document.querySelector('.fm-ring').classList.contains('is-dense'), letters: [...document.querySelectorAll('.fm-ring .fm-slot:not(.is-pic)')].filter((s) => getComputedStyle(s, '::after').display !== 'none').length }))()`);
          if (!dense.dense) throw new Error(`Megathron ${what} ${w}x${h}: the shrunk ring is not marked is-dense`);
          if (dense.letters > 0) throw new Error(`Megathron ${what} ${w}x${h}: ${dense.letters} shrunk chip(s) still show the tier letter over their initials`);
          const hid = await verifyTips(`Megathron ${what} ${w}x${h}`, true);
          if (hid > 0) throw new Error(`Megathron ${what} ${w}x${h}: ${hid} slot(s) show no name tip`);
          if (iconsOk) { const i = await loadedIcons(); if (i.pic !== i.n) throw new Error(`Megathron ${w}x${h}: ${i.pic} of ${i.n} chips show their icon`); }
          await shot(`fm-hull-big-${iconsOk ? 'icons' : 'failed'}-${w}x${h}`);
        }
      };
      await bigRun('icons loaded', true);
      await bigRun('icons failed', false);
      const refused = host.blockedCount(ID) - refusedBefore;
      if (refused > 0) throw new Error(`the host's webRequest allowlist refused ${refused} request(s) while the pictures loaded: the image server is not allowed through`);
      } finally {
        ses.protocol.unhandle('https'); ses.protocol.handle('https', () => Response.error());
        try { await host.evalIn(ID, `(() => { try { localStorage.removeItem('fm.hullMode'); } catch (e) { /* none */ } })()`); } catch { /* the page is gone */ }
      }
    }],
    // ---- The fixture characters: three pilots signed in through the fake SSO into the REAL vault (a secrets file under the step's temporary profile, no keychain), skills and
    // implants served by tools/fake-sso/server.mjs through the real broker (cynod `esi.get`). From FM-esi-skills on, the proxy lets vault.list and esi.get through to the real cynod.
    ['FM-esi-skills', async () => {
      current = 'FM-esi-skills';
      await fx.signInAll();
      await fx.control({ expiresIn: 0 });                // answers expire at once: every later read reaches the fake (the forced failures of FM-skills-states)
      esiFake.setLive(true);
      // The plugin's own esi.get (the real broker, the real token): one character's skills and implants as the fake serves them.
      const A = FX.alpha.id;
      const got = await js<{ ok: boolean; status?: number; body?: { skills?: Array<{ skill_id: number; active_skill_level: number; trained_skill_level: number }>; total_sp?: number }; code?: string; message?: string }>(
        `(async () => { try { const r = await eveCyno.esi.get({ characterId: ${A}, path: '/characters/${A}/skills' }); return { ok: true, status: r.status, body: r.body }; } catch (e) { return { ok: false, code: e && e.code, message: e && e.message }; } })()`);
      if (!got.ok) throw new Error(`esi.get of the skills of fixture ${A} failed: ${got.code} ${got.message}`);
      if (got.status !== 200) throw new Error(`esi.get of the skills of fixture ${A} answered ${got.status}, not 200 (the fake ESI has no /skills route?)`);
      const rows = got.body?.skills ?? [];
      const cf = rows.find(r => r.skill_id === 3330);
      if (rows.length < 10 || typeof got.body?.total_sp !== 'number') throw new Error(`the skills payload has ${rows.length} skills and total_sp ${String(got.body?.total_sp)}`);
      if (cf?.active_skill_level !== 4 || cf.trained_skill_level !== 5) throw new Error(`Alpha's Caldari Frigate reads active ${cf?.active_skill_level} trained ${cf?.trained_skill_level}, not IV and V`);
      const imp = await js<{ status: number; body: unknown }>(`eveCyno.esi.get({ characterId: ${A}, path: '/characters/${A}/implants' }).then(r => ({ status: r.status, body: r.body }))`);
      if (imp.status !== 200 || !Array.isArray(imp.body)) throw new Error(`the implants answer is ${imp.status} ${JSON.stringify(imp.body)}`);
      console.log(`INFO fixture skills read through esi.get: ${rows.length} skills, implants ${(imp.body as unknown[]).length}`);
    }],
    ['FM-skills', async () => {
      current = 'FM-skills';
      await fx.reload();
      await openGood();

      const base = railNumbers(await editor())!;
      if (!/^Skills: All skills V/.test(await skillsButton())) throw new Error(`the Skills button reads "${await skillsButton()}" before a pick, not All skills V`);
      const seen: Record<string, { dps: number; ehp: number }> = {};
      // Alpha: active below trained (Caldari Frigate IV of V, Assault Frigates I of III).
      await pickSkills(FX.alpha.name);
      await waitFor('Cannot fly for Alpha', 30_000, async () => /Cannot fly/.test(await editor()));
      await waitFor('the below-trained notice', 10_000, async () => (await editor()).includes('2 skills count below their trained level'));
      await waitFor('the missing Caldari Frigate V (has IV) in the rail', 30_000, async () => (await editor()).includes('Missing skill: Caldari Frigate V (has IV)'));
      seen.alpha = await settledNumbers(base);
      if (/expert system/.test(await editor())) throw new Error('Alpha shows the expert-system notice');
      // Beta: an expert system (Assault Frigates trained 0, active I).
      await pickSkills(FX.beta.name);
      await waitFor('Can fly: temporary for Beta', 30_000, async () => /Can fly: temporary/.test(await editor()));
      await waitFor('the expert-system notice', 10_000, async () => (await editor()).includes('1 skill comes from an expert system'));
      seen.beta = await settledNumbers(base);
      if (/count below their trained level|count below its trained level/.test(await editor())) throw new Error('Beta shows the below-trained notice');
      // Gamma: plain.
      await pickSkills(FX.gamma.name);
      await waitFor('Can fly for Gamma', 30_000, async () => /Can fly\b(?!: temporary)/.test(await editor()) && !/Cannot fly/.test(await editor()));
      seen.gamma = await settledNumbers(base);
      const ed = await editor();
      if (/Can fly: temporary|below (their|its) trained level|expert system/.test(ed)) throw new Error('the plain character shows a below-trained or expert-system notice or the temporary badge');
      if (!(await skillsButton()).includes(FX.gamma.name)) throw new Error(`the Skills button reads "${await skillsButton()}" with Gamma picked`);
      // The numbers change with the source: real skills against All skills V, and active against trained (Alpha's Caldari Frigate IV, Beta's expert system).
      for (const k of ['alpha', 'beta', 'gamma']) if (seen[k].dps === base.dps && seen[k].ehp === base.ehp) throw new Error(`${k}: DPS ${seen[k].dps} and EHP ${seen[k].ehp} equal the All skills V numbers`);
      if (!/Estimated/.test(ed)) throw new Error('numbers under real skills do not carry "Estimated"');
      console.log(`INFO skills numbers: allV ${JSON.stringify(base)} alpha ${JSON.stringify(seen.alpha)} beta ${JSON.stringify(seen.beta)} gamma ${JSON.stringify(seen.gamma)}`);
      // All skills V again: the numbers are the first ones.
      await pickSkills('All skills V');
      await waitFor('All skills V numbers again', 30_000, async () => { const n = railNumbers(await editor()); return n !== null && n.dps === base.dps && n.ehp === base.ehp; });
    }],
    ['FM-flyas', async () => {
      current = 'FM-flyas';
      // The library's Fly as button and the editor's strip are there (no other sub-check looks).
      if (!(await has('.fm-ed-pane .fm-fly'))) throw new Error('the editor has no Fly as strip');
      if (!(await js<boolean>(`[...document.querySelectorAll('.fm-tree-pane .fm-ph button')].some(b => b.textContent.trim() === 'Fly as')`))) throw new Error('the library has no Fly as button');
      if (!(await js<boolean>(`[...document.querySelectorAll('.fm-ed-pane .fm-fly-t')].some(b => b.textContent.trim() === 'Fly as')`))) throw new Error('the strip has no Fly as toggle');
      await waitFor('the strip opened', 5_000, async () => { await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); })()`); return has('.fm-ed-pane .fm-fly-l'); });
      const rows = (): Promise<Array<{ name: string; text: string; badge: string }>> => js(`[...document.querySelectorAll('.fm-ed-pane .fm-flyr[role="option"]')].map(r => ({ name: (r.querySelector('.fm-nm') || r).textContent.trim(), text: r.innerText.replace(/\\s+/g, ' ').trim(), badge: ((r.querySelector('.fm-bdg') || {}).textContent || '').trim() }))`);
      const want: Record<string, RegExp> = { [FX.alpha.name]: /Cannot fly/, [FX.beta.name]: /Can fly: temporary/, [FX.gamma.name]: /Can fly(?!: temporary)/ };
      await waitFor('a result for each of the three characters', 60_000, async () => {
        const r = await rows();
        return Object.keys(want).every(n => { const row = r.find(x => x.name === n); return row !== undefined && want[n].test(row.badge) && /DPS/.test(row.text); });
      });
      const r = await rows();
      const alpha = r.find(x => x.name === FX.alpha.name)!;
      if (!/1 missing/.test(alpha.text)) throw new Error(`Alpha's row does not say "1 missing": "${alpha.text}"`);
      for (const n of [FX.beta.name, FX.gamma.name]) { const row = r.find(x => x.name === n)!; if (/\d+ missing/.test(row.text) && !/0 missing/.test(row.text)) throw new Error(`${n}'s row shows missing skills: "${row.text}"`); }
      if (r.length < 5) throw new Error(`the strip has ${r.length} rows, not All skills V, All skills 0 and three characters`);
      const summary = await js<string>(`(document.querySelector('.fm-ed-pane .fm-fly-h') || {innerText: ''}).innerText.replace(/\\s+/g, ' ')`);
      if (!/2 of 3 characters can fly it/.test(summary)) throw new Error(`the strip summary reads "${summary}", not "2 of 3 characters can fly it"`);
      if (!/Estimated/.test(summary)) throw new Error('the strip header does not carry "Estimated" for real-skill numbers');
      // Choosing a pilot: the rail shows the fit as that pilot until Reset; Skills stays.
      await waitFor('the Alpha row chosen', 5_000, () => js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-ed-pane .fm-flyr[role="option"]')].find(x => (x.querySelector('.fm-nm') || x).textContent.trim() === ${JSON.stringify(FX.alpha.name)}); if (!r) return false; r.click(); return true; })()`));
      await waitFor('the Fly as note in the rail', 10_000, async () => (await editor()).includes(`Stats show this fit as ${FX.alpha.name}`));
      await waitFor('Cannot fly in the rail', 10_000, async () => /Cannot fly/.test(await editor()));
      await waitFor('Reset', 5_000, () => clickText('.fm-rail-pane button', 'Reset'));
      await waitFor('the note gone', 10_000, async () => !(await editor()).includes('Stats show this fit as'));
      // Compare all: from the strip's results.
      await waitFor('Compare all', 5_000, () => clickText('.fm-ed-pane button', 'Compare all'));
      await waitFor('the comparison across characters', 20_000, async () => (await page()).includes('FMR good for 3 characters'));
      console.log('INFO flyas: three pilots, Cannot fly / Can fly: temporary / Can fly, 2 of 3, Compare all for 3 characters');
    }],
    // Reading states reachable with the fake (declined needs the user to switch the optional items off, which this driver does not do: the unit tests cover it): a forced 500 is the could-not-read notice with Try again,
    // a forced 403 is the re-authorise notice; the next read recovers. A page load drops what the page holds, so each case starts from a reload.
    ['FM-skills-states', async () => {
      current = 'FM-skills-states';
      await fx.control({ fail: { path: `/characters/${FX.alpha.id}/skills`, status: 500 } });
      await fx.reload();
      await openGood();

      await pickSkills(FX.alpha.name, false);
      await waitFor('SK-4 for Alpha', 30_000, async () => (await editor()).includes(`Could not read skills for ${FX.alpha.name}. Using all skills V.`));
      if (/Cannot fly/.test(await editor())) throw new Error('a character whose skills could not be read is shown as Cannot fly');
      await fx.control({ fail: null });
      await waitFor('Try again', 5_000, () => clickText('.fm-rail-pane button', 'Try again'));
      await waitFor('Alpha read after Try again', 30_000, async () => /Cannot fly/.test(await editor()) && !(await editor()).includes('Could not read skills'));
      await fx.control({ fail: { path: `/characters/${FX.beta.id}/skills`, status: 403 } });
      await pickSkills(FX.beta.name, false);
      await waitFor('SK-5 for Beta', 30_000, async () => (await editor()).includes(`${FX.beta.name} must sign in again before skills can be read.`));
      await fx.control({ fail: null });
    }],
    // ---- Implant sets end to end. The sets come from the REAL engine (needs a cynod built with gofa.ImplantSets), the clones from the fake ESI over the real
    // broker (Gamma Fixture: two jump clones with ESI's location fields), the consent from the SwitchPrompter (clones are declined at the plugin's first start). The walk: the Implants menu, a named set (the rail
    // line and a number change), the clones consent (declined, refused, then allowed: the page restarts), a jump clone (the rail follows), a custom set (built, used, persisted across a reload, deleted), and a scan of
    // the profile: no clone, location, skill or active implant answer on disk, only the custom set's type ids and name (the scan proves it reads the store first).
    ['FM-implants', async () => {
      current = 'FM-implants';
      const MENU = '.fm-float [role="menu"]';
      const CLONES_FIRST = 'Jump clone of ' + FX.gamma.name;
      const railLine = (): Promise<string> => js<string>(`(document.querySelector('.fm-rail-pane .fm-impline') || { innerText: '' }).innerText.replace(/\\s+/g, ' ').replace(/ Details$/, '').trim()`);   // the rail's "Details" button is part of the line's text
      const menuText = (): Promise<string> => js<string>(`(document.querySelector('.fm-float') || { innerText: '' }).innerText.replace(/\\s+/g, ' ')`);
      const implantsButton = `[...document.querySelectorAll('.fm-ed-pane button')].find(x => /^Implants:/.test(x.textContent.trim()))`;
      /** Opens the Fly as strip (the Implants button sits in its header) and then the Implants menu. */
      async function openImplants(): Promise<void> {
        await waitFor('the Implants menu', 10_000, async () => {
          if (await has(MENU)) return true;
          await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true' && !(${implantsButton})) t.click(); const b = ${implantsButton}; if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); })()`);
          await sleep(200);
          return has(MENU);
        });
      }
      const closeImplants = (): Promise<unknown> => js(`(() => { const b = ${implantsButton}; if (b && b.getAttribute('aria-expanded') === 'true') b.click(); })()`);
      /** Clicks the menu entry (or a button of a menu note) whose text holds LABEL. */
      const menuClick = (label: string): Promise<boolean> => js<boolean>(`(() => { const i = [...document.querySelectorAll('.fm-float [role^="menuitem"], .fm-float .fm-menu-note button')].find(x => x.textContent.trim().includes(${JSON.stringify(label)})); if (!i) return false; i.click(); return true; })()`);
      /** A real press (mouseMove, mouseDown, mouseUp) on the menu entry or note button whose text holds LABEL: permissions.request needs a user gesture, and element.click() from the test is none. */
      const menuPress = async (label: string): Promise<boolean> => {
        const pt = await js<{ x: number; y: number } | null>(`(() => { const i = [...document.querySelectorAll('.fm-float [role^="menuitem"], .fm-float .fm-menu-note button')].find(x => x.textContent.trim().includes(${JSON.stringify(label)})); if (!i) return null; const r = i.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        if (pt === null) return false;
        const wc = host.viewOf(ID)!.webContents;
        wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
        wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        return true;
      };
      /** The topmost dialog (a question over My sets stands above it). */
      const topText = (): Promise<string> => js<string>(`(() => { const d = [...document.querySelectorAll('.fm-dlg')].pop(); return d ? d.innerText.replace(/\\s+/g, ' ') : ''; })()`);
      const topClick = (text: string): Promise<boolean> => js<boolean>(`(() => { const d = [...document.querySelectorAll('.fm-dlg')].pop(); const b = d && [...d.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled); if (!b) return false; b.click(); return true; })()`);
      const noDialog = async (): Promise<boolean> => !(await has('.fm-dlg'));
      const say = async (what: string): Promise<string> => `${what}; the rail line says "${await railLine()}", the dialog "${(await topText()).slice(0, 300)}", the menu "${(await menuText()).slice(0, 300)}"`;
      /** The page after a restart (Allow restarts the plugin): ready, the three characters, the engine. Errors while the view is being rebuilt count as not yet. */
      async function afterRestart(before: number): Promise<void> {
        // The page must have been loaded anew: performance.timeOrigin is the time this page's document began, read before the press, and it differs on the new page. Without this the checks below
        // pass on the old page (ready, three characters, the engine) and prove nothing about a restart.
        await waitFor('the plugin page to load anew (performance.timeOrigin changes)', 60_000, async () => {
          try { return (await js<number>(`performance.timeOrigin`)) !== before; } catch { return false; }
        });
        await sleep(1_500);
        await waitFor('the restarted page', 60_000, async () => {
          try {
            if (!host.isReady(ID)) return false;
            const ids = await js<number[]>(`eveCyno.characters.list().then(l => l.map(c => c.id))`);
            if (ids.filter(id => [FX.alpha.id, FX.beta.id, FX.gamma.id].includes(id)).length !== 3) return false;
            return (await js<string>(`([...document.querySelectorAll('.fm-status')].map((e) => e.innerText).join(' ') || document.body.innerText)`)).includes('Engine: ready');
          } catch { return false; }
        });
      }
      /** The DPS and EHP of the rail once OK holds for two reads 300 ms apart (a choice recomputes in the engine; the old numbers stay until the new ones arrive). */
      async function waitNumbers(ok: (n: { dps: number; ehp: number }) => boolean, what = 'stable numbers'): Promise<{ dps: number; ehp: number }> {
        let last = '';
        let n: { dps: number; ehp: number } | null = null;
        await waitFor(what, 30_000, async () => {
          n = railNumbers(await editor());
          if (n === null || !ok(n)) { last = ''; return false; }
          const key = JSON.stringify(n);
          const same = key === last;
          last = key;
          if (!same) await sleep(300);
          return same;
        });
        return n!;
      }
      const openMySets = async (): Promise<void> => {
        await openImplants();
        await waitFor('the My sets entry', 5_000, () => menuClick('My sets'));
        await waitFor('the My sets dialog', 10_000, async () => (await topText()).includes('My sets'));
        await mySetsListed();
      };

      // -- the page: the Hawk, All skills V, no choice yet
      prompter.mode = 'other';                                // nothing asks before the consent step; a question that comes is answered yes and the step fails on it at the end
      await fx.reload();
      await openGood();
      await pickSkills('All skills V');
      const allV = await waitNumbers(() => true);
      // All skills V uses no implants unless a set is chosen, so the line says so.
      if (!/^Implants: none$/.test(await railLine())) throw new Error(`the rail line reads "${await railLine()}" before a choice under All skills V, not "Implants: none"`);

      // -- the menu, then a named set: the rail line and the numbers change; the choice is a radio of the menu
      await openImplants();
      const mt = await menuText();
      for (const want of ['Each character\'s active clone', 'No implants', `Jump clone of ${FX.alpha.name}`, CLONES_FIRST, 'Implant sets', 'My sets', 'New set']) if (!mt.includes(want)) throw new Error(`the Implants menu has no "${want}": "${mt}"`);
      await shot('fm-impl-menu');
      // The Implants menu in the LIGHT scheme (the colours of the design's light frame, written the way applyTheme writes them), then back to dark.
      const LIGHT = { '--fm-window': '#dce0e8', '--fm-bg': '#eff1f5', '--fm-surface': '#e6e9ef', '--fm-raised': '#ccd0da', '--fm-line': '#acb0be', '--fm-text': '#4c4f69', '--fm-text-muted': '#5c5f77', '--fm-text-dim': '#6c6f85', '--fm-ok': '#40a02b', '--fm-warn': '#df8e1d', '--fm-bad': '#d20f39', '--fm-own': '#1e66f5' };
      const wasTheme = await js<Record<string, string>>(`Object.fromEntries(Object.keys(${JSON.stringify(LIGHT)}).map((k) => [k, document.documentElement.style.getPropertyValue(k)]))`);
      const scheme = (vars: Record<string, string>, name: string): Promise<unknown> => js(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(vars)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.setProperty('color-scheme', ${JSON.stringify(name)}); document.querySelector('.fm').setAttribute('data-scheme', ${JSON.stringify(name)}); })()`);
      await scheme(LIGHT, 'light');
      await sleep(300);
      await shot('fm-impl-menu-light');
      await scheme(wasTheme, 'dark');
      await sleep(200);
      // The Implants menu in a 400 px wide window: the bottom sheet of the design's #narrow.
      await closeImplants();
      const fill = async (w: number, h: number): Promise<void> => {
        win.setContentSize(w, h); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: w, height: h } });
        await waitFor(`the page to fill ${w}x${h} (the window is ${JSON.stringify(win.getContentBounds())})`, 8_000, () => js<boolean>(`innerWidth === ${w} && innerHeight === ${h} && Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2`));
        await sleep(400);
      };
      await fill(400, 800);
      await waitFor('the Implants sheet at 400 px', 10_000, async () => {
        if (await has('.fm-scrim.is-sheet [role="menu"]')) return true;
        await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true' && !(${implantsButton})) t.click(); const b = ${implantsButton}; if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); })()`);
        await sleep(300);
        return has('.fm-scrim.is-sheet [role="menu"]');
      });
      const sheetBox = await js<{ left: number; right: number; bottom: number; w: number; h: number }>(`(() => { const r = document.querySelector('.fm-scrim.is-sheet [role="menu"]').getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight }; })()`);
      if (sheetBox.left < -1 || sheetBox.right > sheetBox.w + 1 || sheetBox.bottom > sheetBox.h + 1) throw new Error(`the Implants sheet leaves the 400 px window: ${JSON.stringify(sheetBox)}`);
      await shot('fm-impl-menu-400');
      await closeImplants();
      await fill(1280, 800);
      await openImplants();
      await waitFor('the Implant sets entry', 5_000, () => menuClick('Implant sets'));
      await waitFor('the Implant sets dialog with its list', 30_000, async () => (await topText()).includes('Implant sets') && await js<boolean>(`document.querySelectorAll('.fm-dlg [role="option"]').length > 5`));
      // The dialog stays inside the window (the list scrolls in the dialog body), the footer of the page stays visible below it.
      const fits = (what: string): Promise<void> => js<{ bottom: number; h: number; scrolls: boolean }>(`(() => { const d = document.querySelector('.fm-dlg'), b = d.querySelector('.fm-dlg-b'); return { bottom: d.getBoundingClientRect().bottom, h: innerHeight, scrolls: b.scrollHeight > b.clientHeight }; })()`).then((m) => { if (m.bottom > m.h + 1) throw new Error(`${what}: the dialog runs off the window (bottom ${m.bottom}, window ${m.h})`); });
      await fits('the Implant sets dialog with every set');
      // a typed word (crystal), and a word that matches nothing
      const typeSets = (w: string): Promise<unknown> => js(`(() => { const i = document.querySelector('.fm-dlg input[type="search"]'); i.value = ${JSON.stringify(w)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await typeSets('crystal');
      await waitFor('the Crystal rows', 5_000, () => js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-dlg [role="option"]')]; return r.length > 0 && r.every(x => /crystal/i.test(x.textContent)); })()`));
      await fits('the Implant sets dialog filtered by crystal');
      await shot('fm-impl-sets-crystal');
      await typeSets('zzzzqq');
      await waitFor('the no-match line', 5_000, async () => (await topText()).includes('No implant sets match.'));
      await shot('fm-impl-sets-nomatch');
      await js(`(() => { const i = document.querySelector('.fm-dlg input[type="search"]'); i.value = 'Nirvana'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await waitFor('the Nirvana rows', 5_000, () => js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-dlg [role="option"]')]; return r.length > 0 && r.every(x => /Nirvana/.test(x.textContent)); })()`));
      const setRowText = await js<string>(`document.querySelector('.fm-dlg [role="option"]').textContent.trim()`);
      if (!/Nirvana · \d+ implants · slots \d+–\d+/.test(setRowText)) throw new Error(`the set row reads "${setRowText}"`);
      await shot('fm-impl-sets-search');
      await js(`document.querySelector('.fm-dlg [role="option"]').click()`);
      await waitFor('the dialog closed', 5_000, noDialog);
      await waitFor('the rail line names the set', 10_000, async () => /^Implants: .*Nirvana/.test(await railLine()));
      const nir = await waitNumbers(n => n.ehp !== allV.ehp, 'numbers that differ from the no-choice ones (a Nirvana set raises the shield HP of the Hawk)');
      await shot('fm-impl-set');
      console.log(`INFO implant set: "${await railLine()}" ehp ${allV.ehp} -> ${nir.ehp}`);
      await openImplants();
      if (!(await js<boolean>(`[...document.querySelectorAll('.fm-float [role="menuitemradio"]')].some(x => x.getAttribute('aria-checked') === 'true' && /Nirvana/.test(x.textContent))`))) throw new Error('the menu does not mark the chosen set');
      await waitFor('the active clone entry', 5_000, () => menuClick('Each character'));
      await waitFor('the rail line back to none (All skills V uses no implants)', 10_000, async () => (await railLine()) === 'Implants: none');
      await waitNumbers(n => n.ehp === allV.ehp, 'the first numbers again');

      // -- the jump clone consent: declined at start, refused, then allowed (the page restarts)
      await pickSkills(FX.gamma.name);
      const gamma = await waitNumbers(n => n.ehp !== allV.ehp || n.dps !== allV.dps, 'the Gamma numbers');
      await openImplants();
      await waitFor('the clone entry', 5_000, () => menuClick(CLONES_FIRST));
      await waitFor('the clones-off note (IS-5)', 15_000, async () => (await menuText()).includes('Reading jump clones is off for this plugin.'));
      if (!(await menuText()).includes('Allow reading clones')) throw new Error(await say('the clones-off note has no Allow button'));
      await shot('fm-impl-clones-off');
      prompter.mode = 'deny';
      const asked = prompter.calls;
      await waitFor('Allow reading clones', 5_000, () => menuPress('Allow reading clones'));
      await waitFor('the refused note (IS-6)', 15_000, async () => (await menuText()).includes('Reading jump clones stays off. Allow it in Settings > Privacy.'));
      if (prompter.calls <= asked) throw new Error('the Allow click did not reach the permission prompt');
      await shot('fm-impl-clones-declined');
      await closeImplants();
      // A refusal ends the question for this page (that notice has no button); the user changes their mind in Settings, or a later visit asks again. A new page load shows the question again: this time the answer is yes.
      await fx.reload();
      await openGood();
      await pickSkills(FX.gamma.name);
      prompter.mode = 'allow';
      await openImplants();
      await waitFor('the clone entry', 5_000, () => menuClick(CLONES_FIRST));
      const originBefore = await js<number>(`performance.timeOrigin`);
      await waitFor('Allow reading clones', 15_000, () => menuPress('Allow reading clones'));
      await afterRestart(originBefore);                                   // Allow restarts the plugin: the page memory (Skills, the choice) is gone
      prompter.mode = 'other';
      await openGood();
      await pickSkills(FX.gamma.name);
      const gamma2 = await waitNumbers(n => n.ehp !== allV.ehp || n.dps !== allV.dps, 'the Gamma numbers after the restart');
      if (gamma2.ehp !== gamma.ehp || gamma2.dps !== gamma.dps) throw new Error(`Gamma's numbers changed with the restart: ${JSON.stringify(gamma)} -> ${JSON.stringify(gamma2)}`);

      // -- the jump clone list (granted): ids and the clone's own name only, no location; choose the clone
      await openImplants();
      await waitFor('the clone entry', 5_000, () => menuClick(CLONES_FIRST));
      await waitFor('the clone rows', 20_000, async () => { const m = await menuText(); return m.includes('FMR tank · 3 implants') && m.includes('Jump clone 2 · no implants') && m.includes('Active clone · 1 implant'); });
      const cm = await menuText();
      if (/60003760|1000000000001|station|structure|Jita/i.test(cm)) throw new Error(`the clone list shows a location: "${cm}"`);
      await shot('fm-impl-clones');
      await waitFor('the tank clone', 5_000, () => menuClick('FMR tank'));
      await waitFor('the rail line names the clone', 10_000, async () => (await railLine()) === `Implants: FMR tank (${FX.gamma.name})`);
      const cl = await waitNumbers(n => n.ehp !== gamma.ehp, 'numbers that differ from the active-clone ones (SM-701 raises the shield capacity)');
      await shot('fm-impl-clone-chosen');
      console.log(`INFO jump clone chosen (its name is a privacy needle, so not printed): ehp ${gamma.ehp} -> ${cl.ehp}`);
      await openImplants();
      await waitFor('the active clone entry', 5_000, () => menuClick('Each character'));
      await waitFor('the rail line back to Active clones', 10_000, async () => (await railLine()) === 'Implants: Active clones');

      // -- a custom set: built from the slot lists, saved, used
      const CUSTOM = 'FMR custom set';
      const CLONE_IMPLANTS = [27105, 10208, 10221];            // the jump clone FMR tank of Gamma (tools/fake-sso/server.mjs)
      const GAMMA_ACTIVE_IMPLANT = 10209;                      // Gamma's active clone: Memory Augmentation - Improved (slot 2, changes no stat the rail shows)
      const CUSTOM_IDS = [10228, 9941];                       // Zainou 'Gnome' Shield Management SM-703 (slot 7), Memory Augmentation - Basic (slot 2), per SDE attribute 331: not an id of Gamma's clones
      await openImplants();
      await waitFor('the New set entry', 5_000, () => menuClick('New set'));
      await waitFor('the builder', 10_000, async () => (await topText()).includes('New set'));
      await waitFor('the slot lists', 40_000, () => js<boolean>(`[...document.querySelectorAll('.fm-dlg select option')].some(o => o.value === '10228') && [...document.querySelectorAll('.fm-dlg select option')].some(o => o.value === '9941')`));
      await js(`(() => {
        const name = document.querySelector('.fm-dlg input[aria-label="Name"]'); name.value = ${JSON.stringify(CUSTOM)}; name.dispatchEvent(new Event('input', { bubbles: true }));
        for (const id of ['10228', '9941']) { const s = [...document.querySelectorAll('.fm-dlg select')].find(x => [...x.options].some(o => o.value === id)); s.value = id; s.dispatchEvent(new Event('change', { bubbles: true })); }
      })()`);
      await shot('fm-impl-builder');
      await waitFor('Save', 5_000, () => topClick('Save'));
      await waitFor('the builder closed', 10_000, noDialog);
      await openMySets();
      const mine = await topText();
      if (!mine.includes(CUSTOM) || !/2 implants · slots 2–7/.test(mine)) throw new Error(`My sets does not list the new set with its slots: "${mine}"`);
      await shot('fm-impl-mysets');
      await waitFor('Use', 5_000, () => topClick('Use'));
      await waitFor('the rail line names the custom set', 10_000, async () => (await railLine()) === `Implants: ${CUSTOM}`);
      await waitFor('Close', 5_000, () => topClick('Close'));
      await waitFor('My sets closed', 5_000, noDialog);
      const cu = await waitNumbers(n => n.ehp !== gamma.ehp, 'numbers that differ from the active-clone ones (SM-703 raises the shield capacity)');
      console.log(`INFO custom set: "${await railLine()}" ehp ${gamma.ehp} -> ${cu.ehp}`);

      // -- persisted: a page load drops the choice (page memory) and keeps the custom set (the store)
      await fx.reload();
      await openGood();
      if ((await railLine()) !== 'Implants: none') throw new Error(`the choice survived a page load: "${await railLine()}" (All skills V, no choice, reads none)`);
      await openMySets();
      if (!(await topText()).includes(CUSTOM)) throw new Error(`the custom set is gone after a reload: "${await topText()}"`);

      // -- the scan, with the set in the store: the positive control first (the scan reads the store and finds the set), then what must not be there
      // The cynod data dir is the host's resolved profile path (main.ts hands it to cynod), never the test process's environment; a missing one fails the check.
      const cynodData = cynod.dataDir;
      if (cynodData === undefined || cynodData === '' || !fs.statSync(cynodData, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the cynod data dir is unknown or missing ("${String(cynodData)}"): the scan would read nothing of cynod's side`);
      if (scanForLeaks([cynodData], []).files === 0) throw new Error(`the cynod data dir ${cynodData} holds no file: the scan would read nothing of cynod's side`);
      const roots = [app.getPath('userData'), cynodData];
      const skillRows = (await Promise.all([FX.alpha, FX.beta, FX.gamma].map(c => js<{ skills: Array<{ skillpoints_in_skill: number }>; total_sp: number }>(`eveCyno.esi.get({ characterId: ${c.id}, path: '/characters/${c.id}/skills' }).then(r => r.body)`))));
      // Strong needles are searched in the logs too: the clone's implant ids (each, and joined as the ESI answer writes them), the active clone's implant, the clone's name, ids and dates.
      const forbidden: LeakNeedle[] = [
        // A single 5-digit id is not a strong needle: it collides with numbers in the logs. The joined sequence and the clone name are strong.
        ...CLONE_IMPLANTS.map(id => ({ label: `clone implant ${id}`, value: id })),
        { label: 'clone implant sequence', value: CLONE_IMPLANTS.join(','), strong: true },
        { label: `active clone implant ${GAMMA_ACTIVE_IMPLANT}`, value: GAMMA_ACTIVE_IMPLANT },
        { label: 'clone name', value: 'FMR tank', strong: true }, { label: 'clone id 9100001', value: 9100001, strong: true }, { label: 'clone id 9100002', value: 9100002, strong: true },
        { label: 'station id', value: 60003760, strong: true }, { label: 'structure id', value: 1000000000001, strong: true },
        { label: 'clone date', value: '2026-10-01T10:00:00Z', strong: true }, { label: 'location type', value: 'location_type', strong: true },
        ...skillRows.flatMap((r, i) => [{ label: `total SP of pilot ${i}`, value: r.total_sp, strong: true }, ...r.skills.map(k => ({ label: `skill points ${k.skillpoints_in_skill}`, value: k.skillpoints_in_skill, strong: true, ...(String(k.skillpoints_in_skill).length < 5 ? { jsonKey: 'skillpoints_in_skill' } : {}) }))]),
      ];
      const control = scanForLeaks(roots, [...CUSTOM_IDS.map(id => ({ label: `custom set implant ${id}`, value: id })), { label: 'custom set name', value: CUSTOM }]);
      const stored = new Set(control.hits.map(h => h.label));
      for (const l of [...CUSTOM_IDS.map(id => `custom set implant ${id}`), 'custom set name']) if (!stored.has(l)) throw new Error(`the scan did not find "${l}" in the profile (read ${control.files} files, ${control.bytes} bytes): the scan or the store is wrong, so an empty result below would mean nothing`);
      if (!control.hits.some(h => /[\\/]db[\\/]main\.sqlite/.test(h.file))) throw new Error(`the custom set is not in the plugin's store: ${JSON.stringify(control.hits.map(h => h.file))}`);
      const leaked = scanForLeaks(roots, forbidden);
      if (leaked.hits.length > 0) throw new Error(`answers that must stay in memory are on disk: ${leaked.hits.slice(0, 6).map(h => `${h.label} in ${h.file}`).join('; ')}`);

      // The plugin origin's own browser storage (localStorage, sessionStorage, every IndexedDB): the same needles, searched in a dump made inside the page. The positive control writes a marker into
      // all three first and the dump must show it three times, so an empty dump (a failed read) cannot pass for a clean one.
      const MARK = 'fmr-dump-control-4417';
      const dumpScript = (write: boolean): string => `(async () => {
        const out = { local: {}, session: {}, idb: {}, errors: [] };
        const mark = ${JSON.stringify(MARK)};
        if (${write}) {
          try { localStorage.setItem(mark, mark); } catch (e) { out.errors.push('local write ' + e); }
          try { sessionStorage.setItem(mark, mark); } catch (e) { out.errors.push('session write ' + e); }
          try { await new Promise((res, rej) => { const o = indexedDB.open(mark, 1); o.onupgradeneeded = () => o.result.createObjectStore('s'); o.onsuccess = () => { const db = o.result; const tx = db.transaction('s', 'readwrite'); tx.objectStore('s').put(mark, 'k'); tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => rej(tx.error); }; o.onerror = () => rej(o.error); }); } catch (e) { out.errors.push('idb write ' + e); }
        }
        try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out.local[k] = localStorage.getItem(k); } } catch (e) { out.errors.push('local ' + e); }
        try { for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); out.session[k] = sessionStorage.getItem(k); } } catch (e) { out.errors.push('session ' + e); }
        try {
          for (const info of await indexedDB.databases()) {
            const db = await new Promise((res, rej) => { const o = indexedDB.open(info.name); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
            const stores = {};
            for (const name of [...db.objectStoreNames]) {
              stores[name] = await new Promise((res, rej) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
            }
            db.close();
            out.idb[info.name] = stores;
          }
        } catch (e) { out.errors.push('idb ' + e); }
        return JSON.stringify(out);
      })()`;
      const cleanScript = `(async () => { try { localStorage.removeItem(${JSON.stringify(MARK)}); sessionStorage.removeItem(${JSON.stringify(MARK)}); await new Promise(res => { const r = indexedDB.deleteDatabase(${JSON.stringify(MARK)}); r.onsuccess = r.onerror = r.onblocked = () => res(); }); } catch (e) { /* the marker is harmless */ } return true; })()`;
      const dump = await js<string>(dumpScript(true));
      await js<boolean>(cleanScript);
      const parsed = JSON.parse(dump) as { local: Record<string, string>; session: Record<string, string>; idb: Record<string, unknown>; errors: string[] };
      if (parsed.errors.length > 0) throw new Error(`the page storage dump had errors: ${parsed.errors.join('; ')}`);
      const hasMark = [MARK in parsed.local, MARK in parsed.session, MARK in parsed.idb];
      if (!hasMark.every(Boolean)) throw new Error(`the page storage dump misses its own marker (localStorage ${hasMark[0]}, sessionStorage ${hasMark[1]}, IndexedDB ${hasMark[2]}): the dump cannot show a leak`);
      const dumpBuf = Buffer.from(dump, 'utf8');
      const inDump = [...forbidden, { label: 'custom set name', value: CUSTOM }, ...CUSTOM_IDS.map(id => ({ label: `custom set implant ${id}`, value: id }))].filter(n => holdsToken(dumpBuf, n.value, (n as { jsonKey?: string }).jsonKey));
      if (inDump.length > 0) throw new Error(`the page storage (localStorage, sessionStorage, IndexedDB) holds: ${inDump.map(n => n.label).join('; ')}`);
      console.log(`INFO privacy scan: ${leaked.files} files, ${leaked.bytes} bytes, ${forbidden.length} needles (logs included), none found; the custom set found in ${[...new Set(control.hits.map(h => path.basename(h.file)))].join(', ')}; page storage dump ${dump.length} chars (${Object.keys(parsed.idb).length} IndexedDB databases), marker seen in all three, none found`);

      // -- delete: the question, then the set is gone, also after a reload
      await waitFor('Delete', 5_000, () => topClick('Delete'));
      await waitFor('the delete question', 5_000, async () => (await topText()).includes(`Delete ${CUSTOM}?`));
      await shot('fm-impl-delete');
      await waitFor('Delete in the question', 5_000, () => topClick('Delete'));
      await waitFor('the set gone from My sets', 10_000, async () => !(await topText()).includes(CUSTOM) && !(await topText()).includes('Delete'));
      await waitFor('Close', 5_000, () => topClick('Close'));
      await fx.reload();
      await openGood();
      await openMySets();
      if ((await topText()).includes(CUSTOM)) throw new Error('the deleted set came back after a reload');
      await waitFor('Close', 5_000, () => topClick('Close'));
      // the scan again after the whole walk: the deleted set may linger in free pages, the clone and skill answers still must not be there
      const after = scanForLeaks(roots, forbidden);
      if (after.hits.length > 0) throw new Error(`after the delete, answers that must stay in memory are on disk: ${after.hits.slice(0, 6).map(h => `${h.label} in ${h.file}`).join('; ')}`);
      prompter.mode = 'allow';
      if (prompter.unexpected.length > 0) throw new Error(`${prompter.unexpected.length} permission question(s) came up that this walk did not expect`);
    }],
    // ---- The solver and the batch in the real host with the real engine, driven through the real UI as FM-skills drives it: a fit that does not fit for Gamma Fixture, Fix and Downgrade from the row
    // menu, Apply as a draft; then a doctrine file imported as a collection, Convert for Gamma Fixture from the collection menu with a picked class of hulls, the report and the results folder, and a
    // second, cancelled run that keeps the drafts it had. The plugin has no `ai` permission and no network but the Data API: the check watches the host methods and the plugin session's https requests.
    ['FM-solver', async () => {
      current = 'FM-solver';
      const watch = watchPage();
      try {
        await fx.reload();
        await importEft(FIX, 1);
        await openFit('FMR fix');
        await waitFor('the fix fit with its numbers', 30_000, async () => { const e = await editor(); return e.includes('FMR fix') && railNumbers(e) !== null; });
        await pickSkills(FX.gamma.name);
        await waitFor('Cannot fly for Gamma (no Hull Upgrades)', 30_000, async () => /Cannot fly/.test(await editor()));
        // Fix, from the row menu.
        await openRowMenu('FMR fix', `Fix for ${FX.gamma.name}`);
        await waitFor('the Fix dialog', 10_000, async () => (await dlgText()).includes(`Fix for ${FX.gamma.name}`));
        await waitFor('the baseline table', 20_000, async () => /As Gamma Fixture flies it now/.test(await dlgText()) && /does not fit/.test(await dlgText()));   // The flown baseline says it does not fit
        await waitFor('Find', 5_000, () => dlgClick('Find'));
        // The default bar (98 % of DPS and EHP as flown) cannot be kept without Hull Upgrades, and the result says why.
        await waitDlg('SV-5: no fit at 98 %', 40_000, x => x.includes(`No fit keeps DPS and EHP at 98 % of as flown for ${FX.gamma.name}.`) && x.includes('Limited by Hull Upgrades not trained.'));
        console.log(`INFO solver: Fix at 98 % "${(await dlgText()).slice(0, 260)}"`);
        // Lower the bar (the fallback form again), keep 90 %: a fit.
        await waitFor('Lower the bar', 5_000, () => dlgClick('Lower the bar'));
        await waitFor('the tolerance field', 5_000, () => has('.fm-dlg input[aria-label="Tolerance in percent"]'));
        await js(`(() => { const i = document.querySelector('.fm-dlg input[aria-label="Tolerance in percent"]'); i.value = '90'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await waitFor('Find', 5_000, () => dlgClick('Find'));
        await waitDlg('SV-3: a found fit', 40_000, x => new RegExp(`Found a fit for ${FX.gamma.name}: \\d+ changes?\\. Against as flown`).test(x));
        const fixText = await dlgText();
        if (!(await js<boolean>(`document.querySelectorAll('.fm-dlg .fm-diff li').length >= 1`))) throw new Error(`the Fix result lists no change: "${fixText}"`);
        const draftsBefore = await draftCount();
        await waitFor('Open draft', 5_000, () => dlgClick('Open draft'));
        await waitFor('the draft open in the editor and the dialog gone', 20_000, async () => !(await has('.fm-dlg')) && !/Cannot fly/.test(await editor()) && railNumbers(await editor()) !== null);
        await waitFor('one more draft', 10_000, async () => (await draftCount()) === draftsBefore + 1);
        // Downgrade, from the row menu of the original fit.
        await openRowMenu('FMR fix', `Downgrade to what ${FX.gamma.name} can use`);
        await waitFor('the Downgrade dialog', 10_000, async () => (await dlgText()).includes(`Downgrade to what ${FX.gamma.name} can use`));
        await waitFor('Find', 5_000, () => dlgClick('Find'));
        await waitFor('SV-3 or SV-4 for the downgrade', 40_000, async () => new RegExp(`Found a fit for ${FX.gamma.name}: 1 change`).test(await dlgText()) || /swapped to versions? Gamma Fixture can use/.test(await dlgText()));
        console.log(`INFO solver: Fix "${fixText.slice(0, 160)}"; Downgrade "${(await dlgText()).slice(0, 160)}"`);
        await waitFor('Close', 5_000, () => dlgClick('Close'));
        await waitFor('the dialog closed', 5_000, async () => !(await has('.fm-dlg')));
        // A result with no fit: the same fit for Alpha, whose Caldari Frigate is IV, cannot be fixed on the Hawk hull.
        await pickSkills(FX.alpha.name);
        // The button names Alpha at once, but the row menu offers Fix only once Alpha's skills are read (solverPilot is null until then). Wait for what only Alpha's skills show, as FM-skills does.
        await waitFor('Alpha\'s skills applied (Missing skill: Caldari Frigate V (has IV))', 30_000, async () => (await editor()).includes('Missing skill: Caldari Frigate V (has IV)'));
        await openRowMenu('FMR fix', `Fix for ${FX.alpha.name}`);
        await waitFor('the Fix dialog for Alpha', 10_000, async () => (await dlgText()).includes(`Fix for ${FX.alpha.name}`));
        await waitFor('Find', 5_000, () => dlgClick('Find'));
        await waitFor('SV-5: Limited by', 40_000, async () => /Limited by/.test(await dlgText()));
        console.log(`INFO solver: no fit for Alpha "${(await dlgText()).slice(0, 220)}"`);
        await waitFor('Close', 5_000, () => dlgClick('Close') || dlgClick('Cancel'));
      } finally { watch.stop(); }
      watch.check('FM-solver');
    }],
    ['FM-batch', async () => {
      current = 'FM-batch';
      const watch = watchPage();
      try {
        await fx.reload();
        await pickSkills(FX.gamma.name);
        await waitFor('the Drafts folder', 10_000, () => js<boolean>(`[...document.querySelectorAll('[role="treeitem"]')].some(x => (x.querySelector('.fm-nm') ?? x).textContent.trim().startsWith('Drafts'))`));
        const drafts0 = await draftCount();                 // drafts of the earlier sub-checks stay in the library
        // The doctrine file: pasted as a page-level paste, read, added to a Corporation collection.
        await js(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(DOCTRINE)}); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
        await waitFor('the Import dialog with the text', 10_000, () => has('[role="dialog"] textarea'));
        await waitFor('the Read button', 5_000, () => clickText('[role="dialog"] button', 'Read'));
        await waitFor('the preview with its targets', 30_000, () => js<boolean>(`document.querySelectorAll('[role="dialog"] input[type="radio"]').length >= 3`));
        await js(`(() => { const r = [...document.querySelectorAll('[role="dialog"] input[type="radio"]')].find(x => /^\\s*Corporation\\s*$/.test((x.closest('label') ?? x.parentElement ?? x).textContent)); if (!r) throw new Error('no Corporation radio'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); const n = document.querySelector('[role="dialog"] .fm-field input:not([type])'); if (!n) throw new Error('no collection name field'); n.value = 'FMR doctrine'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await waitFor('the Import button', 5_000, () => clickText('[role="dialog"] button', 'Import'));
        await waitFor('the import toast', 30_000, async () => (await page()).includes('Imported 2 fits into'));
        await clickText('[role="dialog"] button', 'Close');
        // Convert for Gamma from the collection's menu.
        await openNodeMenu('FMR doctrine', `Convert for ${FX.gamma.name}`);
        await waitFor('the Convert dialog with its hulls', 30_000, async () => (await has('.fm-dlg .fm-fchip')) && /Convert 2 fits? for/.test(await dlgText()));
        const chips = await js<string[]>(`[...document.querySelectorAll('.fm-dlg .fm-fchip')].map(b => b.textContent.trim() + '|' + b.getAttribute('aria-pressed'))`);
        console.log(`INFO batch: chips ${JSON.stringify(chips)}`);
        // Pick the target hulls: all classes off, then one class.
        const chip = (label: string): Promise<boolean> => js<boolean>(`(() => { const b = [...document.querySelectorAll('.fm-dlg .fm-fchip')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);
        await waitFor('all classes off', 5_000, async () => { await chip(`Every hull ${FX.gamma.name} can fly`); return (await js<number>(`document.querySelectorAll('.fm-dlg .fm-fchip[aria-pressed="true"]').length`)) === 0; });
        await waitFor('the Assault Frigate class', 5_000, () => chip('Assault Frigate'));
        await waitDlg('the estimate', 5_000, x => /Convert 2 fits for Gamma Fixture to \d+ hulls?: \d+ pairs?/.test(x));
        console.log(`INFO batch: setup "${(await dlgText()).slice(-260)}"`);
        const started = Date.now();
        await waitFor('Start', 5_000, () => dlgClick('Start'));
        await waitDlg('SV-9: the report', 120_000, x => /Done: \d+ drafts? in 'Conversion results/.test(x));
        console.log(`INFO batch: ran ${Date.now() - started} ms: "${(await dlgText()).slice(0, 300)}"`);
        const report = await js<Array<{ fit: string; hull: string; outcome: string }>>(`[...document.querySelectorAll('.fm-dlg tbody tr:not(.is-warns)')].map(r => { const c = [...r.children].map(x => x.textContent.trim()); return { fit: c[0], hull: c[1], outcome: c[2] }; })`);
        console.log(`INFO batch: report ${JSON.stringify(report)}`);
        // The report: one row per pair, each with an outcome.
        if (report.length !== 6 || !report.every(r => /Found|Downgraded|Uncertain|No fit/.test(r.outcome) && r.fit.startsWith('FMR doc ') && r.hull !== '')) throw new Error(`the report does not have 6 pair rows with an outcome: ${JSON.stringify(report)}`);
        if (!/ΔDPS/.test(await dlgText()) || !/ΔEHP/.test(await dlgText())) throw new Error('the report has no ΔDPS and ΔEHP columns');
        await waitFor('Open results', 5_000, () => dlgClick('Open results'));
        await waitFor('the dialog closed', 5_000, async () => !(await has('.fm-dlg')));
        // The results folder holds the drafts (first in the live tree, then from a fresh page load).
        const folderRows = (): Promise<string[]> => js<string[]>(`[...document.querySelectorAll('[role="treeitem"]')].map(x => x.innerText.replace(/\\s+/g, ' ').trim()).filter(x => x.startsWith('Conversion results'))`);
        await waitFor('the live tree shows the results folder with its 6 drafts after Open results (no reload)', 10_000, async () => (await folderRows()).some(x => /^Conversion results \d{4}-\d{2}-\d{2} · Gamma Fixture 6$/.test(x)));
        await fx.reload();
        await waitFor('the results folder with its 6 drafts', 20_000, async () => {
          await js(`(() => { for (const e of document.querySelectorAll('[role="treeitem"][aria-expanded="false"]')) if (/^\\s*LOCAL/i.test(e.textContent)) e.click(); })()`);
          return (await folderRows()).some(x => /^Conversion results \d{4}-\d{2}-\d{2} · Gamma Fixture 6$/.test(x));
        });
        await waitFor('Drafts unchanged: the 6 batch drafts are listed in the results folder only (owner test 3 U4)', 10_000, async () => (await draftCount()) === drafts0);
        console.log(`INFO batch: report ${JSON.stringify(report.map(r => `${r.fit}>${r.hull}:${r.outcome}`))}; folders ${JSON.stringify(await folderRows())}; the live tree showed the folder after Open results`);

        // A second, longer run, cancelled while it runs: the drafts it had finished stay.
        await pickSkills(FX.gamma.name);
        await openNodeMenu('FMR doctrine', `Convert for ${FX.gamma.name}`);
        await waitFor('the Convert dialog with its hulls', 30_000, async () => (await has('.fm-dlg .fm-fchip')) && /Convert 2 fits? for/.test(await dlgText()));
        // the setup starts with the classes of the source fits picked; pick every class: the longest run the setup offers
        const chip2 = (label: string): Promise<boolean> => js<boolean>(`(() => { const b = [...document.querySelectorAll('.fm-dlg .fm-fchip')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);
        await waitFor('every class picked', 8_000, async () => {
          if ((await js<number>(`document.querySelectorAll('.fm-dlg .fm-fchip[aria-pressed="false"]').length`)) === 0) return true;
          await chip2(`Every hull ${FX.gamma.name} can fly`); return false;
        });
        await waitDlg('the estimate', 5_000, x => /Convert 2 fits for Gamma Fixture to \d+ hulls: \d+ pairs/.test(x));
        const pairs = Number(/: (\d+) pairs/.exec(await dlgText())![1]);
        if (pairs < 40) throw new Error(`the picked classes have only ${pairs} pairs: too short a run to cancel`);
        // Cancel is pressed by the page itself the moment the dialog first shows a finished pair (and not all of them): a poll from here sees the job finish (90 pairs take a few seconds on a quick machine) before it can click. The dialog shows the counts as soon as the status is in, before the pages are read (batch-view poll): the first status arrives well inside the run.
        await js(`(() => { window.__fmCancelPressed = false; const ob = new MutationObserver(() => { const d = document.querySelector('.fm-dlg'); const m = d && /Converting… (\\d+) of (\\d+)\\./.exec(d.textContent); if (!m || Number(m[1]) < 1 || Number(m[1]) >= Number(m[2])) return; const b = [...d.querySelectorAll('button')].find(x => x.textContent.trim() === 'Cancel' && !x.disabled); if (!b) return; ob.disconnect(); window.__fmCancelPressed = true; window.__fmCancelText = d.textContent.slice(0, 120); b.click(); }); ob.observe(document.body, { subtree: true, childList: true, characterData: true }); })()`);
        await waitFor('Start', 5_000, () => dlgClick('Start'));
        const startedAt = Date.now();
        await waitFor('Cancel pressed after the first finished pair', 60_000, () => js<boolean>(`window.__fmCancelPressed === true`));
        console.log(`INFO batch: Cancel pressed ${Date.now() - startedAt} ms after Start on "${await js<string>('window.__fmCancelText')}"`);
        let cut: RegExpExecArray | null = null;
        await waitDlg('the cancelled line', 30_000, x => { cut = /Cancelled after (\d+) of (\d+)\. (\d+) drafts? kept\./.exec(x); return cut !== null; });
        const [, doneN, totalN, keptN] = cut!.map(Number) as number[];
        if (!(keptN >= 1 && doneN < totalN && totalN === pairs)) throw new Error(`the cancelled run kept ${keptN} drafts after ${doneN} of ${totalN} (pairs ${pairs})`);
        await waitFor('Close', 5_000, () => dlgClick('Close'));
        await fx.reload();
        await waitFor('the cancelled run keeps its drafts', 20_000, async () => {
          await js(`(() => { for (const e of document.querySelectorAll('[role="treeitem"][aria-expanded="false"]')) if (/^\\s*LOCAL/i.test(e.textContent)) e.click(); })()`);
          const rows = await folderRows();
          return rows.length === 2 && rows.some(x => new RegExp(`^Conversion results \\d{4}-\\d{2}-\\d{2} \\(2\\) · .* ${keptN}$`).test(x)) && (await draftCount()) === drafts0;   // the kept drafts sit in the results folder only
        });
        // The cancelled run is closed (the cancelled report was shown and the user left it): a page that comes back does not offer it again, however long the recover pass has had.
        await sleep(3_000);
        if (await has('.fm-dlg')) throw new Error(`a cancelled run came back as a dialog after the reload: "${(await dlgText()).slice(0, 200)}"`);
        console.log(`INFO batch: cancelled after ${doneN} of ${totalN}, ${keptN} drafts kept, no recover dialog after the reload; folders ${JSON.stringify(await folderRows())}`);
      } finally { watch.stop(); }
      watch.check('FM-batch');
    }],
    ['FM-search-range', async () => {
      current = 'FM-search-range';
      // A real Shift-click on a search result picks the range and leaves it picked; the browser paints no text selection across the rows and the click opens no fit.
      const watch = watchPage();
      try {
        const SB = `document.querySelector('input[type="search"]:not(.fm-dlg input)')`;
        await waitFor('the search box', 10_000, () => js<boolean>(`${SB} !== null`));
        await js(`(() => { const i = ${SB}; i.focus(); i.value = 'FMR doc'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        const rowsJs = `[...document.querySelectorAll('.fm-srr[role="option"]')].filter(x => x.querySelector('.fm-cb'))`;
        await waitFor('at least 3 result rows', 20_000, async () => (await js<number>(`${rowsJs}.length`)) >= 3);
        await sleep(500);
        const before = await editor();
        const wc = host.viewOf(ID)!.webContents;
        const at = (i: number, sel: string): Promise<{ x: number; y: number }> => js<{ x: number; y: number }>(`(() => { const r = (${rowsJs})[${i}]${sel === '' ? '' : `.querySelector(${JSON.stringify(sel)})`}.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width / 2, 40)), y: Math.round(r.top + r.height / 2) }; })()`);
        const press = (pt: { x: number; y: number }, modifiers: Array<'shift'>): void => {
          wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
          wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers });
          wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers });
        };
        press(await at(0, '.fm-cb'), []);                      // result 1: its check box
        await waitFor('result 1 ticked', 5_000, async () => (await js<string>(`(${rowsJs})[0].getAttribute('aria-checked')`)) === 'true');
        const pt3 = await at(2, '.fm-nm');                     // result 3: its name, with Shift held
        press(pt3, ['shift']);
        await waitFor('three ticked rows', 5_000, async () => (await js<number>(`(${rowsJs}).filter(x => x.getAttribute('aria-checked') === 'true').length`)) === 3);
        await sleep(500);                                      // the old fault blinked, then everything deselected
        const ticked = await js<string>(`(${rowsJs}).slice(0, 4).map(x => x.getAttribute('aria-checked')).join(',')`);
        if (!ticked.startsWith('true,true,true')) throw new Error(`the range did not stay ticked after 500 ms: ${ticked}`);
        const sel = await js<string>(`String(window.getSelection())`);
        if (sel !== '') throw new Error(`a text selection was painted by the Shift-click: "${sel.slice(0, 120)}"`);
        if ((await editor()) !== before) throw new Error('the Shift-click opened another fit in the editor');
        console.log(`INFO search-range: ticked ${ticked}, selection empty, editor unchanged`);
      } finally {
        await js(`(() => { const i = document.querySelector('input[type="search"]:not(.fm-dlg input)'); if (i) { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
        watch.stop();
      }
      watch.check('FM-search-range');
    }],
    // A filled subsystem slot opens the module browser for its kind (not the slot menu), names what it replaces, and a pick replaces it in one step.
    ['FMR-t2', async () => {
      current = 'FMR-t2';
      await place(1280, 800);
      await importEft(TENGU, 1);
      await waitFor('the Open button of the toast', 5_000, () => clickText('.fm-toast button', 'Open'));
      await openFit('FMR tengu');
      const coreRing = `[...document.querySelectorAll('.fm-ring .fm-slot')].find(s => (s.getAttribute('aria-label') || '').startsWith('Core: Tengu Core'))`;
      await waitFor('the Tengu with its Core subsystem in the ring', 30_000, async () => (await editor()).includes('FMR tengu') && await js<boolean>(`!!(${coreRing})`));
      if (await has('.fm-mb')) { await js(`document.querySelector('.fm-mb .fm-ib').click()`); await waitFor('the browser closed', 5_000, async () => !(await has('.fm-mb'))); }
      const installed = await js<string>(`(${coreRing}).getAttribute('aria-label').slice('Core: '.length)`);
      if (!/^Tengu Core - /.test(installed)) throw new Error(`the Core slot holds "${installed}"`);
      type B = { rows: Array<{ name: string; cur: string }>; chips: string[]; hints: string[]; remove: string[]; menu: boolean; searching: boolean };
      const state = (): Promise<B | null> => js<B | null>(`(() => { const mb = document.querySelector('.fm-mb'); if (!mb) return null;
        return { rows: [...mb.querySelectorAll('.fm-mbr[role="option"]')].map(r => ({ name: r.querySelector('.fm-nm').firstChild.textContent.trim(), cur: (r.querySelector('.fm-bdg') || { textContent: '' }).textContent.trim() })),
          chips: [...mb.querySelectorAll('.fm-filter button')].map(c => c.textContent.trim()), hints: [...mb.querySelectorAll('.fm-mb-h')].map(h => h.innerText.replace(/\\s+/g, ' ').trim()),
          remove: [...mb.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Remove').map(b => b.getAttribute('aria-label') || ''), menu: !!document.querySelector('[role="menu"]'), searching: /Searching/i.test(mb.innerText) }; })()`);
      /** The browser of a filled Core slot: no slot menu, the chip, the Replaces row with Remove, only Core subsystems, the installed one Current. */
      const assertCore = async (what: string): Promise<B> => {
        await waitFor(`${what}: the module browser with Core subsystems`, 30_000, async () => { const b = await state(); return b !== null && b.rows.length > 0 && b.rows.every((r) => r.name.startsWith('Tengu Core - ')); });
        await sleep(300);
        const b = (await state())!;
        if (b.menu) throw new Error(`${what}: the slot menu is open as well as the browser`);
        if (!b.chips.some((c) => /Slot: Core\b/.test(c))) throw new Error(`${what}: no chip "Slot: Core": ${JSON.stringify(b.chips)}`);
        const rep = b.hints.find((h) => /^Replaces /.test(h));
        if (rep === undefined || !rep.startsWith(`Replaces ${installed}.`)) throw new Error(`${what}: no "Replaces ${installed}." row: ${JSON.stringify(b.hints)}`);
        if (!/ Remove$/.test(rep) || b.remove.length !== 1 || b.remove[0] !== `Remove ${installed}`) throw new Error(`${what}: the Replaces row has no Remove for the installed module: ${JSON.stringify({ rep, remove: b.remove })}`);
        const bad = b.rows.filter((r) => !r.name.startsWith('Tengu Core - '));
        if (bad.length > 0) throw new Error(`${what}: the list holds non-Core rows: ${JSON.stringify(bad.map((r) => r.name))}`);
        const cur = b.rows.filter((r) => r.cur === 'Current');
        if (cur.length !== 1 || cur[0]!.name !== installed) throw new Error(`${what}: ${cur.length} rows marked Current (${JSON.stringify(cur)}), want only ${installed}`);
        if (b.rows.length < 2) throw new Error(`${what}: only ${b.rows.length} Core subsystem listed, a replace cannot be tried`);
        console.log(`INFO t2 ${what}: ${b.rows.length} Core subsystems listed, Current = ${installed}, chips ${JSON.stringify(b.chips)}, replaces row "${rep}"`);
        return b;
      };
      // From the ring.
      await js(`(${coreRing}).click()`);
      await assertCore('ring');
      await js(`document.querySelector('.fm-mb').scrollIntoView({ block: 'nearest' })`);
      await sleep(200);
      await shot('fm-t2-browser-dark');
      await inLight(async () => { await shot('fm-t2-browser-light'); });
      // The narrow editor (540 px): the Replaces row wraps inside the pane, nothing runs off to the side.
      await place(540, 700);
      await js(`document.querySelector('.fm-mb').scrollIntoView({ block: 'center' })`);
      await sleep(300);
      const nar = await js<{ pane: number; page: [number, number]; rep: [number, number, number, number]; box: [number, number]; lh: number }>(`(() => { const p = document.querySelector('.fm-ed-pane').getBoundingClientRect(), mb = document.querySelector('.fm-mb').getBoundingClientRect();
        const h = [...document.querySelectorAll('.fm-mb .fm-mb-h')].find(x => /^Replaces /.test(x.innerText)), sp = h.querySelector('.fm-small'), r = sp.getBoundingClientRect();
        return { pane: Math.round(p.width), page: [document.documentElement.scrollWidth, innerWidth], rep: [Math.round(r.left), Math.round(r.right), Math.round(r.height), Math.round(h.getBoundingClientRect().right)], box: [Math.round(mb.left), Math.round(mb.right)], lh: parseFloat(getComputedStyle(sp).lineHeight) || 16 }; })()`);
      const lines = Math.round(nar.rep[2] / nar.lh);
      console.log(`INFO t2 narrow: editor pane ${nar.pane} px, page ${nar.page.join('/')}, Replaces text x ${nar.rep[0]}..${nar.rep[1]} (${nar.rep[2]} px high = ${lines} line(s)), browser x ${nar.box.join('..')}`);
      if (nar.pane > 540) throw new Error(`540x700: the editor pane is ${nar.pane} px, want at most 540`);
      if (nar.page[0] > nar.page[1]) throw new Error(`540x700: the page scrolls sideways (${nar.page.join('/')})`);
      if (nar.rep[1] > nar.box[1] + 1 || nar.rep[0] < nar.box[0] - 1) throw new Error(`540x700: the Replaces text runs out of the browser box (${nar.rep.join(',')} in ${nar.box.join('..')})`);
      await shot('fm-t2-narrow');
      // Narrower still (a window manager may refuse it): the Replaces row has to stay inside the browser box.
      try {
        await place(360, 700);
        await js(`document.querySelector('.fm-mb').scrollIntoView({ block: 'center' })`);
        await sleep(300);
        const n2 = await js<{ page: [number, number]; rep: [number, number, number]; box: [number, number]; lh: number }>(`(() => { const mb = document.querySelector('.fm-mb').getBoundingClientRect(); const h = [...document.querySelectorAll('.fm-mb .fm-mb-h')].find(x => /^Replaces /.test(x.innerText)), sp = h.querySelector('.fm-small'), r = sp.getBoundingClientRect();
          return { page: [document.documentElement.scrollWidth, innerWidth], rep: [Math.round(r.left), Math.round(r.right), Math.round(r.height)], box: [Math.round(mb.left), Math.round(mb.right)], lh: parseFloat(getComputedStyle(sp).lineHeight) || 16 }; })()`);
        console.log(`INFO t2 360 px: page ${n2.page.join('/')}, Replaces text x ${n2.rep[0]}..${n2.rep[1]} (${Math.round(n2.rep[2] / n2.lh)} line(s)), browser x ${n2.box.join('..')}`);
        if (n2.page[0] > n2.page[1]) throw new Error(`360x700: the page scrolls sideways (${n2.page.join('/')})`);
        if (n2.rep[1] > n2.box[1] + 1) throw new Error(`360x700: the Replaces text runs out of the browser box`);
        await shot('fm-t2-narrow-360');
      } catch (e) { if (!/did not happen within/.test(String((e as Error).message))) throw e; console.log(`INFO t2 360 px: the window did not reach 360 px (${String((e as Error).message).slice(0, 80)})`); }
      await place(1280, 800);
      // From the list: close the browser, switch to the list view, click the Core row.
      await js(`document.querySelector('.fm-mb .fm-ib').click()`);
      await waitFor('the browser closed', 5_000, async () => !(await has('.fm-mb')));
      await waitFor('the List tab', 5_000, () => clickText('[role="tab"]', 'List'));
      const coreRow = `[...document.querySelectorAll('.fm-slr')].find(r => r.textContent.includes(${JSON.stringify(installed)}))`;
      await waitFor('the Core row in the list', 10_000, () => js<boolean>(`!!(${coreRow})`));
      await js(`(${coreRow}).click()`);
      const b2 = await assertCore('list');
      // A pick replaces in one step: Remove is never clicked, and the Core slot holds the new module, alone.
      const pick = b2.rows.find((r) => r.cur !== 'Current')!.name;
      await js(`(() => { const r = [...document.querySelectorAll('.fm-mbr[role="option"]')].find(x => x.querySelector('.fm-nm').firstChild.textContent.trim() === ${JSON.stringify(pick)}); r.click(); })()`);
      await waitFor(`the Core slot to hold ${pick}`, 20_000, () => js<boolean>(`[...document.querySelectorAll('.fm-slr')].some(r => r.textContent.includes(${JSON.stringify(pick)})) && ![...document.querySelectorAll('.fm-slr')].some(r => r.textContent.includes(${JSON.stringify(installed)}))`));
      const after = await js<{ core: number; extra: boolean }>(`({ core: [...document.querySelectorAll('.fm-slr')].filter(r => r.textContent.includes('Tengu Core - ')).length, extra: /second Core|Extra:/.test(document.body.innerText) })`);
      if (after.core !== 1 || after.extra) throw new Error(`after the pick the list shows ${after.core} Core rows and ${after.extra ? 'an extra-subsystem flag' : 'no flag'}: the pick did not replace`);
      await waitFor('Current on the new module', 20_000, async () => { const b = await state(); return b !== null && b.rows.some((r) => r.name === pick && r.cur === 'Current'); });
      console.log(`INFO t2 replace: ${installed} -> ${pick} in one click (Remove never clicked), one Core row, no extra flag`);
      await waitFor('the Ring tab', 5_000, () => clickText('[role="tab"]', 'Ring'));
      await js(`document.querySelector('.fm-mb .fm-ib')?.click()`);
    }],
    // A loaded charge is a solid box on the slot, a module that takes one and has none a dashed box, a slot that cannot take one nothing.
    ['FMR-charge', async () => {
      current = 'FMR-charge';
      await place(1280, 800);
      await importEft(CHG, 1);
      await waitFor('the Open button of the toast', 5_000, () => clickText('.fm-toast button', 'Open'));
      await openFit('FMR chg');
      await waitFor('the Hawk with launchers in the ring', 30_000, async () => (await editor()).includes('FMR chg') && await js<boolean>(`[...document.querySelectorAll('.fm-ring .fm-slot')].some(s => (s.getAttribute('aria-label') || '').startsWith('Rocket Launcher II'))`));
      await waitFor('the Ring tab', 5_000, () => clickText('[role="tab"]', 'Ring'));
      type Sl = { label: string; empty: boolean; chg: boolean; none: boolean; title: string | null };
      const ring = (): Promise<Sl[]> => js<Sl[]>(`[...document.querySelectorAll('.fm-ring .fm-slot')].map(s => ({ label: s.getAttribute('aria-label') || '', empty: s.classList.contains('is-empty'), chg: !!s.querySelector('.fm-chg'), none: !!s.querySelector('.fm-chg.is-none'), title: s.getAttribute('title') }))`);
      const verifyRing = (sl: Sl[], loaded: number, none: number, what: string): void => {
        const empty = sl.filter((s) => s.empty);
        if (empty.length === 0) throw new Error(`${what}: the ring has no empty slot to show`);
        if (empty.some((s) => s.chg)) throw new Error(`${what}: an empty slot has a charge box: ${JSON.stringify(empty.filter((s) => s.chg))}`);
        const ln = sl.filter((s) => s.label.startsWith('Rocket Launcher II'));
        if (ln.length !== 3) throw new Error(`${what}: ${ln.length} launcher slots, want 3`);
        const ld = ln.filter((s) => s.chg && !s.none), nn = ln.filter((s) => s.none);
        if (ld.length !== loaded || nn.length !== none) throw new Error(`${what}: ${ld.length} loaded and ${nn.length} no-charge boxes, want ${loaded} and ${none}: ${JSON.stringify(ln)}`);
        if (ld.some((s) => !s.label.includes('Scourge Rocket'))) throw new Error(`${what}: a loaded slot does not name its charge: ${JSON.stringify(ld)}`);
        if (nn.some((s) => !/, no charge$/.test(s.label))) throw new Error(`${what}: a no-charge slot does not say so: ${JSON.stringify(nn)}`);
        if (sl.some((s) => s.title !== null)) throw new Error(`${what}: a ring slot has a title (the aria-label names it): ${JSON.stringify(sl.filter((s) => s.title !== null))}`);
        const other = sl.filter((s) => !s.empty && !s.label.startsWith('Rocket Launcher II'));
        if (other.some((s) => s.chg)) throw new Error(`${what}: a module that takes no charge has a box: ${JSON.stringify(other.filter((s) => s.chg))}`);
      };
      await waitFor('the three loaded launchers', 20_000, async () => (await ring()).filter((s) => s.chg && !s.none).length === 3);
      await waitFor('the empty slots (the engine has drawn the hull)', 30_000, async () => (await ring()).some((s) => s.empty));
      verifyRing(await ring(), 3, 0, 'imported');
      // The charge picker of the slot menu: No charge on one launcher.
      await js(`[...document.querySelectorAll('.fm-ring .fm-slot')].filter(s => (s.getAttribute('aria-label') || '').startsWith('Rocket Launcher II')).pop().click()`);
      await waitFor('the slot menu', 10_000, () => has('[role="menu"]'));
      await waitFor('No charge in the menu', 10_000, () => js<boolean>(`(() => { const i = [...document.querySelectorAll('[role="menu"] [role="menuitemradio"]')].find(x => x.textContent.trim().startsWith('No charge')); if (!i) return false; i.click(); return true; })()`));
      await waitFor('one launcher without a charge', 20_000, async () => (await ring()).filter((s) => s.none).length === 1);
      await sleep(300);
      verifyRing(await ring(), 2, 1, 'after No charge');
      const sl = await ring();
      console.log(`INFO charge ring: ${sl.filter((s) => s.chg && !s.none).length} loaded, ${sl.filter((s) => s.none).length} no charge, ${sl.filter((s) => s.empty).length} empty without a box; labels ${JSON.stringify(sl.filter((s) => !s.empty).map((s) => s.label))}`);
      await js(`document.activeElement && document.activeElement.blur()`);
      await shot('fm-chg-ring-dark');
      await inLight(async () => { await shot('fm-chg-ring-light'); });
      // The list.
      await waitFor('the List tab', 5_000, () => clickText('[role="tab"]', 'List'));
      await waitFor('the list rows', 10_000, () => has('.fm-slr .fm-sli'));
      const rows = await js<Array<{ text: string; empty: boolean; chg: boolean; none: boolean }>>(`[...document.querySelectorAll('.fm-slr')].map(r => ({ text: r.innerText.replace(/\\s+/g, ' ').trim(), empty: r.classList.contains('is-empty'), chg: !!r.querySelector('.fm-sli .fm-chg'), none: !!r.querySelector('.fm-sli .fm-chg.is-none') }))`);
      const lr = rows.filter((r) => r.text.includes('Rocket Launcher II'));
      if (lr.length !== 3 || lr.filter((r) => r.chg && !r.none).length !== 2 || lr.filter((r) => r.none).length !== 1) throw new Error(`list: want 3 launcher rows with 2 loaded and 1 no-charge box: ${JSON.stringify(lr)}`);
      if (lr.filter((r) => r.chg && !r.none).some((r) => !r.text.includes('Scourge Rocket')) || lr.filter((r) => r.none).some((r) => !/no charge/i.test(r.text))) throw new Error(`list: a row does not name its charge or its lack of one: ${JSON.stringify(lr)}`);
      if (rows.filter((r) => r.empty).some((r) => r.chg)) throw new Error('list: an empty row has a charge box');
      if (rows.filter((r) => !r.empty && !r.text.includes('Rocket Launcher II')).some((r) => r.chg)) throw new Error('list: a module that takes no charge has a box');
      console.log(`INFO charge list: ${lr.map((r) => r.text).join(' | ')}`);
      await js(`document.querySelector('.fm-sl').scrollIntoView({ block: 'center' })`);
      await sleep(200);
      await shot('fm-chg-list-dark');
      await inLight(async () => { await shot('fm-chg-list-light'); });
      await waitFor('the Ring tab', 5_000, () => clickText('[role="tab"]', 'Ring'));
    }],
    // Pip bar: the ring charge is a 3 px dashed bar under the slot, No charge a box, a rig slot (rigs take no charge in the product) no box at all; on a dense ring too. Shots: fm-chg-rig-*, fm-chg-dense-*.
    ['FMR-charge-pips', async () => {
      current = 'FMR-charge-pips';
      await place(1280, 800);
      type Pip = { label: string; tier: string; empty: boolean; chg: boolean; none: boolean; h: number; bw: number; bg: boolean; mico: number; slotH: number; ink: boolean };
      const pips = (): Promise<Pip[]> => js<Pip[]>(`(() => { const rg = document.querySelector('.fm-ring'); if (!rg) return []; const pr = document.createElement('i'); pr.style.background = 'var(--fm-warn-ink)'; rg.appendChild(pr); const ink = getComputedStyle(pr).backgroundColor; pr.remove(); return [...document.querySelectorAll('.fm-ring .fm-slot')].map(s => { const c = s.querySelector('.fm-chg'); const cs = c ? getComputedStyle(c) : null; return { label: s.getAttribute('aria-label') || '', tier: s.getAttribute('data-tier') || '', empty: s.classList.contains('is-empty'), chg: !!c, none: !!(c && c.classList.contains('is-none')), h: c ? Math.round(c.getBoundingClientRect().height * 10) / 10 : 0, bw: cs ? parseFloat(cs.borderTopWidth) : 0, bg: !!cs && /gradient/.test(cs.backgroundImage), mico: c ? [...c.querySelectorAll('.fm-mico')].filter(i => getComputedStyle(i).display !== 'none').length : 0, slotH: Math.round(s.getBoundingClientRect().height * 10) / 10, ink: !!cs && cs.backgroundColor === ink }; }); })()`);
      const verify = (sl: Pip[], what: string, dense = false): void => {
        const rig = sl.filter((s) => s.tier === 'r');
        if (rig.length === 0) throw new Error(`${what}: the ring shows no rig slot`);
        if (rig.some((s) => s.chg)) throw new Error(`${what}: a rig slot has a charge box: ${JSON.stringify(rig.filter((s) => s.chg))}`);
        const ld = sl.filter((s) => s.chg && !s.none);
        if (ld.length === 0) throw new Error(`${what}: no loaded slot`);
        const bad = ld.filter((s) => s.h !== 3 || s.bw !== 0 || !s.bg || s.mico !== 0);
        if (bad.length > 0) throw new Error(`${what}: a loaded charge is not a 3 px pip bar (height, border, dashes, no picture): ${JSON.stringify(bad)}`);
        const nn = sl.filter((s) => s.none);
        // On a dense ring a No charge slot is a 3 px strip (no border, warn-ink fill), not a 2 px edge box; other rings keep the 2 px box.
        if (dense) { if (nn.some((s) => s.h !== 3 || s.bw !== 0 || !s.ink)) throw new Error(`${what}: a dense No charge is not a 3 px warn-ink strip: ${JSON.stringify(nn)}`); }
        else if (nn.some((s) => s.bw !== 2 || s.h < 6)) throw new Error(`${what}: a No charge box is not a 2 px edged box: ${JSON.stringify(nn)}`);
        if (sl.some((s) => s.empty && s.chg)) throw new Error(`${what}: an empty slot has a charge box`);
      };
      // normal ring with a rig slot (Hawk)
      await openFit('FMR chg');
      await waitFor('the Hawk ring', 30_000, async () => (await editor()).includes('FMR chg') && (await pips()).some((s) => s.chg && !s.none) && (await pips()).some((s) => s.empty));
      await waitFor('the Ring tab', 5_000, () => clickText('[role="tab"]', 'Ring'));
      await js(`document.activeElement && document.activeElement.blur()`);
      await sleep(300);
      const hawk = await pips();
      verify(hawk, 'Hawk ring');
      console.log(`INFO pips hawk: ${hawk.filter((s) => s.chg && !s.none).length} bar(s), ${hawk.filter((s) => s.none).length} No charge, rigs ${hawk.filter((s) => s.tier === 'r').length} without a box`);
      await shot('fm-chg-rig-dark');
      await inLight(async () => { await shot('fm-chg-rig-light'); });
      // dense ring (Megathron)
      await importEft(CHGD, 1);
      await waitFor('the Open button of the toast', 5_000, () => clickText('.fm-toast button', 'Open'));
      await openFit('FMR chgd');
      await waitFor('the dense Megathron ring', 40_000, async () => { const sl = await pips(); return (await editor()).includes('FMR chgd') && sl.length >= 20 && sl.some((s) => s.chg && !s.none); });
      await waitFor('the No charge boxes', 20_000, async () => (await pips()).filter((s) => s.none).length >= 1);
      await sleep(500);
      const dense = await js<boolean>(`document.querySelector('.fm-ring').classList.contains('is-dense')`);
      if (!dense) throw new Error('the Megathron ring is not dense at 1280x800');
      const d = await pips();
      verify(d, 'dense ring', true);
      if (d.every((s) => !s.empty || s.tier !== 'h')) console.log('INFO pips dense: no empty high slot in the shot');
      console.log(`INFO pips dense: ${d.filter((s) => s.chg && !s.none).length} bar(s), ${d.filter((s) => s.none).length} No charge, ${d.filter((s) => s.empty).length} empty, rigs ${d.filter((s) => s.tier === 'r').length} without a box`);
      await js(`document.activeElement && document.activeElement.blur()`);
      await shot('fm-chg-dense-dark');
      await inLight(async () => { await shot('fm-chg-dense-light'); });
    }],
    // ---- FMR-implants: placeFloat, the clone list's live pane and the default set name in the real Chromium. The Gamma fixture has a third jump clone "FMR ten" with ten implants
    // (tools/fake-sso/server.mjs). The Implants button is pinned (position: fixed, test only) near the top, the middle and the bottom of the view, at three window heights and four widths (below 560 px the
    // list is a bottom sheet, not a float). Per state: the float never covers its anchor when 142 px or more are free on a side, never the status line or the legal strip; PageDown/PageUp keep the focused row
    // inside the float; the side does not change between the loading menu and the answer; the ten names are listed; shots implants-<w>x<h>-<pos>.png; the rects are printed as INFO lines.
    ['FMR-implants', async () => {
      current = 'FMR-implants';
      const CLONE = 'FMR ten';
      const IDS = [33959, 33960, 33963, 33961, 33962, 33964, 54534, 54537, 54540, 54543];     // tools/fake-sso/server.mjs, clone 9100003: one implant per slot
      const MENU_ANY = '.fm-float [role="menu"], .fm-scrim.is-sheet [role="menu"]';
      const implantsButton = `[...document.querySelectorAll('.fm-ed-pane button')].find(x => /^Implants:/.test(x.textContent.trim()))`;
      const wc = host.viewOf(ID)!.webContents;
      const key = async (k: string): Promise<void> => { wc.sendInputEvent({ type: 'keyDown', keyCode: k }); wc.sendInputEvent({ type: 'keyUp', keyCode: k }); await sleep(120); };
      const fill = async (w: number, h: number): Promise<{ w: number; h: number }> => {
        win.setContentSize(w, h); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: w, height: h } });
        let size = { w: 0, h: 0 };
        await waitFor(`the page to settle at ${w}x${h}`, 8_000, async () => { size = await js<{ w: number; h: number }>(`({ w: innerWidth, h: innerHeight })`); return size.h === h && Math.abs(size.w - w) <= 40; });
        await sleep(400);
        return size;
      };
      const closeAll = async (): Promise<void> => {
        for (let i = 0; i < 4 && await has(MENU_ANY); i++) { await key('Escape'); }
        if (await has(MENU_ANY)) await js(`(() => { const b = ${implantsButton}; if (b && b.getAttribute('aria-expanded') === 'true') b.click(); })()`);
        await waitFor('the Implants menu closed', 5_000, async () => !(await has(MENU_ANY)));
      };
      const menuClick = (label: string): Promise<boolean> => js<boolean>(`(() => { const i = [...document.querySelectorAll('.fm-float [role^="menuitem"], .fm-scrim [role^="menuitem"]')].find(x => x.textContent.trim().includes(${JSON.stringify(label)})); if (!i) return false; i.click(); return true; })()`);
      const openMenu = async (): Promise<void> => {
        await waitFor('the Implants menu', 10_000, async () => {
          if (await has(MENU_ANY)) return true;
          await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true' && !(${implantsButton})) t.click(); const b = ${implantsButton}; if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); })()`);
          await sleep(200);
          return has(MENU_ANY);
        });
      };
      /** Pins the Implants button (test only): TOP is its top edge in pixels, or 'bottom' for right above the status line. */
      const pin = (pos: 'top' | 'middle' | 'bottom'): Promise<{ top: number; left: number; bottom: number }> => js(`(() => {
        const b = ${implantsButton}; if (!b) throw new Error('no Implants button');
        const r = b.getBoundingClientRect(); const st = document.querySelector('.fm-status'); const lg = document.querySelector('.fm-legal');
        const edge = Math.min(innerHeight, ...[st, lg].filter(Boolean).map(n => n.getBoundingClientRect()).filter(x => x.height > 0).map(x => x.top));
        const left = Math.max(8, Math.min(Math.round(r.left), innerWidth - Math.round(r.width) - 8));
        const top = ${JSON.stringify(pos)} === 'top' ? 56 : ${JSON.stringify(pos)} === 'middle' ? Math.round(edge / 2 - r.height / 2) : Math.round(edge - r.height - 8);
        b.style.position = 'fixed'; b.style.top = top + 'px'; b.style.left = left + 'px'; b.style.margin = '0'; b.style.zIndex = '5';
        const n = b.getBoundingClientRect(); return { top: n.top, left: n.left, bottom: n.bottom };
      })()`);
      type R = { l: number; t: number; r: number; b: number };
      type S = { win: { w: number; h: number }; box: R | null; sheet: boolean; up: boolean; anchor: R; status: R | null; legal: R | null; active: { inBox: boolean; rect: R | null; text: string }; pane: { top: number; max: number } | null; names: string[]; slots: number };
      const sample = (): Promise<S> => js<S>(`(() => {
        const q = (s) => document.querySelector(s); const rc = (n) => { if (!n) return null; const r = n.getBoundingClientRect(); return r.width === 0 && r.height === 0 ? null : { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
        const fl = q('.fm-float'); const sh = q('.fm-scrim.is-sheet .fm-impsheet') || q('.fm-scrim.is-sheet [role="menu"]'); const box = fl || sh;
        const btn = ${implantsButton}; const a = document.activeElement; const pane = q('.fm-imppane');
        const li = [...document.querySelectorAll('.fm-imppane .fm-implist li')];
        return { win: { w: innerWidth, h: innerHeight }, box: rc(box), sheet: !fl && !!sh, up: !!fl && fl.classList.contains('is-up'), anchor: rc(btn), status: rc(q('.fm-status')), legal: rc(q('.fm-legal')),
          active: { inBox: !!(a && box && box.contains(a)), rect: a ? rc(a) : null, text: a ? a.textContent.trim().slice(0, 40) : '' },
          pane: pane ? { top: pane.scrollTop, max: pane.scrollHeight - pane.clientHeight } : null,
          names: li.map(x => (x.querySelector('.fm-impn') || x).textContent.trim()), slots: li.length };
      })()`);
      const hit = (a: R, b: R): boolean => a.l < b.r - 1 && a.r > b.l + 1 && a.t < b.b - 1 && a.b > b.t + 1;
      const fmt = (r: R | null): string => r === null ? 'none' : `[${Math.round(r.l)},${Math.round(r.t)} ${Math.round(r.r - r.l)}x${Math.round(r.b - r.t)}]`;
      const sideOf = (s: S): string => s.box === null ? 'none' : s.sheet ? 'sheet' : s.box.b <= s.anchor.t + 2 ? 'up' : s.box.t >= s.anchor.b - 2 ? 'down' : 'over';

      // the names the ten ids must show: the engine's own, asked through the page
      const want = await js<string[]>(`(async () => { const out = []; for (let s = 1; s <= 10; s++) { const r = await eveCyno.fit.searchItems({ category: 'implant', implantSlot: s, limit: 200 }); const id = ${JSON.stringify(IDS)}[s - 1]; const it = r.items.find(i => i.typeId === id); if (!it) throw new Error('slot ' + s + ' has no implant ' + id); out.push(it.name); } return out; })()`);
      if (want.length !== 10 || new Set(want).size !== 10) throw new Error(`the engine names for the ten ids: ${JSON.stringify(want)}`);

      prompter.mode = 'other';
      await fx.reload();
      await openGood();
      // The rows are walked by keyboard only. A real pointer (a desktop run on Windows) rests somewhere over the view; when the menu or sheet is laid out under it, Chromium sends a synthetic mouseenter and the
      // menu follows the hover (by design, implants-view.ts menuEl), which moved the focus back to the first row at 360x400 (Windows run 2026-11-20). So the menu ignores the pointer for this walk.
      await js(`(() => { const st = document.createElement('style'); st.id = 'fmr-nopointer'; st.textContent = '.fm-float, .fm-float *, .fm-scrim, .fm-scrim * { pointer-events: none !important; }'; document.head.appendChild(st); })()`);
      const rows: string[] = [];
      let states = 0;
      for (const [w, h] of [[1280, 800], [1280, 600], [1280, 400], [640, 800], [640, 600], [640, 400], [360, 800], [360, 600], [360, 400], [300, 800], [300, 600], [300, 400]] as const) {
        const got = await fill(w, h);
        for (const pos of ['top', 'middle', 'bottom'] as const) {
          const what = `${w}x${h} ${pos}`;
          await closeAll();
          await openMenu();
          await closeAll();                                     // the strip is open now; the pin needs the button
          const pinned = await pin(pos);
          await openMenu();
          await waitFor(`${what}: the clone entry`, 5_000, () => menuClick(`Jump clone of ${FX.gamma.name}`));
          await waitFor(`${what}: the clone rows`, 20_000, async () => (await js<string>(`(document.querySelector(${JSON.stringify(MENU_ANY)}) || { innerText: '' }).innerText`)).includes(`${CLONE} · 10 implants`));
          const before = await sample();
          // walk to the FMR ten row (Down), the pane loads 300 ms later
          for (let i = 0; i < 6; i++) { if (before.active.text.includes(CLONE)) break; await key('Down'); const s = await sample(); if (s.active.text.includes(CLONE)) break; }
          await waitFor(`${what}: the ten implants in the pane`, 20_000, async () => (await sample()).slots === 10);
          await sleep(500);
          const s1 = await sample();
          if (!s1.active.text.includes(CLONE)) throw new Error(`${what}: the focus is on "${s1.active.text}", not on the ${CLONE} row`);
          if (JSON.stringify(s1.names) !== JSON.stringify(want)) throw new Error(`${what}: the pane lists ${JSON.stringify(s1.names)}, want ${JSON.stringify(want)}`);
          if (s1.box === null) throw new Error(`${what}: no float or sheet`);
          const view = { r: s1.win.w, b: s1.win.h };
          if (s1.box.l < -1 || s1.box.r > view.r + 1 || s1.box.t < -1 || (s1.sheet && s1.box.b > view.b + 1)) throw new Error(`${what}: the box leaves the window: ${fmt(s1.box)} in ${s1.win.w}x${s1.win.h}`);
          const edgeTop = Math.min(view.b, ...[s1.status, s1.legal].filter((x): x is R => x !== null).map((x) => x.t));
          const roomDown = edgeTop - 4 - s1.anchor.b; const roomUp = s1.anchor.t - 4;
          const check = (s: S, when: string): void => {
            if (s.box === null || s.sheet) return;
            if (Math.abs(s.anchor.t - pinned.top) > 1) throw new Error(`${what} ${when}: the anchor moved from ${pinned.top} to ${s.anchor.t}`);
            if (Math.max(roomDown, roomUp) >= 142 && hit(s.box, s.anchor)) throw new Error(`${what} ${when}: the float ${fmt(s.box)} covers its anchor ${fmt(s.anchor)} with ${Math.round(Math.max(roomDown, roomUp))} px free (down ${Math.round(roomDown)}, up ${Math.round(roomUp)})`);
            if (s.status !== null && hit(s.box, s.status)) throw new Error(`${what} ${when}: the float ${fmt(s.box)} covers the status line ${fmt(s.status)}`);
            if (s.legal !== null && hit(s.box, s.legal)) throw new Error(`${what} ${when}: the float ${fmt(s.box)} covers the legal strip ${fmt(s.legal)}`);
          };
          check(before, 'loading'); check(s1, 'answer');
          const sideBefore = sideOf(before), sideAfter = sideOf(s1);
          if (!before.sheet && !s1.sheet && sideBefore !== sideAfter && before.box !== null) throw new Error(`${what}: the float flipped from ${sideBefore} to ${sideAfter} when the pane loaded (${fmt(before.box)} -> ${fmt(s1.box)})`);
          // PageDown twice, PageUp twice: the focused row stays inside the box
          const scrollable = s1.pane !== null && s1.pane.max > 2;
          await key('PageDown'); await key('PageDown');
          const s2 = await sample();
          await key('PageUp'); await key('PageUp');
          const s3 = await sample();
          for (const [s, when] of [[s2, 'after PageDown'], [s3, 'after PageUp']] as const) {
            if (s.box === null) throw new Error(`${what} ${when}: the box is gone`);
            if (!s.active.inBox || s.active.rect === null) throw new Error(`${what} ${when}: the focus left the box (on "${s.active.text}")`);
            // A bottom sheet is ONE scrolling box (menu and pane): PageDown scrolls the focused row away by design; it must be back after PageUp. The float has two boxes and keeps the row in view.
            if (s.sheet && s === s2) { console.log(`INFO impl ${what}: sheet after PageDown, focused row ${fmt(s.active.rect)} in box ${fmt(s.box)}`); continue; }
            if (s.active.rect.t < s.box.t - 1 || s.active.rect.b > s.box.b + 1 || s.active.rect.t < 0 || s.active.rect.b > s.win.h + 1) throw new Error(`${what} ${when}: the focused row ${fmt(s.active.rect)} is outside the box ${fmt(s.box)} / window`);
            check(s, when);
          }
          if (scrollable && !(s2.pane!.top > 0)) throw new Error(`${what}: PageDown did not scroll the pane (scrollTop ${s2.pane!.top} of ${s2.pane!.max})`);
          if (scrollable && !(s3.pane!.top < s2.pane!.top)) throw new Error(`${what}: PageUp did not scroll the pane back (${s2.pane!.top} -> ${s3.pane!.top})`);
          await shot(`implants-${w}x${h}-${pos}`);
          states++;
          const line = `${what}${got.w !== w ? ` (view ${got.w}x${got.h})` : ''} float=${fmt(s1.box)} anchor=${fmt(s1.anchor)} status=${fmt(s1.status)} legal=${fmt(s1.legal)} side=${sideBefore}->${sideAfter} room(down/up)=${Math.round(roomDown)}/${Math.round(roomUp)} pane=${s1.pane === null ? 'none' : `${Math.round(s1.pane.max)} scroll`}->${s2.pane?.top ?? '-'}->${s3.pane?.top ?? '-'}`;
          rows.push(line); console.log(`INFO impl ${line}`);
          await closeAll();
        }
      }
      console.log(`INFO impl ${states} states, ${rows.length} measured rows`);
      await js(`document.getElementById('fmr-nopointer')?.remove()`);

      // the default set name: Start from the named clone puts the clone's own name in the Name field (the character name is only in the menu label)
      await fill(1280, 800);
      await openGood();
      const topText = (): Promise<string> => js<string>(`(() => { const d = [...document.querySelectorAll('.fm-dlg')].pop(); return d ? d.innerText.replace(/\\s+/g, ' ') : ''; })()`);
      const topClick = (text: string): Promise<boolean> => js<boolean>(`(() => { const d = [...document.querySelectorAll('.fm-dlg')].pop(); const b = d && [...d.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled); if (!b) return false; b.click(); return true; })()`);
      await closeAll();
      await openMenu();
      await waitFor('the clone entry', 5_000, () => menuClick(`Jump clone of ${FX.gamma.name}`));
      await waitFor('the clone rows', 20_000, async () => (await js<string>(`(document.querySelector(${JSON.stringify(MENU_ANY)}) || { innerText: '' }).innerText`)).includes(`${CLONE} · 10 implants`));
      await key('Escape');
      await waitFor('the New set entry', 5_000, () => menuClick('New set'));
      await waitFor('the builder', 10_000, async () => (await topText()).includes('New set'));
      await waitFor('Start from…', 5_000, () => topClick('Start from…'));
      await waitFor(`the entry of ${CLONE}`, 10_000, () => menuClick(`${CLONE} of ${FX.gamma.name}`));
      await waitFor('the Name field to hold the clone name', 10_000, () => js<boolean>(`document.querySelector('.fm-dlg input[aria-label="Name"]')?.value === ${JSON.stringify(CLONE)}`));
      const named = await js<string>(`document.querySelector('.fm-dlg input[aria-label="Name"]').value`);
      if (named === FX.gamma.name || named.includes(FX.gamma.name)) throw new Error(`the default name holds the character name: "${named}"`);
      await shot('implants-startfrom-name');
      await waitFor('Cancel', 5_000, () => topClick('Cancel'));
      await waitFor('the builder closed', 10_000, async () => !(await has('.fm-dlg')));
      console.log(`INFO impl default set name equals the clone name (${named.length} chars; the name is a privacy needle, so not printed)`);

      // privacy: nothing of the clone or its implants on disk (profile, cynod data dir) or in the page's storage; positive controls first
      const cynodData = cynod.dataDir;
      if (cynodData === undefined || cynodData === '' || !fs.statSync(cynodData, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the cynod data dir is unknown or missing ("${String(cynodData)}")`);
      const roots = [app.getPath('userData'), cynodData];
      const CONTROL = 'fmr-implants-control-5529';
      const cf = path.join(cynodData, 'fmr-implants-control.txt');
      fs.writeFileSync(cf, CONTROL);
      let found: string[];
      try { found = scanForLeaks(roots, [{ label: 'control', value: CONTROL, strong: true }]).hits.map((x) => x.label); } finally { fs.rmSync(cf, { force: true }); }
      if (!found.includes('control')) throw new Error('the profile scan did not find its own control file: an empty result below would prove nothing');
      const needles: LeakNeedle[] = [
        { label: 'clone name', value: CLONE, strong: true }, { label: 'clone id 9100003', value: 9100003, strong: true },
        { label: 'clone implant sequence', value: IDS.join(','), strong: true },
        ...IDS.map((id) => ({ label: `clone implant ${id}`, value: id })),
      ];
      const leaked = scanForLeaks(roots, needles);
      if (leaked.hits.length > 0) throw new Error(`clone data is on disk: ${leaked.hits.slice(0, 6).map((x) => `${x.label} in ${x.file}`).join('; ')}`);
      const store = await js<string>(`(async () => { const o = { local: {}, session: {}, idb: {} }; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o.local[k] = localStorage.getItem(k); } for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); o.session[k] = sessionStorage.getItem(k); } for (const info of await indexedDB.databases()) { const db = await new Promise((res, rej) => { const q = indexedDB.open(info.name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); const st = {}; for (const n of [...db.objectStoreNames]) st[n] = await new Promise((res, rej) => { const r = db.transaction(n).objectStore(n).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); db.close(); o.idb[info.name] = st; } return JSON.stringify(o); })()`);
      const inStore = needles.filter((n) => holdsToken(Buffer.from(store, 'utf8'), n.value));
      if (inStore.length > 0) throw new Error(`the page storage holds: ${inStore.map((n) => n.label).join('; ')}`);
      console.log(`INFO impl privacy: ${leaked.files} files, ${leaked.bytes} bytes scanned (control found), ${needles.length} needles, none on disk or in page storage (${store.length} chars dumped)`);
      if (prompter.unexpected.length > 0) throw new Error(`${prompter.unexpected.length} permission question(s) came up that this walk did not expect`);
    }],
    // ---- FMR-implant-shots: screenshots of three implant states in both colour schemes at 1280x800 and 640x700: (1) the Implant sets dialog with a set row selected (detail pane: slot list
    // and Whole set), (2) a saved custom set expanded in My sets (slot list and Whole set), (3) the rail's Details popover (Whole set, "With this fit", slot list). Asserts: pane text not empty, a Whole set
    // line with a " · " target suffix where the data has one. The light scheme is switched in the page (inLight, as FMR-tank does). Shots tmp/fm-shots/implshots-<state>-<w>x<h>-<scheme>.png. The custom set (a name and two
    // type ids, user data) is made through the real builder and deleted through the real question at the end.
    ['FMR-implant-shots', async () => {
      current = 'FMR-implant-shots';
      const MENU = '.fm-float [role="menu"], .fm-scrim.is-sheet [role="menu"]';
      const CUSTOM = 'FMR shots set';
      const implantsButton = `[...document.querySelectorAll('.fm-ed-pane button')].find(x => /^Implants:/.test(x.textContent.trim()))`;
      const wc = host.viewOf(ID)!.webContents;
      const key = async (k: string): Promise<void> => { wc.sendInputEvent({ type: 'keyDown', keyCode: k }); wc.sendInputEvent({ type: 'keyUp', keyCode: k }); await sleep(150); };
      const fill = async (w: number, h: number): Promise<void> => {
        win.setContentSize(w, h); host.placeView(ID, { win, bounds: { x: 0, y: 0, width: w, height: h } });
        await waitFor(`the page to fill ${w}x${h} (the window is ${JSON.stringify(win.getContentBounds())})`, 8_000, () => js<boolean>(`innerWidth === ${w} && innerHeight === ${h} && Math.abs(document.querySelector('.fm').getBoundingClientRect().height - innerHeight) < 2`));
        await sleep(400);
      };
      const menuClick = (label: string): Promise<boolean> => js<boolean>(`(() => { const i = [...document.querySelectorAll('.fm-float [role^="menuitem"], .fm-scrim [role^="menuitem"]')].find(x => x.textContent.trim().includes(${JSON.stringify(label)})); if (!i) return false; i.click(); return true; })()`);
      const openImplants = async (): Promise<void> => {
        await waitFor('the Implants menu', 10_000, async () => {
          if (await has(MENU)) return true;
          await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true' && !(${implantsButton})) t.click(); const b = ${implantsButton}; if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); })()`);
          await sleep(200);
          return has(MENU);
        });
      };
      const topText = (): Promise<string> => js<string>(`(() => { const d = [...document.querySelectorAll('.fm-dlg')].pop(); return d ? d.innerText.replace(/\\s+/g, ' ') : ''; })()`);
      const topClick = (text: string): Promise<boolean> => js<boolean>(`(() => { const d = [...document.querySelectorAll('.fm-dlg')].pop(); const b = d && [...d.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled); if (!b) return false; b.click(); return true; })()`);
      const noDialog = async (): Promise<boolean> => !(await has('.fm-dlg'));
      const railLine = (): Promise<string> => js<string>(`(document.querySelector('.fm-rail-pane .fm-impline') || { innerText: '' }).innerText.replace(/\\s+/g, ' ').replace(/ Details$/, '').trim()`);
      const closeDialog = async (): Promise<void> => {
        for (let i = 0; i < 4 && !(await noDialog()); i++) { if (!(await topClick('Close'))) await key('Escape'); await sleep(200); }
        await waitFor('no dialog', 5_000, noDialog);
      };
      /** The Whole set lines of a root (selector SEL): the .fm-impsum paragraphs/items without the heading. */
      const wholeOf = (sel: string): Promise<string[]> => js<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)} + ' .fm-impsum')].flatMap(s => { const h = s.querySelector('.fm-impsum-h'); return h && /Whole set/i.test(h.textContent) ? [...s.querySelectorAll('li, p:not(.fm-impsum-h), div')].map(x => x.textContent.trim()).filter(Boolean) : []; })`);
      const textOf = (sel: string): Promise<string> => js<string>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(x => x.innerText + '\\n' + x.textContent).join('\\n')`);
      const expectPane = (what: string, text: string, whole: string[]): void => {
        if (text.trim() === '') throw new Error(`${what}: the pane text is empty`);
        if (!/Whole set/i.test(text)) throw new Error(`${what}: no Whole set in the pane: "${text.slice(0, 300)}"`);
        if (!/Slot \d/i.test(text)) throw new Error(`${what}: no slot list in the pane: "${text.slice(0, 300)}"`);
        if (whole.length === 0) throw new Error(`${what}: no Whole set lines found (text "${text.slice(0, 300)}")`);
        if (!whole.some((l) => l.includes(' · '))) throw new Error(`${what}: no Whole set line has a " · " target suffix: ${JSON.stringify(whole.slice(0, 8))}`);
      };

      prompter.mode = 'other';
      await fx.reload();
      await openGood();
      await pickSkills('All skills V');
      await fill(1280, 800);

      // -- the custom set, through the real builder
      await openImplants();
      await waitFor('the New set entry', 5_000, () => menuClick('New set'));
      await waitFor('the builder', 10_000, async () => (await topText()).includes('New set'));
      await waitFor('the slot lists', 40_000, () => js<boolean>(`[...document.querySelectorAll('.fm-dlg select option')].some(o => o.value === '10228') && [...document.querySelectorAll('.fm-dlg select option')].some(o => o.value === '9941')`));
      await js(`(() => {
        const name = document.querySelector('.fm-dlg input[aria-label="Name"]'); name.value = ${JSON.stringify(CUSTOM)}; name.dispatchEvent(new Event('input', { bubbles: true }));
        for (const id of ['10228', '9941']) { const s = [...document.querySelectorAll('.fm-dlg select')].find(x => [...x.options].some(o => o.value === id)); s.value = id; s.dispatchEvent(new Event('change', { bubbles: true })); }
      })()`);
      await waitFor('Save', 5_000, () => topClick('Save'));
      await waitFor('the builder closed', 10_000, noDialog);
      try {
        for (const scheme of ['dark', 'light'] as const) {
          const under = (fn: () => Promise<void>): Promise<void> => scheme === 'light' ? inLight(fn) : fn();
          await under(async () => {
            for (const [w, h] of [[1280, 800], [640, 700]] as const) {
              await fill(w, h);
              const tag = `${w}x${h}-${scheme}`;
              // (1) the set search: a Nirvana row selected, the detail pane
              await openImplants();
              await waitFor('the Implant sets entry', 5_000, () => menuClick('Implant sets'));
              await waitFor('the Implant sets dialog with its list', 30_000, async () => (await topText()).includes('Implant sets') && await js<boolean>(`document.querySelectorAll('.fm-dlg [role="option"]').length > 5`));
              await js(`(() => { const i = document.querySelector('.fm-dlg input[type="search"]'); i.value = 'Nirvana'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
              await waitFor('the Nirvana rows', 5_000, () => js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-dlg [role="option"]')]; return r.length > 0 && r.every(x => /Nirvana/.test(x.textContent)); })()`));
              try { await waitFor('the detail pane filled', 30_000, async () => /Whole set/i.test(await textOf('.fm-dlg .fm-imppane'))); } catch (e) { throw new Error(`${(e as Error).message}; dialog "${(await topText()).slice(0, 500)}"; pane html ${(await js<string>(`(document.querySelector('.fm-dlg .fm-impwrap') || { outerHTML: 'no wrap' }).outerHTML.slice(0, 1500)`))}`); }
              await sleep(500);
              const p1 = await textOf('.fm-dlg .fm-imppane');
              const w1 = await wholeOf('.fm-dlg .fm-imppane');
              expectPane(`set search ${tag}`, p1, w1);
              console.log(`INFO implshots set-search ${tag}: whole=${JSON.stringify(w1.slice(0, 6))}`);
              await shot(`implshots-setsearch-${tag}`);
              await closeDialog();
              // (2) My sets: the saved custom set expanded
              await openImplants();
              await waitFor('the My sets entry', 5_000, () => menuClick('My sets'));
              await waitFor('the My sets dialog', 10_000, async () => (await topText()).includes(CUSTOM));
              await waitFor('the Implants disclosure', 5_000, () => js<boolean>(`(() => { const b = document.querySelector('.fm-dlg button[aria-label="Implants of ${CUSTOM}"]'); if (!b) return false; if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`));
              await waitFor('the expanded set filled', 30_000, async () => /Whole set/i.test(await textOf('.fm-dlg [role="listitem"]')));
              await sleep(500);
              const p2 = await textOf('.fm-dlg [role="listitem"]');
              const w2 = await wholeOf('.fm-dlg [role="listitem"]');
              expectPane(`My sets expand ${tag}`, p2, w2);
              console.log(`INFO implshots my-sets ${tag}: whole=${JSON.stringify(w2.slice(0, 6))}`);
              await shot(`implshots-mysets-${tag}`);
              await closeDialog();
              // (3) the rail Details popover: choose the custom set, press Details
              await openImplants();
              await waitFor('the My sets entry', 5_000, () => menuClick('My sets'));
              await waitFor('the My sets dialog', 10_000, async () => (await topText()).includes(CUSTOM));
              await waitFor('Use', 5_000, () => topClick('Use'));
              await waitFor('the rail line names the set', 10_000, async () => (await railLine()) === `Implants: ${CUSTOM}`);
              await closeDialog();
              await waitFor('the Details button', 10_000, () => js<boolean>(`(() => { const b = [...document.querySelectorAll('.fm-rail-pane .fm-impline button')].find(x => x.textContent.trim() === 'Details'); if (!b) return false; if (b.getAttribute('aria-expanded') !== 'true') { b.scrollIntoView({ block: 'center' }); b.click(); } return true; })()`));
              await waitFor('the popover with With this fit settled', 40_000, async () => { const t = await textOf('.fm-impop'); return /With this fit/.test(t) && /Whole set/i.test(t) && !/Computing/.test(t); });
              await sleep(500);
              const p3 = await textOf('.fm-impop');
              const w3 = await wholeOf('.fm-impop');
              expectPane(`rail Details ${tag}`, p3, w3);
              console.log(`INFO implshots rail ${tag}: whole=${JSON.stringify(w3.slice(0, 6))} popover=${JSON.stringify(p3.replace(/\s+/g, ' ').slice(0, 400))}`);
              // the popover stays inside the window (above the status line and the legal strip) and its scroll box reaches the last slot row
              const geo = await js<{ top: number; bottom: number; edge: number; h: number; sh: number; ch: number; lastIn: boolean; lastTop: number; lastBottom: number; popTop: number; popBottom: number; anchorTop: number }>(`(() => {
                const pop = document.querySelector('.fm-impop'), outer = pop.parentElement;
                const strips = [...document.querySelectorAll('.fm-status, .fm-legal')].map(n => n.getBoundingClientRect()).filter(r => r.height > 0).map(r => r.top);
                const edge = Math.min(innerHeight, ...strips);
                const o = outer.getBoundingClientRect();
                const box = [pop, outer].find(e => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)) || pop;
                const before = { sh: box.scrollHeight, ch: box.clientHeight };
                box.scrollTop = box.scrollHeight;
                const items = [...pop.querySelectorAll('.fm-implist li')]; const last = items[items.length - 1].getBoundingClientRect(); const pr = pop.getBoundingClientRect();
                const btn = [...document.querySelectorAll('.fm-rail-pane .fm-impline button')].find(x => x.textContent.trim() === 'Details');
                box.scrollTop = 0;
                return { top: o.top, bottom: o.bottom, edge, h: innerHeight, sh: before.sh, ch: before.ch, lastIn: last.top >= pr.top - 1 && last.bottom <= pr.bottom + 1, lastTop: last.top, lastBottom: last.bottom, popTop: pr.top, popBottom: pr.bottom, anchorTop: btn ? btn.getBoundingClientRect().top : -1 };
              })()`);
              console.log(`INFO implshots rail-geo ${tag}: ${JSON.stringify(geo)}`);
              if (geo.bottom > geo.edge + 1 || geo.top < -1) throw new Error(`rail Details ${tag}: the popover [${geo.top}, ${geo.bottom}] leaves the window above the strips (edge ${geo.edge}, window ${geo.h}); anchor top ${geo.anchorTop}`);
              if (!geo.lastIn) throw new Error(`rail Details ${tag}: scrolled to its end the popover does not show the last slot row [${geo.lastTop}, ${geo.lastBottom}] inside [${geo.popTop}, ${geo.popBottom}] (scrollHeight ${geo.sh}, clientHeight ${geo.ch})`);
              await shot(`implshots-rail-${tag}`);
              await key('Escape');
              await waitFor('the popover closed', 5_000, async () => !(await has('.fm-impop')));
              // (4) the clone menu's pane of the jump clone "FMR ten" (it holds DD-1001, a drone implant): its Whole set lines with their target suffixes
              await openImplants();
              await waitFor('the clone entry', 5_000, () => menuClick(`Jump clone of ${FX.gamma.name}`));
              await waitFor('the clone rows', 20_000, async () => (await textOf(MENU)).includes('FMR ten · 10 implants'));
              for (let i = 0; i < 6; i++) { const on = await js<string>(`(document.activeElement || {}).textContent || ''`); if (on.includes('FMR ten')) break; await key('Down'); }
              try { await waitFor('the FMR ten pane filled', 30_000, async () => /Whole set/i.test(await textOf('.fm-imppane'))); } catch (e) { throw new Error(`${(e as Error).message}; menu "${(await textOf(MENU)).slice(0, 400)}"; pane "${(await textOf('.fm-imppane')).slice(0, 400)}"`); }
              await sleep(500);
              const p4 = await textOf('.fm-imppane');
              const w4 = await wholeOf('.fm-imppane');
              if (p4.trim() === '' || w4.length === 0 || !w4.some((l) => l.includes(' · '))) throw new Error(`FMR ten ${tag}: no Whole set line with a target suffix: ${JSON.stringify(w4)}`);
              if (!w4.some((l) => /· .*Drone/.test(l))) throw new Error(`FMR ten ${tag}: no Whole set line names a Drones skill or group as its target: ${JSON.stringify(w4)}`);
              console.log(`INFO implshots fmrten ${tag}: whole=${JSON.stringify(w4)}`);
              await shot(`implshots-fmrten-${tag}`);
              for (let i = 0; i < 4 && await has(MENU); i++) await key('Escape');
              await waitFor('the menu closed', 5_000, async () => !(await has(MENU)));
              // back to no choice for the next round
              await openImplants();
              await waitFor('the active clone entry', 5_000, () => menuClick('Each character'));
              await waitFor('the rail line back to none', 10_000, async () => (await railLine()) === 'Implants: none');
              await closeDialog();
            }
          });
        }
      } finally {
        // the custom set is deleted through the real question, also when a step failed
        try {
          await fill(1280, 800);
          if (await has(MENU)) await key('Escape');
          if (!(await noDialog())) await closeDialog();
          await openImplants();
          await waitFor('the My sets entry', 5_000, () => menuClick('My sets'));
          await waitFor('the My sets dialog', 10_000, async () => (await topText()).includes('My sets'));
          await mySetsListed();
          if ((await topText()).includes(CUSTOM)) {
            await waitFor('Delete', 5_000, () => topClick('Delete'));
            await waitFor('the delete question', 5_000, async () => (await topText()).includes(`Delete ${CUSTOM}?`));
            await waitFor('Delete in the question', 5_000, () => topClick('Delete'));
            await waitFor('the set gone', 10_000, async () => !(await topText()).includes(CUSTOM));
          }
          await closeDialog();
        } catch (e) { console.log(`INFO implshots cleanup: ${String((e as Error).message)}`); }
      }
      if (prompter.unexpected.length > 0) throw new Error(`${prompter.unexpected.length} permission question(s) came up that this walk did not expect`);
    }],
  ];
  // ---- FMR-esi (watcher + check). The watcher runs from plugin start: it expands the character while the engine is held back, records what the row says, then lets the engine go.
  const WAITING = 'Waiting for the fitting engine to start';
  const LISTS = 'Fittings and imports need the fitting engine';
  const rowText = (): Promise<string> => js<string>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => x.textContent.includes(${JSON.stringify(ESI_CHAR_NAME)})); return e ? e.innerText : ''; })()`);
  const esiSeen: { waiting: string; error: string } = { waiting: '', error: '' };
  let esiPhase: Promise<void> = Promise.resolve();
  /** A PNG of the plugin view into tmp/ (capturePage can fail while a surface is re-created: a few tries). */
  async function esiShot(name: string): Promise<string> {
    const png = path.resolve(__dirname, '..', '..', 'tmp', name);
    fs.mkdirSync(path.dirname(png), { recursive: true });
    let last: unknown = new Error('no capture');
    for (let i = 0; i < 20; i++) {
      try { const img = await host.viewOf(ID)!.webContents.capturePage(); if (!img.isEmpty()) { fs.writeFileSync(png, img.toPNG()); return png; } last = new Error('empty capture'); } catch (e) { last = e; }
      await sleep(100);
    }
    throw last;
  }
  async function esiWatcher(): Promise<void> {
    try {
      await waitFor('the page ready', 20_000, () => host.isReady(ID));
      // The tree is a placeholder until the app has started: a click on the root is retried until the character row is there.
      await waitFor('the character row', 30_000, async () => {
        if ((await rowText()) !== '') return true;
        await js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => x.textContent.includes('My characters')); if (e && e.getAttribute('aria-expanded') === 'false') e.click(); })()`);
        return false;
      });
      await waitFor('the character row clicked', 10_000, () => clickRow(ESI_CHAR_NAME));
      await waitFor('the waiting text on the character', 10_000, async () => (await page()).includes(WAITING));
      esiSeen.waiting = await rowText() + '\n' + (await page());
      console.log(`INFO esi-waiting-png=${await esiShot('fitmanager-esi-waiting.png')}`);
    } catch (e) {
      let more = '';
      try { more = await js<string>(`(async () => JSON.stringify({ chars: await eveCyno.characters.list(), items: [...document.querySelectorAll('[role="treeitem"]')].map(x => x.innerText.slice(0, 20) + '|' + x.getAttribute('aria-expanded') + '|' + x.className) }))()`); } catch (e2) { more = String(e2); }
      esiSeen.error = `${String((e as Error)?.message ?? e)} ${more}`;
    }
    esiFake.release();
  }
  async function esiCheck(): Promise<void> {
    if (esiSeen.error !== '') throw new Error(`while the engine started: ${esiSeen.error}`);
    if (/Not read/.test(esiSeen.waiting)) throw new Error('the character said "Not read" while the engine was starting');
    if (esiSeen.waiting.includes(LISTS)) throw new Error('the character said the engine is not available while it was starting');
    try { await waitFor('the ESI fittings in the library', 60_000, async () => {
      const t = await page();
      if (t.includes(ESI_FIT_NAMES[0]) && t.includes(ESI_FIT_NAMES[1])) return true;
      // the fits sit in a collapsed hull-class group under the character (as a user sees them): open it
      await js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => x.textContent.includes('Frigate') && x.getAttribute('aria-expanded') === 'false'); if (e) e.click(); })()`);
      return false;
    }); }
    catch (e) { throw new Error(`${String((e as Error).message)}; esi.get answered ${esiFake.gets()} time(s); character row: ${JSON.stringify(await rowText())}`); }
    if (esiFake.gets() < 1) throw new Error('esi.get was never asked: the fittings on the page did not come from the fake ESI');
    const whole = await page();
    if (/Not read/.test(whole)) throw new Error('"Not read" is on the page after the engine was ready');
    if (whole.includes(LISTS) || whole.includes(WAITING)) throw new Error('an engine text is still on the page after the fittings were read');
    if (/unknown item/i.test(whole)) throw new Error('the page says "Unknown item"');
    await waitFor('the character row shows the count', 10_000, async () => !/Not read|engine/i.test(await rowText()));
    console.log(`INFO esi-png=${await esiShot('fitmanager-esi.png')}`);
  }

  // ---- The fixture characters: sign-in through the fake SSO, the Skills picker and the numbers of the rail.
  const fx = {
    control: async (body: object): Promise<void> => {
      const r = await fetch(`${fakeOrigin()}/__control`, { method: 'POST', body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`the fake refused a control (${r.status})`);
    },
    /** One sign-in round driven the way testmode-e2e.ts drives it: the fake names the pilot, cynod's vault.beginAdd gives the authorize URL, the stub browser follows the fake's redirect to cynod's loopback callback. */
    async signIn(id: number): Promise<void> {
      await fx.control({ next: id });
      const begun = await cynod.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: FIXTURE_SCOPES });
      const u = new URL(begun.authorizeUrl);
      if (u.origin !== 'https://login.eveonline.com') throw new Error('the authorize URL is not the production issuer');
      const waiting = cynod.call<{ code?: string; duplicate?: boolean; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
      const a = await fetch(new URL(u.pathname + u.search, fakeOrigin()), { redirect: 'manual' });
      const loc = a.headers.get('location');
      if (a.status !== 302 || loc === null) throw new Error(`the fake authorize answered ${a.status}`);
      const cb = new URL(loc);
      if (cb.hostname !== 'localhost' || cb.pathname !== '/callback') throw new Error('the fake redirect is not the loopback callback');
      await (await fetch(cb)).text();
      const res = await waiting;
      if (res.code || res.character?.id !== id) throw new Error(`the sign-in of fixture ${id} ended with ${res.code ?? 'another character'}`);
    },
    async signInAll(): Promise<void> {
      fakeOrigin();                                                                   // the e2e environment must be there
      const usable = await waitVaultUsable(m => cynod.call(m), Date.now, ms => sleep(ms), 20_000);
      if (!usable.ok) throw new Error(`the vault is not usable: ${usable.reason}`);
      for (const c of [FX.alpha, FX.beta, FX.gamma]) await fx.signIn(c.id);
      const list = await cynod.call<Array<{ id: number; scopes: string[] }>>('vault.list');
      for (const c of [FX.alpha, FX.beta, FX.gamma]) {
        const row = list.find(x => x.id === c.id);
        if (!row || !FIXTURE_SCOPES.every(sc => row.scopes.includes(sc))) throw new Error(`fixture ${c.id} is not in the vault with the fixture scopes`);
      }
    },
    /** A page load with the real vault behind it: the plugin reads the three fixture characters. */
    async reload(): Promise<void> {
      await js(`location.reload()`);
      await sleep(500);
      await waitFor('the page ready', 30_000, () => host.isReady(ID));
      await waitFor('the three fixture characters granted', 30_000, async () => (await js<number[]>(`eveCyno.characters.list().then(l => l.map(c => c.id))`)).filter(id => [FX.alpha.id, FX.beta.id, FX.gamma.id].includes(id)).length === 3);
      await waitFor('Engine: ready', 40_000, async () => (await js<string>(`([...document.querySelectorAll('.fm-status')].map((e) => e.innerText).join(' ') || document.body.innerText)`)).includes('Engine: ready'));
    },
  };
  // ---- FM-solver and FM-batch helpers
  const dlgText = (): Promise<string> => js<string>(`(document.querySelector('.fm-dlg') || { innerText: '' }).innerText.replace(/\\s+/g, ' ')`);
  /** waitFor on the dialog's text; a timeout names what the dialog said then. */
  const waitDlg = async (what: string, ms: number, ok: (text: string) => boolean): Promise<void> => {
    try { await waitFor(what, ms, async () => ok(await dlgText())); } catch (e) { throw new Error(`${(e as Error).message}; the dialog says "${(await dlgText()).slice(0, 400)}"`); }
  };
  const dlgClick = (text: string): Promise<boolean> => js<boolean>(`(() => { const b = [...document.querySelectorAll('.fm-dlg button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled); if (!b) return false; b.click(); return true; })()`);
  /** Right-click on the tree row whose name holds NAME (the same contextmenu event a mouse sends), then the menu item that starts with ITEM. */
  async function openMenuOn(name: string, item: string): Promise<void> {
    await waitFor(`the row ${name}`, 10_000, async () => {
      if (await has(`[role="treeitem"]`) && await js<boolean>(`[...document.querySelectorAll('[role="treeitem"]')].some(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${JSON.stringify(name)}))`)) return true;
      await js(`(() => { for (const e of document.querySelectorAll('[role="treeitem"][aria-expanded="false"]')) if (/^\\s*(LOCAL|Corporation|Unfiled)/i.test(e.textContent)) e.click(); })()`);   // a collapsed root or the Unfiled folder
      return false;
    });
    await waitFor(`the menu of ${name}`, 5_000, async () => {
      await js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${JSON.stringify(name)})); const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 5 })); })()`);
      await sleep(150);
      return has('[role="menu"]');
    });
    await waitFor(`the menu item ${item}`, 5_000, () => js<boolean>(`(() => { const i = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(x => x.textContent.trim().startsWith(${JSON.stringify(item)}) && x.getAttribute('aria-disabled') !== 'true'); if (!i) return false; i.click(); return true; })()`));
  }
  const openRowMenu = openMenuOn, openNodeMenu = openMenuOn;
  /** The number on the Drafts folder row (the tree shows a count next to a folder's name). */
  const draftCount = (): Promise<number> => js<number>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.trim().startsWith('Drafts')); if (!e) return 0; const m = /(\\d+)\\s*$/.exec(e.innerText.trim()); return m ? Number(m[1]) : 0; })()`);
  /** Console errors of the plugin page, the host methods the page called through cynod, and the https requests of the plugin session, from now until stop(). check() fails on an error, an AI or Data API call, or a request. */
  function watchPage(): { stop(): void; check(what: string): void; errors: string[]; methods: string[] } {
    const errors: string[] = [], methods: string[] = [], hosts = new Set<string>();
    const wc = host.viewOf(ID)!.webContents;
    const ses = wc.session;
    ses.protocol.unhandle('https');                       // offline as everywhere, and the hosts the page asked for are kept
    ses.protocol.handle('https', (req) => { hosts.add(new URL(req.url).host); return Response.error(); });
    const onMsg = (...a: unknown[]): void => {
      const d = a[0] as { level?: unknown; message?: unknown } | undefined;
      const level = d !== undefined && typeof d === 'object' && 'level' in d ? d.level : a[1];
      const message = d !== undefined && typeof d === 'object' && 'message' in d ? String(d.message) : String(a[2]);
      if (level === 'error' || level === 3) errors.push(message);
    };
    wc.on('console-message', onMsg as never);
    const realCall = cynod.call.bind(cynod);
    (cynod as { call: unknown }).call = (method: string, params?: unknown): Promise<unknown> => { methods.push(method); return realCall(method, params); };
    return {
      errors, methods,
      stop: () => { wc.off('console-message', onMsg as never); (cynod as { call: unknown }).call = realCall; ses.protocol.unhandle('https'); ses.protocol.handle('https', () => Response.error()); },
      check: (what) => {
        const offending = methods.filter(m => !/^(vault|esi)\./.test(m));
        if (offending.length > 0) throw new Error(`${what}: the plugin reached host methods beyond the vault and the ESI broker: ${[...new Set(offending)].join(', ')}`);
        const outside = [...hosts].filter(h => h !== 'images.evetech.net' && h !== 'data.eve-cyno.dev');
        if (outside.length > 0) throw new Error(`${what}: the plugin asked for hosts beyond the image server and the Data API: ${outside.join(', ')}`);
        if (errors.length > 0) throw new Error(`${what}: ${errors.length} console error(s): ${errors.slice(0, 3).join(' | ')}`);
      },
    };
  }

  /** Opens the Hawk and waits for its numbers (a reloaded page first restores the last open fit, the Megathron of FMR-hull). */
  async function openGood(): Promise<void> {
    await openFit('FMR good');
    await waitFor('the Hawk with its numbers', 30_000, async () => { const e = await editor(); return e.includes('FMR good') && !e.includes('Megathron') && railNumbers(e) !== null; });
  }
  const skillsButton = (): Promise<string> => js<string>(`([...document.querySelectorAll('button')].find(b => /^Skills:/.test(b.textContent.trim())) || {textContent: ''}).textContent.trim()`);
  /** Opens the top-bar Skills menu and picks the item whose text holds LABEL; with WAIT the pick has taken effect when the button names it. */
  async function pickSkills(label: string, wait = true): Promise<void> {
    await waitFor('the Skills menu', 5_000, async () => {
      if (await has('[role="menu"][aria-label="Skills"]')) return true;
      await js(`(() => { const b = [...document.querySelectorAll('button')].find(x => /^Skills:/.test(x.textContent.trim())); if (b) b.click(); })()`);
      return false;
    });
    await waitFor(`the item ${label}`, 5_000, () => js<boolean>(`(() => { const i = [...document.querySelectorAll('[role="menuitemradio"]')].find(x => x.textContent.includes(${JSON.stringify(label)})); if (!i) return false; i.click(); return true; })()`));
    if (wait) await waitFor(`the Skills button names ${label}`, 20_000, async () => (await skillsButton()).startsWith(`Skills: ${label}`));
  }
  /** DPS and EHP of the rail; null while one of them is missing. */
  function railNumbers(text: string): { dps: number; ehp: number } | null {
    const d = /DAMAGE\n(?:Estimated\n)?([\d,.]+) DPS/.exec(text), e = /TANK\n(?:Estimated\n)?([\d,.]+) EHP/.exec(text);
    return d === null || e === null ? null : { dps: Number(d[1].replace(/,/g, '')), ehp: Number(e[1].replace(/,/g, '')) };
  }
  /** The numbers once they differ from BASE for two reads 300 ms apart (a pick recomputes in the engine; the old numbers stay until the new ones arrive). */
  async function settledNumbers(base: { dps: number; ehp: number }): Promise<{ dps: number; ehp: number }> {
    let last = '';
    let n: { dps: number; ehp: number } | null = null;
    await waitFor('real-skill numbers that differ from All skills V', 30_000, async () => {
      n = railNumbers(await editor());
      const key = JSON.stringify(n);
      const same = n !== null && key === last;
      last = key;
      if (n === null || (n.dps === base.dps && n.ehp === base.ehp)) return false;
      if (!same) await sleep(300);
      return same;
    });
    return n!;
  }

  // The host logs every refused plugin call once per window ('host method refused: <method> plugin=<id> code=<code>'); a first refusal always gets its line. Count the rate_limited ones
  // of this plugin over the whole run: the page's startup and bulk work must stay inside the host's bucket (plugins/fitmanager/src/logic/budget.ts).
  const rateLimited: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]): void => {
    const line = a.map(String).join(' ');
    if (line.startsWith('host method refused:') && line.includes(` plugin=${ID} `) && /\bcode=rate_limited\b/.test(line)) rateLimited.push(line);
    realWarn.apply(console, a as []);
  };
  const aichatSrc = path.resolve(__dirname, '..', '..', 'plugins', 'aichat', 'dist', AIC_ID);
  if (!fs.existsSync(path.join(aichatSrc, 'plugin.json'))) return done(false, 'AI Chat is not built (node plugins/aichat/scripts/build.mjs)');
  checks.push(...aiChecks({ host, win, prompter, rig: aiRig, aichatSrc, js, waitFor, has, page, shot, openGood, pickSkills, draftCount, fx: FX, profileRoots: [app.getPath('userData'), ...(cynod.dataDir === undefined ? [] : [cynod.dataDir])] }, tally, name => { current = name; }));
  try {
    if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: 1280, height: 800 })) === null) return done(false, 'the Fit manager did not load');
    host.viewOf(ID)!.webContents.session.protocol.handle('https', () => Response.error());     // offline for every check; FMR-hull swaps in the fake image server
    esiPhase = esiWatcher();
    for (const [name, run] of checks) {
      try { await run(); console.log(`PASS ${name}`); } catch (e) { return await fail(name, e); }
    }
    console.warn = realWarn;
    if (rateLimited.length > 0) return await fail('no-rate-limited', new Error(`the host refused ${rateLimited.length} call(s) of the plugin with rate_limited: ${rateLimited.slice(0, 3).join(' | ')}`));
    console.log('PASS no-rate-limited');
  } catch (e) { return await fail('setup', e); } finally { console.warn = realWarn; }
  await hidePage();
  await engine.stopAll();
  tally.stop(); await aiRig.close();
  done(true);
}

// ---- The fixture characters (tools/fake-sso/server.mjs serves their skills and implants)
export const FX = { alpha: { id: 90000201, name: 'Alpha Fixture' }, beta: { id: 90000202, name: 'Beta Fixture' }, gamma: { id: 90000203, name: 'Gamma Fixture' } };
export const FIXTURE_SCOPES = ['esi-fittings.read_fittings.v1', 'esi-skills.read_skills.v1', 'esi-clones.read_implants.v1', CLONES_SCOPE];
/** The fake SSO's origin from the e2e environment test.sh sets (the testhooks overrides reach cynod at spawn, host/src/sidecarenv.ts, so this mode cannot set them itself). */
export function fakeOrigin(): string {
  const meta = process.env.EVECYNO_TEST_SSO_METADATA_URL ?? '';
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(meta) || !process.env.EVECYNO_TEST_ESI_BASE_URL || !process.env.EVECYNO_TEST_SECRETS_FILE || !process.env.EVECYNO_CALLBACK_PORT) {
    throw new Error('the fake SSO and ESI environment is not set (EVECYNO_TEST_SSO_METADATA_URL, EVECYNO_TEST_ESI_BASE_URL, EVECYNO_TEST_SECRETS_FILE, EVECYNO_CALLBACK_PORT: test.sh sets them for this step)');
  }
  return new URL(meta).origin;
}

// ---- FMR-esi fakes ---------------------------------------------------------------------------------------------------------------------------------------
const ESI_CHAR_ID = 90000042;
const ESI_CHAR_NAME = 'Fit Tester';
const ESI_FIT_NAMES = ['FMR esi Rifter A', 'FMR esi Rifter B'];
// Rifters, not the Hawk of the Local fits, so the library shows no 'Also in 1' (same design) between a character's fit and a Local one.
const ESI_EFT = (name: string, i: number): string => ['[Rifter, ' + name + ']', i === 0 ? 'Gyrostabilizer II' : 'Damage Control II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '200mm AutoCannon II, Barrage S', '', ''].join('\n');

/**
 * A fake vault character and a fake `esi.get` over the real cynod (every other method goes through), and the engine held back (`gated`) until `release()`: the
 * plugin's engine client stays `starting` while the character is expanded, as it is for the first seconds of a real start. The two ESI fittings are made by the real
 * engine from EFT (parse, then toEsi), on the first esi.get.
 */
function fakeEsiSetup(real: Cynod, inner: FitEngine): { cynod: Cynod; gated: FitEngineLike; release: () => void; gets: () => number; setLive: (on: boolean) => void } {
  let open!: () => void;
  const gate = new Promise<void>(r => { open = r; });
  let released = false;
  let gets = 0;
  let live = false;                                // FM-esi-skills on: vault.list and esi.get go through to the real cynod (the fixture characters of the fake SSO)
  const gated: FitEngineLike = {
    async call(method, params, opts) { await gate; return inner.call(method, params, opts); },
    async info(pluginId) { await gate; return inner.info(pluginId); },
    // The job records need these (lost jobs, purge drops, the idle hold's answers); the host's own calls never start the engine, so they pass the gate.
    generation: () => inner.generation(),
    internal: (method, params, opts) => inner.internal(method, params, opts),
    onJobsHeld: fn => inner.onJobsHeld(fn),
    forget: id => inner.forget(id),
    stopAll: () => inner.stopAll(),
  };
  let fittings: Promise<unknown[]> | null = null;
  const make = async (): Promise<unknown[]> => {
    const out: unknown[] = [];
    for (const [i, name] of ESI_FIT_NAMES.entries()) {
      const eft = ESI_EFT(name, i);
      const opts = { pluginId: ID, timeoutMs: 60_000 };
      const parsed = await inner.call('parse', { text: eft }, opts) as { fits: { fit: unknown }[] };
      const esi = await inner.call('toEsi', { fit: parsed.fits[0].fit, name, description: 'ESI test fit' }, opts) as { body: Record<string, unknown> };
      out.push({ ...esi.body, fitting_id: 880001 + i });
    }
    return out;
  };
  const call = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === 'vault.list' && !live) return [{ id: ESI_CHAR_ID, name: ESI_CHAR_NAME, scopes: ['esi-fittings.read_fittings.v1'], addedAt: '2026-11-01T00:00:00Z', refreshedAt: '2026-11-01T00:00:00Z' }];
    if (method === 'esi.get' && !live) {
      gets++;
      const p = params as { characterId: number; path: string };
      if (p.characterId !== ESI_CHAR_ID || p.path !== `/characters/${ESI_CHAR_ID}/fittings`) return { status: 404, body: { error: 'not found' }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
      fittings ??= make();
      return { status: 200, body: await fittings, pages: null, lastModified: Date.now(), etag: null, expiresAt: null, fromCache: false };
    }
    return real.call(method, params);
  };
  const proxy = new Proxy(real, {
    get(t, k) {
      if (k === 'call') return call;
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  return { cynod: proxy, gated, release: () => { if (!released) { released = true; open(); } }, gets: () => gets, setLive: on => { live = on; } };
}
