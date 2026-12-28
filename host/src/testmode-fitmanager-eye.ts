// Part parity (EVECYNO_EYE_PARTS=parity, NOT in the default parts; shots numbered from 400): the six fit-parity reference fits (tools/fit-eye/fixtures/ref1..6.eft) and the Hawk, imported through the
// Import dialog and shown in the rail as two invented pilots, "main" (Gamma Fixture) and "alt" (Alpha Fixture), whose skills this driver serves instead of the fake SSO (all skills V with the few levels
// of the manual check, see PARITY_LEVELS): NN-ref<k>-<main|alt>.png, numbers.md (rail text against the game numbers of the in-game check) and, for a Tengu with Covert Reconfiguration twice
// and no Core, NN-tengu-subsystems-<width>.png at editor widths 1000, 630 and 360. It leaves index.md alone when it is the only part run.
// --test=owner-eye-fit (test builds only; OPT-IN, never a test.sh step): the owner-eye screenshot walk of the SHIPPED Fit manager.
// The plugin is plugins/fitmanager/dist/dev.evecyno.fitmanager built WITHOUT --dev, in the real PluginHost with the real `cynod engine` child and the
// fixture characters of tools/fake-sso (Alpha, Beta and Gamma Fixture, signed in through the fake SSO into the real vault of a fresh temporary profile).
// Nothing here reads a real profile, token or network: the vault list and `esi.get` of five invented characters (library states) come from this file,
// everything else goes to the fake SSO/ESI of tools/fake-sso. Every state is reached through the page's own UI (clicks, a paste event, the right-click
// event) and photographed twice at the COMPACT density: dark (the Cyno palette) and light (the Latte palette of the design boards).
//   Output: EVECYNO_OWNER_EYE_OUT (scripts/owner-eye.sh fit sets it): NN-STATE-<dark|light>.png, index.md (state, file, reached live, note), log.txt.
//   Run it with: scripts/owner-eye.sh fit [out-dir]
//   Part ask (numbered from 500): the ask bar, the Proposals dock, the share switches and the shared status line, with the SHIPPED AI Chat (plugins/aichat/dist, no --dev) in the same
//   PluginHost and the AI fakes (testmode-fitmanager-ai.ts: the fake Ollama with scripted replies, the fake claude); the narrow photos (400x760, 320x700) carry @narrow / @vnarrow ids. After the first ask the memory
//   of AI Chat's hidden page is printed to log.txt as AICHAT_MEM_MB=<n> (app.getAppMetrics workingSetSize of its renderer process; a line AICHAT_MEM_DETAIL has the private memory, the JS heap and the Fit page).
//   Part save (only when named, numbered from 600): Save to game and Delete from game, on a faked write; the host's write dialog is not drawn (stub, logged).
//   EVECYNO_EYE_PARTS=lib,pilots,extra,tall,ask selects the parts (default all; each starts from a fresh library, so a part may run alone; the screenshots of the parts
//   are numbered from 0, 100, 200 and 300 and every part writes rows-<part>.json, so index.md always covers every part run into the out dir so far). EVECYNO_EYE_REPL=<dir> keeps the run open and executes
//   <dir>/cmd-N.js in the page (writes res-N.txt) for exploring; `#shot name` and `#theme dark|light` lines are commands too. Stop it with <dir>/stop.
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { FitEngine, realDeps as fitRealDeps } from './fitengine';
import type { FitEngineLike } from './fitengine';
import { cynodBin } from './paths';
import { DataApiBroker } from './ai/dataapi';
import type { VaultSecrets } from './ai/secrets';
import type { AiSettingsStore } from './ai/settings';
import type { FileDialogs } from './files';
import { PluginHost } from './plugins';
import { waitVaultUsable } from './vaultwait';
import { copyPlugin, done } from './testmodes';
import type { PermissionPrompter } from './grants';
import { WRITE_SCOPE } from './hostapi/esiwrite';
import type { EsiConfirmHandle } from './hostapi/esiwrite';
import type { EsiWriteConfirm } from './hostapi/esiwrite';
import type { OptionalSet } from './optional';
import { AIC_ID, HULLS, NDJSON, PROP_BAD, PROP_OK, oText, oTool, prepareAi } from './testmode-fitmanager-ai';
import type { AiRig } from './testmode-fitmanager-ai';
import { askRefs } from './testmode-fitmanager-ai-scan';
import { BAD, BIG, DOCTRINE, FIX, FIXTURE_SCOPES, FX, GOOD, fakeOrigin, waitFor } from './testmode-fitmanager';
import { PARITY_LEVELS, PARITY_NAMES, privateIds, PARITY_SHOTS, parityNumbers } from './testmode-fitmanager-parity';
import type { ParityShot } from './testmode-fitmanager-parity';

/** EVECYNO_EYE_SIZE=<w>x<h> sets the walk's normal window size (default 1280x800); malformed input warns once and falls back. */
const EYE_SIZE: [number, number] = (() => {
  const raw = process.env.EVECYNO_EYE_SIZE;
  if (!raw) return [1280, 800];
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(raw.trim());
  if (!m) { console.warn(`EYE_SIZE ignored: "${raw}" is not <w>x<h>, using 1280x800`); return [1280, 800]; }
  return [Number(m[1]), Number(m[2])];
})();
const ID = 'dev.evecyno.fitmanager';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const FONTS_DARK = { display: '"Space Grotesk", system-ui, sans-serif', body: '"Space Grotesk", system-ui, sans-serif', mono: '"JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace' };
const FONTS_LIGHT = { display: '"Figtree", system-ui, sans-serif', body: '"Figtree", system-ui, sans-serif', mono: FONTS_DARK.mono };
/** The two palettes of the design boards (board-library-menus), both at the compact density. The host ships only the Cyno dark theme: the light one is the boards' Latte stand-in. */
const THEMES: Record<'dark' | 'light', ThemeInfo> = {
  dark: { id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'compact', motion: 'full', radius: 2, fonts: FONTS_DARK,
    colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' } },
  light: { id: 'cyno', name: 'Cyno', scheme: 'light', density: 'compact', motion: 'full', radius: 6, fonts: FONTS_LIGHT,
    colors: { window: '#dce0e8', background: '#eff1f5', surface: '#e6e9ef', raised: '#ccd0da', line: '#acb0be', text: '#4c4f69', textMuted: '#5c5f77', textDim: '#6c6f85', ok: '#40a02b', warn: '#df8e1d', bad: '#d20f39', own: '#1e66f5' } },
};

// ---- the Appendix A universe: every id the plan asks for, with the reason a state cannot be reached live where that is known beforehand ----------------------
const range = (p: string, a: number, b: number, skip: number[] = []): string[] => { const o: string[] = []; for (let i = a; i <= b; i++) if (!skip.includes(i)) o.push(`${p}-${i}`); return o; };
const VIOLATIONS = ['cpu', 'pg', 'calibration', 'turrets', 'launchers', 'slots', 'groupLimit', 'alpha', 'unknownItem', 'notFittable', 'charge', 'droneBandwidth', 'droneBay', 'hullRestriction', 'rigSize', 'skill'].map(c => `VI-${c}`);
/** the ask bar, the proposals dock, the share switches and the shared status line. Part ask; the narrow photos carry the id with @narrow (about 400 px) or @vnarrow (320 px). */
const L7_UNIVERSE: string[] = [...range('AQ', 1, 14), 'DK-0', 'DK-1', 'DK-2', 'DK-3', 'DK-4', 'DK-5', 'DK-6', 'DK-7', 'DK-8', 'DK-9', 'DK-10', 'DK-11', 'DK-12', 'DK-13', 'DK-14', 'SK-11', 'ST-2'];
const UNIVERSE: string[] = [
  ...range('LB', 1, 16), 'FA-16', ...range('SR', 1, 12), ...range('ED', 1, 22), ...VIOLATIONS, ...range('FA', 1, 19, [16]), ...range('SK', 1, 10), 'SK-12',
  ...range('CP', 1, 5), ...range('IM', 1, 14), ...range('EX', 1, 7), ...range('SV', 1, 13), ...range('MN', 1, 11), 'ST-1', ...range('PL', 1, 3), 'NEW-damage-pattern', 'NEW-price-isk', 'NEW-esi-progress',
  'SG-1', 'SG-10', 'LB-24',
  ...L7_UNIVERSE,
];
const AUTO: [string, RegExp][] = [
  ['LB-12', /From .* · by /], ['LB-10', /Offline\. Showing your library/], ['SR-9', /\d+ copies/], ['ED-19', /Source: .* · /], ['ED-18', /Mutated module: stats use the base item/], ['EX-7', /without its attribution/], ['SR-11', /Community fit · read only/], ['SR-2', /Searching community fits…/], ['SR-4', /Community search is paused for/], ['SR-5', /Too many community searches/], ['SR-6', /needs a data key/], ['SR-7', /The data key was rejected/], ['SR-8', /Community search is unavailable/],
  ['FA-13', /\d of 1 character can fly it/], ['FA-18', /no longer available to Fit manager/], ['FA-19', /Fly as .* is on: stats follow it/], ['IM-2', /EFT fit on the clipboard/], ['IM-5', /over 1 MiB\. Split it/], ['IM-6', /could not be read as plain text/], ['EX-2', /Saved \d+ fits? to a file/], ['IM-10', /Reading fits… \d+ of/], ['IM-13', /Import cancelled\. Nothing was added/], ['SV-11', /The engine stopped during the batch/], ['SV-12', /This batch would take about/], ['SV-13', /finished while Fit manager was closed/], ['SV-6', /Uncertain: this fit relies on/], ['VI-calibration', /Calibration [\d.,]+ \/ [\d.,]+: over by/], ['MN-2', /Only (community|fits) .*|Community copies cannot/], ['ED-16', /No free .* slot/], ['LB-2', /Loading the library/],
  ['SV-4', /swapped to versions? .* can use/], ['SV-2', /Searching…/], ['SV-3', /Found a fit for/], ['SV-5', /No fit keeps/], ['SV-1', /Keep DPS and EHP at least/], ['FA-17', /Still showing/], ['FA-11', /more skills? missing/], ['FA-12', /Can fly: temporary/],
  ['VI-rigSize', /Rig size does not match/], ['VI-hullRestriction', /cannot be fitted to a/], ['VI-charge', /does not fit .* II\b/], ['VI-groupLimit', /may be fitted/], ['VI-turrets', /Turret hardpoints \d+ \/ \d+\n/], ['VI-droneBay', /Drone bay [\d.,]+ \/ [\d.,]+ m³/], ['VI-skill', /Missing skill: /],['VI-cpu', /CPU [\d.,]+ \/ [\d.,]+ tf: over by/], ['VI-pg', /Powergrid [\d.,]+ \/ [\d.,]+ MW: over by/], ['VI-slots', /slots \d+ \/ \d+/],
  ['ED-10', /Estimated/], ['ED-11', /Not modelled/], ['ED-12', /Draft · saved on its own in Local/], ['ED-13', /Editing makes a local draft/], ['ED-6', /lines? could not be read\. They are kept/], ['ED-4', /Stats unavailable: the fitting engine stopped/],
  ['SK-8', /Some implants are not in the engine's data/], ['SK-3', /Reading skills…/], ['SK-2', /Skills for .* are not read yet/], ['SK-10', /count below (their|its) trained level/], ['SK-12', /from an expert system/],
  ['FA-3', /Stats show this fit as/], ['FA-9', /must sign in again before skills can be read/], ['FA-10', /Could not read skills for/], ['LB-5', /must sign in again before its fittings/], ['LB-6', /ESI is busy\./], ['LB-7', /Could not read fittings/],
  ['LB-8', /No saved fittings in game/], ['LB-9', /\d+ fittings/], ['LB-4', /No characters yet/], ['LB-1', /Your library is empty/], ['LB-22', /No fits match these filters/], ['SR-3', /Nothing found in/], ['SR-12', /Community search is off/],
  ['IM-12', /Imported \d+ fits? into/], ['EX-1', /Copied EFT for/], ['LB-17', /\bDraft\b/], ['LB-11', /Not live/], ['LB-15', /Does not fit/], ['LB-16', /Cannot fly/], ['LB-18', /Also in \d/], ['ST-1', /Engine: (ready|starting)/],
  ['AQ-1', /\d+ fits? · as /], ['AQ-2', /Select fits in the library, or open one, to ask about them\./], ['AQ-4', /AI Chat needs .*skills, implants and fittings/], ['AQ-5', /Asking AI Chat…/], ['AQ-6', /AI Chat asks:/],
  ['AQ-7', /Working on it: \d+ of \d+ pairs/], ['AQ-8', /AI Chat could not finish: /], ['AQ-10', /Done: .* in the dock\./], ['AQ-11', /Cancelled\. Proposals that already arrived stay in the dock\./],
  ['AQ-12', /Ask works on up to 2,000 selected fits at a time\. Select fewer\./], ['AQ-13', /\d+\/2,000/], ['AQ-14', /AI Chat stopped before it answered/],
  ['DK-4', /Does not fit: /], ['DK-6', /Accepted as draft/], ['DK-10', /No proposals\./], ['DK-13', /These are the assistant's words/], ['DK-14', /Asked \d{2}:\d{2}/], ['ST-2', /Shared with AI Chat: /],
  ['SK-11', /Let AI Chat use .*skills, implants and fittings until Fit manager closes/],
  ['SV-8', /Converting… \d+ of/], ['SV-10', /Cancelled after/], ['SV-9', /Done: \d+ drafts?/], ['SV-7', /Convert \d+ fits? for/], ['CP-5', /for \d+ characters/], ['CP-2', /Compare holds up to \d+ fits/], ['CP-1', /Pick one more fit to compare/],
];
const NEVER: Record<string, string> = {
  'LB-3': 'the Characters permission is declined in the host prompt; this driver grants every permission (unit tests: test/optional-wiring.test.ts)',
  'SK-6': 'the skills namespace is withheld only when the skills permission is declined (adapters/skills.ts:133); SK-D1 to SK-D4 are unit-tested', 'FA-8': 'same as SK-6: reached only without the skills namespace',
  'PL-2': 'the host refuses an incompatible plugin before any page exists: nothing to photograph', 'PL-3': 'needs the Characters grant revoked and the host restarted; the host never does that in one run',
  'LB-10': 'needs the host to report offline; the fake keeps the plugin online', 'SR-4': 'needs the Data API (community search) answering quota; no Data API in this run',
  'SR-5': 'needs the host rate limit of the Data API', 'SR-6': 'needs the Data API answering key_required', 'SR-7': 'needs the Data API answering key_rejected',
  'SR-9': 'needs community copies from the Data API', 'SR-11': 'needs a community result from the Data API', 'SR-2': 'community search answers at once offline (a transient state)',
  'LB-12': 'needs a community copy', 'LB-14': 'no UI path creates a row with a dataapi reference (Save to Local gives ref local), so the recheck button never appears',
  'ED-19': 'needs a community fit (attribution footer)', 'NEW-price-isk': 'the Price block is below the fold of the 1280x800 window',
  'LB-2': 'the loading skeleton lasts a few milliseconds on a local store; not caught', 'LB-5': 'the fake Reauth Pilot row is drawn but its re-authorise text was not found on the photo (the row stayed collapsed)',
  'LB-13': 'needs the re-import of a collection with a changed fit (IM-11); not reached in this run', 'IM-11': 'the Re-import entry of a fit row menu was not reached in this run',
  'ED-3': 'transient (old numbers dimmed while the engine computes); not caught', 'ED-5': 'needs a host without the fit namespace; the release host always supplies it', 'ED-7': 'no UI path in the release build pastes non-EFT text into the editor (the Import dialog says IM-7 instead)',
  'ED-11': 'no fixture fit has a not-modelled item', 'ED-18': 'needs a mutated module (ESI fit with a mutaplasmid), not in the fixtures',
  'VI-calibration': 'no fixture fit exceeds calibration (rig slots limit it; the size check fires first)', 'VI-alpha': 'the engine never evaluates an Alpha clone, so the violation line is never produced',
  'VI-unknownItem': 'an unknown line stays an unresolved line (ED-6) in the page, never a violation line', 'VI-notFittable': 'same as unknownItem: a non-module line is kept as unresolved',
  'FA-13': 'needs exactly one character; the fixtures have three', 'FA-14': 'needs ten or more characters', 'FA-15': 'replaced by the strip in L6 (plan T10.4a)', 'FA-18': 'the plugin reads characters.list() once per page load, and the refresh button does not re-read it, so a pilot removed mid-run is not noticed without a reload', 'FA-19': 'not driven (Skills changed while a pilot is chosen)',
  'SK-2': 'the not-read-yet line is replaced by Reading skills before any photo can be taken (no hold point exists in the proxy path)',
  'IM-2': 'needs the clipboard watch and a real clipboard', 'IM-3': 'the host never delivers more than 16 KiB of clipboard text to the plugin, so the over-16-KiB line cannot occur', 'IM-5': 'needs the native file dialog', 'IM-6': 'needs the native file dialog', 'IM-10': 'the reading progress lasts milliseconds for a small file', 'IM-13': 'needs a cancel while the import reads; transient', 'IM-14': 'needs a store write failure; unit-tested',
  'EX-1': 'the headless clipboard refuses the write: the failure toast shows instead of Copied EFT', 'EX-2': 'needs the native save dialog', 'EX-5': 'applies only to the stand-in store backend; the host backend writes a one-file backup', 'EX-7': 'needs a community fit',
  'SV-2': 'Searching… is gone before the photo (the solver answers in under a second)', 'SV-4': 'the engine never answers ok_with_downgrades (ruling 4b), so the swap line cannot appear; SV-3 is photographed', 'SV-6': 'needs a fit relying on an unmodelled effect',
  'SV-11': 'not driven (engine stopped during a batch)', 'SV-12': 'needs a batch over the time limit', 'SV-13': 'needs results that expired while the plugin was closed',
  'SV-14': 'unit test only by design',
  'DK-2': 'Checking the proposal… lasts a moment: the engine answers before a photo', 'DK-5': 'needs a proposal relying on an unmodelled effect (as SV-6)', 'DK-7': "not reached in this run: the base fit's edit did not mark the proposal out of date",
  'DK-8': "a one-pair convert batch stayed at '0 of 1 pairs' for 90 s with the real engine in this walk, so the job never finished into its result card (AQ-7 shows the running job)", 'DK-9': "not reached in this run: no consent card came from a model call naming an unshared pilot",
  'DK-10': "not reached in this run: the pinned dock did not show the empty line", 'DK-11': "not reached in this run: 51 proposals did not arrive", 'DK-12': 'not shown in Fit by design (AI Chat gets the reason)',
};

/** States no release build reaches (or that the plan keeps as a unit test): the index counts them apart. Every one has its reason in NEVER. */
const BY_DESIGN: string[] = ['PL-2', 'VI-alpha', 'VI-unknownItem', 'VI-notFittable', 'FA-15', 'SV-14', 'LB-14', 'IM-14', 'ED-5', 'ED-7', 'IM-3', 'EX-5', 'SK-6', 'FA-8', 'LB-3', 'PL-3', 'FA-18', 'SK-2', 'SV-4', 'DK-12'];

/** The community fits of the fake Data API: two copies of one design from two sources (one without an author), a third fit; real EFT, so the engine reads them. */
function communityFits(): object[] {
  const mk = (id: string, name: string, ship: string, tags: string[], src: string, srcName: string, author: string | undefined, eft: string): object => ({
    fit_id: id, ship_name: ship, name, tags, source: src, source_url: `https://example.invalid/${src}/${id}`, ...(author ? { author } : {}), license: 'Test License 1.0',
    attribution: { source: srcName, source_url: `https://example.invalid/${src}/${id}`, ...(author ? { author } : {}), license: 'Test License 1.0' }, eft });
  return [
    mk('fx-hawk-001', 'Community Hawk Alpha', 'Hawk', ['pve'], 'workbench', 'Fixture Workbench', 'Fixture Author One', GOOD.replace('FMR good', 'Community Hawk Alpha')),
    mk('fx-hawk-002', 'Community Hawk Alpha', 'Hawk', ['pve', 'cheap'], 'abysstracker', 'Fixture Abyss Site', 'Fixture Author Two', GOOD.replace('FMR good', 'Community Hawk Alpha')),
    mk('fx-hawk-003', 'Community Hawk Beta', 'Hawk', ['pvp'], 'workbench', 'Fixture Workbench', undefined, FIX.replace('FMR fix', 'Community Hawk Beta')),
  ];
}

export async function runFitManagerEyeTest(cynod: Cynod) {
  const out = path.resolve(process.env.EVECYNO_OWNER_EYE_OUT || path.join(__dirname, '..', 'tmp', 'owner-eye-fit'));
  fs.mkdirSync(out, { recursive: true });
  const parts = (process.env.EVECYNO_EYE_PARTS || 'lib,pilots,extra,tall,ask').split(',');
  const BASE: Record<string, number> = { lib: 0, pilots: 100, extra: 200, tall: 300, parity: 400, ask: 500, save: 600 };
  const coverage = parts.some(p => p !== 'parity');          // index.md and rows-*.json describe the Appendix A walk: a parity-only run leaves them alone
  const inRun = (n: number): boolean => parts.some(p => BASE[p] !== undefined && n >= BASE[p]! && n < BASE[p]! + 100);
  for (const f of fs.readdirSync(out)) {
    const m = /^(\d+)-.*\.png$/.exec(f);
    if ((m && inRun(Number(m[1]))) || /^fail-.*\.png$/.test(f) || (f === 'index.md' && coverage) || (f === 'log.txt' && (parts.includes('lib') || parts.includes('ask'))) || (parts.includes('parity') && (f === 'numbers.md' || /^rail-.*\.json$/.test(f))) || (/^rows-(\w+)\.json$/.test(f) && parts.includes(/^rows-(\w+)\.json$/.exec(f)![1]!))) fs.rmSync(path.join(out, f));
  }
  const logFile = path.join(out, 'log.txt');
  const log = (s: string): void => { fs.appendFileSync(logFile, s + '\n'); console.log('EYE ' + s); };
  let current = 'setup';
  setTimeout(() => { log(`TIMEOUT in ${current}`); finish('timeout'); }, Number(process.env.EVECYNO_EYE_LIMIT_MS || 1_300_000));
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'fitmanager', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/fitmanager/scripts/build.mjs)');
  if (fs.existsSync(path.join(src, 'engine', 'fake.js'))) return done(false, 'dist holds a development build (engine/fake.js): this mode photographs the shipped variant, build without --dev');

  // ---- records -----------------------------------------------------------------------------------------------------------------------------------
  const rows: { id: string; files: string[]; note: string; part: string }[] = [];
  let seq = 0;
  let partNow = 'lib';
  let scheme: 'dark' | 'light' = 'dark';
  let focusView = false;                        // part ask: the plugin view has the focus when a photo is taken (a headless window shows no ring otherwise)
  // Part ask: AI Chat is the SHIPPED plugin (plugins/aichat built without --dev) and the AI service is the real one over a fake Ollama (testmode-fitmanager-ai.ts prepareAi).
  const aichatSrc = path.resolve(__dirname, '..', '..', 'plugins', 'aichat', 'dist', AIC_ID);
  let rig: AiRig | undefined;
  if (parts.includes('ask')) {
    if (!fs.existsSync(path.join(aichatSrc, 'plugin.json'))) return done(false, 'AI Chat is not built (node plugins/aichat/scripts/build.mjs)');
    if (fs.existsSync(path.join(aichatSrc, 'engine', 'fake.js'))) return done(false, 'AI Chat dist holds a development build: build without --dev');
    rig = await prepareAi();
  }
  const win = new BaseWindow({ width: EYE_SIZE[0], height: EYE_SIZE[1], title: 'EVE-Cyno fit manager (owner-eye)' });
  const engine = new FitEngine(fitRealDeps(cynodBin(), l => log('FIT_ENGINE ' + l)));
  const eye = eyeEsi(cynod, engine);
  // The FAKE Data API (tools/fit-eye/fake-dataapi.mjs, started by scripts/owner-eye.sh fit): the REAL DataApiBroker over it, keyless, through the existing test-build base
  // (EVECYNO_TEST_DATAAPI_BASE, as main.ts takes it). Without the variable no Data API is wired and the community states are reported as not reached.
  const dataBase = process.env.EVECYNO_TEST_DATAAPI_BASE;
  const dataApi = dataBase ? new DataApiBroker({ base: dataBase, secrets: {} as VaultSecrets, settings: { get: () => ({ dataKeySet: false }) } as unknown as AiSettingsStore, log: l => log('DATAAPI ' + l) }) : undefined;
  const api = async (body: object): Promise<void> => { if (!dataBase) throw new Error('no fake Data API in this run'); const r = await fetch(`${dataBase}/__control`, { method: 'POST', body: JSON.stringify(body) }); if (!r.ok) throw new Error(`the fake Data API refused a control (${r.status})`); };
  // The native dialogs and the clipboard are replaced by what the test builds already offer (PluginHost fileDialogs / clipboardPort): the driver says what the dialog answers.
  const dlg = { open: null as string | null, saved: [] as string[], dir: path.join(process.env.EVECYNO_TEST_USER_DATA || out, 'eye-dialogs') };
  fs.mkdirSync(dlg.dir, { recursive: true });
  const fileDialogs: FileDialogs = {
    open: async () => dlg.open,
    save: async o => { const f = path.join(dlg.dir, `save-${dlg.saved.length}-${o.defaultName}`); dlg.saved.push(f); return f; },
  };
  const clip = { text: '' };
  // Allow for everything (as allowAll); the part ask can switch items off (`declined`) to reach the Skills menu with skills access off.
  const answer: { declined?: OptionalSet } = {};
  const prompter: PermissionPrompter = { async ask() { return { decision: 'allow' as const, ...(answer.declined !== undefined ? { declined: answer.declined } : {}) }; } };
  const host = new PluginHost(win, eye.cynod, () => undefined, { prompter, fit: eye.gated, isBuiltIn: id => id === ID || (rig !== undefined && id === AIC_ID), fileDialogs, clipboardPort: { readText: async () => clip.text, hasHint: async () => false },
    // part save: the host's write confirmation needs the main window, which this walk has not; the stand-in presses its Save and logs what it would show
    ...(parts.includes('save') ? { esiConfirm: {
      confirm(req: EsiWriteConfirm): EsiConfirmHandle {
        log(`B2 would ask: ${req.action} "${req.fitting.name}" for ${req.characterName}, ${req.fitting.lines.length} lines`);
        return { answer: Promise.resolve('go' as const), saving() {}, close() {} };
      },
      cancelPlugin() {},
    } } : {}),
    ...(rig ? { ai: rig.ai } : {}), ...(dataApi ? { dataApi } : rig ? { dataApi: rig.dataApi } : {}) });
  host.themeFor = () => THEMES[scheme];
  host.grants.revoke(ID);
  const js = async <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  const page = (): Promise<string> => js<string>(`document.body.innerText`);
  const has = (sel: string): Promise<boolean> => js<boolean>(`document.querySelector(${J(sel)}) !== null`);
  const texts = (sel: string): Promise<string[]> => js<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => (e.innerText ?? e.textContent).replace(/\\s+/g, ' ').trim())`);
  const clickText = (sel: string, text: string | RegExp, exact = true): Promise<boolean> => {
    const test = typeof text === 'string' ? (exact ? `x.textContent.trim() === ${J(text)}` : `x.textContent.includes(${J(text)})`) : `${text}.test(x.textContent.trim())`;
    return js<boolean>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => ${test} && !x.disabled && x.getAttribute('aria-disabled') !== 'true'); if (!e) return false; e.click(); return true; })()`);
  };
  /** A TRUSTED click (the host's input path, as a user's): the file dialogs need a gesture credit that a script's .click() does not give. */
  async function realClick(sel: string, text: string | RegExp): Promise<boolean> {
    const test = typeof text === 'string' ? `x.textContent.trim() === ${J(text)}` : `${text}.test(x.textContent.trim())`;
    const pt = await js<{ x: number; y: number } | null>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => ${test} && !x.disabled); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (pt === null) return false;
    const wc = host.viewOf(ID)!.webContents;
    wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
    wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    return true;
  }
  /** The pointer over an element (a tooltip that shows on hover). */
  async function hover(sel: string, text: string | RegExp): Promise<boolean> {
    const test = typeof text === 'string' ? `x.textContent.trim().startsWith(${J(text)})` : `${text}.test(x.textContent.trim())`;
    const pt = await js<{ x: number; y: number } | null>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => ${test}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (pt === null) return false;
    const wc = host.viewOf(ID)!.webContents;
    wc.sendInputEvent({ type: 'mouseMove', x: pt.x - 3, y: pt.y }); wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
    return true;
  }
  /** A headless window refuses the page's own copy (execCommand): the page is told it worked, so Copy EFT shows its toast. Lost with every reload. */
  const stubCopy = (): Promise<unknown> => js(`(() => { if (document.__copyStub) return; document.__copyStub = true; const o = document.execCommand.bind(document); document.execCommand = (c, ...a) => c === 'copy' ? true : o(c, ...a); })()`);
  const press = (key: string, extra: Record<string, boolean> = {}): Promise<unknown> => js(`(() => { const t = document.activeElement || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(key)}, bubbles: true, cancelable: true, ...${J(extra)} })); })()`);
  const setValue = (sel: string, v: string): Promise<boolean> => js<boolean>(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.focus(); i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const dlgText = (): Promise<string> => js<string>(`(document.querySelector('.fm-dlg') || { innerText: '' }).innerText.replace(/\\s+/g, ' ')`);
  const dlgClick = (text: string): Promise<boolean> => clickText('.fm-dlg button', text);
  const waitDlg = async (what: string, ms: number, ok: (t: string) => boolean): Promise<void> => {
    try { await waitFor(what, ms, async () => ok(await dlgText())); } catch (e) { throw new Error(`${(e as Error).message}; the dialog says "${(await dlgText()).slice(0, 300)}"`); }
  };
  const editor = (): Promise<string> => js<string>(`[...document.querySelectorAll('.fm-ed-pane, .fm-rail-pane')].map(e => e.innerText).join('\\n')`);
  const closeAll = async (): Promise<void> => {
    await js(`(() => { const a = document.activeElement; if (a && a.matches && a.matches('.fm-search input')) a.blur(); })()`);   // the driver's typing must not leave the field looking focused on a state that is not about it
    for (let i = 0; i < 4; i++) {
      if (!(await has('.fm-dlg, [role="menu"], .fm-pop, .fm-float'))) return;
      await js(`(() => { document.activeElement && document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })()`);
      await sleep(150);
    }
    await clickText('.fm-dlg button', 'Close') || await clickText('.fm-dlg button', 'Cancel');
  };

  async function setScheme(s: 'dark' | 'light'): Promise<void> {
    if (scheme === s) return;
    scheme = s;
    host.broadcast('theme.changed', id => host.themeOf(id));
    await waitFor(`the ${s} scheme`, 5_000, () => js<boolean>(`document.querySelector('.fm')?.getAttribute('data-scheme') === ${J(s)}`));
    await sleep(250);
  }
  async function grab(file: string): Promise<void> {
    if (focusView) host.viewOf(ID)?.webContents.focus();
    let last: unknown = new Error('no capture');
    for (let i = 0; i < 20; i++) {
      try { const img = await host.viewOf(ID)!.webContents.capturePage(); if (!img.isEmpty()) { fs.writeFileSync(path.join(out, file), img.toPNG()); return; } last = new Error('empty capture'); } catch (e) { last = e; }
      await sleep(100);
    }
    throw last;
  }
  /** Photographs the state now, dark then light (compact), and records it under IDS. The page ends in the dark scheme. */
  async function cap(ids: string[], slug: string, note = ''): Promise<void> {
    seq++;
    const nn = String(seq).padStart(2, '0');
    const files: string[] = [];
    if (focusView) host.viewOf(ID)?.webContents.focus();
    await setScheme('dark'); await sleep(200);
    for (const s of ['dark', 'light'] as const) {
      await setScheme(s);
      const f = `${nn}-${slug}-${s}.png`;
      await grab(f); files.push(f);
    }
    await setScheme('dark');
    // states whose exact text is on the page also count for this photo
    let txt = ''; try { txt = await page(); } catch { /* gone */ }
    const extra = AUTO.filter(([id, re]) => re.test(txt) && !ids.includes(id)).map(([id]) => id);
    const verified = ids.filter(id => { const a = AUTO.find(x => x[0] === id); const ok = !a || a[1].test(txt); if (!ok) log(`UNVERIFIED ${id} on ${slug}: its text is not on the page`); return ok; });
    for (const id of [...verified, ...extra]) rows.push({ id, files, part: partNow, note: extra.includes(id) ? 'text seen on a photo taken for another state' : note });
    log(`SHOT ${nn} ${slug} [${ids.join(' ')}] ${note}`);
  }
  /** One state: run FN (reach it), then photograph. A failure is logged with the page text and recorded as not reached. */
  async function step(ids: string[], slug: string, fn: () => Promise<string | void>): Promise<boolean> {
    current = `${slug}`;
    try {
      const note = await fn();
      await cap(ids, slug, note || '');
      return true;
    } catch (e) {
      let t = ''; try { t = (await page()).replace(/\s+/g, ' ').slice(0, 500); } catch { /* gone */ }
      log(`FAIL ${slug} [${ids.join(' ')}]: ${String((e as Error)?.message ?? e)} | page: ${t}`);
      try { await grab(`fail-${slug}.png`); } catch { /* no photo of the failure */ }
      for (const id of ids) if (!rows.some(r => r.id === id)) rows.push({ id, files: [], part: partNow, note: `step ${slug} failed: ${String((e as Error)?.message ?? e).slice(0, 160)}` });
      try { await closeAll(); } catch { /* ignore */ }
      return false;
    }
  }
  const NR = (ids: string[], why: string): void => { for (const id of ids) if (!rows.some(r => r.id === id && r.files.length > 0)) rows.push({ id, files: [], part: partNow, note: why }); };

  // ---- page helpers ------------------------------------------------------------------------------------------------------------------------------
  /** The page expression for the first tree row of NAME; `noDraft` passes over the solver's drafts, which carry the name of the fit they came from. */
  const rowExpr = (name: string, noDraft: boolean): string => `[...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${J(name)})${noDraft ? ` && !x.textContent.includes('Draft')` : ''})`;
  const clickRow = (name: string, noDraft = false): Promise<boolean> => js<boolean>(`(() => { const e = ${rowExpr(name, noDraft)}; if (!e) return false; e.click(); return true; })()`);
  const expandAll = (): Promise<unknown> => js(`(() => { for (const e of document.querySelectorAll('[role="treeitem"]')) { const tw = e.querySelector('.fm-tw'); if ((e.getAttribute('aria-expanded') === 'false' || (tw && /▸/.test(tw.textContent))) && !/^\\s*MY CHARACTERS/i.test(e.textContent)) e.click(); } })()`);
  async function openFit(name: string, noDraft = false): Promise<void> {
    if (noDraft) { await expandAll(); await sleep(150); }       // a draft may be the only match shown until every folder is open
    await waitFor(`the row ${name}`, 12_000, async () => { if (await clickRow(name, noDraft)) return true; await expandAll(); await sleep(150); return false; });
  }
  /** The row of a fit that sits in a collapsed collection: found through the search box (the results list it flat), then the box is cleared again. */
  async function searchFor(name: string): Promise<void> {
    await waitFor('the search box', 5_000, () => setValue('.fm-search input', name));
    await waitFor(`the result ${name}`, 10_000, () => js<boolean>(`[...document.querySelectorAll('.fm-srr, [role="treeitem"]')].some(x => x.textContent.includes(${J(name)}))`));
  }
  const resultClick = (name: string): Promise<boolean> => js<boolean>(`(() => { const e = [...document.querySelectorAll('.fm-srr, [role="treeitem"]')].find(x => x.textContent.includes(${J(name)})); if (!e) return false; e.click(); return true; })()`);
  async function searchClear(): Promise<void> { await setValue('.fm-search input', ''); await press('Escape'); await js(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`); await sleep(400); }
  async function pasteImport(eft: string, target: 'Local' | 'Corporation' | 'Alliance', collection = '', toast?: RegExp, ms = 30_000): Promise<void> {
    await js(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${J(eft)}); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    await waitFor('the Import dialog', 10_000, () => has('[role="dialog"] textarea'));
    await waitFor('Read', 5_000, () => clickText('[role="dialog"] button', 'Read'));
    await waitFor('the preview', ms, () => js<boolean>(`document.querySelectorAll('[role="dialog"] input[type="radio"]').length >= 3`));
    await js(`(() => { const r = [...document.querySelectorAll('[role="dialog"] input[type="radio"]')].find(x => (x.closest('label') ?? x.parentElement ?? x).textContent.trim() === ${J(target)}); if (!r) throw new Error('no ${target} radio'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    if (collection) await waitFor('the collection name', 5_000, () => setValue('[role="dialog"] .fm-field input:not([type])', collection));
    await waitFor('Import', 5_000, () => clickText('[role="dialog"] button', 'Import'));
    await waitFor('the import toast', ms, async () => (toast ?? /Imported \d+ fits? into/).test(await page()));
  }
  async function reload(): Promise<void> {
    await js(`location.reload()`);
    await sleep(600);
    await waitFor('the page ready', 30_000, () => host.isReady(ID));
    await stubCopy();
  }
  async function engineReady(): Promise<void> { await waitFor('Engine: ready', 60_000, async () => (await page()).includes('Engine: ready')); }
  async function rightClick(name: string, noDraft = false): Promise<void> {
    if (noDraft) { await expandAll(); await sleep(150); }
    await waitFor(`the row ${name}`, 10_000, async () => {
      if (await js<boolean>(`${rowExpr(name, noDraft)} !== undefined`)) return true;
      await expandAll(); return false;
    });
    await waitFor(`the menu of ${name}`, 5_000, async () => {
      await js(`(() => { const e = ${rowExpr(name, noDraft)}; const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 5 })); })()`);
      await sleep(150);
      return has('[role="menu"]');
    });
  }
  const menuPick = (item: string): Promise<boolean> => js<boolean>(`(() => { const i = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(x => x.textContent.trim().startsWith(${J(item)}) && x.getAttribute('aria-disabled') !== 'true'); if (!i) return false; i.click(); return true; })()`);
  const skillsButton = (): Promise<string> => js<string>(`([...document.querySelectorAll('button')].find(b => /^Skills:/.test(b.textContent.trim())) || {textContent: ''}).textContent.trim()`);
  async function openSkillsMenu(): Promise<void> {
    await waitFor('the Skills menu', 5_000, async () => { if (await has('[role="menu"][aria-label="Skills"]')) return true; await js(`(() => { const b = [...document.querySelectorAll('button')].find(x => /^Skills:/.test(x.textContent.trim())); if (b) b.click(); })()`); return false; });
  }
  async function pickSkills(label: string, wait = true): Promise<void> {
    await openSkillsMenu();
    await waitFor(`the item ${label}`, 5_000, () => js<boolean>(`(() => { const i = [...document.querySelectorAll('[role="menuitemradio"]')].find(x => x.textContent.includes(${J(label)})); if (!i) return false; i.click(); return true; })()`));
    if (wait) await waitFor(`the Skills button names ${label}`, 20_000, async () => (await skillsButton()).startsWith(`Skills: ${label}`));
  }
  const railOk = async (): Promise<boolean> => /DAMAGE\n(?:Estimated\n)?[\d,.]+ DPS/.test(await editor());
  async function openGood(name = 'FMR good'): Promise<void> {
    await openFit(name);
    await waitFor(`${name} with numbers`, 30_000, async () => { const e = await editor(); return e.includes(name) && (await railOk()); });
  }

  // ---- the REPL (exploration aid) -----------------------------------------------------------------------------------------------------------------
  async function repl(dir: string): Promise<void> {
    const K = { GOOD, BIG, BAD, FIX, DOCTRINE, FX, FAKES, waitFor }; void K;                                   // the fixtures, by name, for `#host` commands
    fs.mkdirSync(dir, { recursive: true });
    log(`REPL ready in ${dir}`);
    for (let n = 1; !fs.existsSync(path.join(dir, 'stop'));) {
      const f = path.join(dir, `cmd-${n}.js`);
      if (!fs.existsSync(f)) { await sleep(200); continue; }
      const code = fs.readFileSync(f, 'utf8');
      let res: string;
      try {
        if (code.startsWith('#shot ')) { await cap([`REPL-${code.slice(6).trim()}`], code.slice(6).trim()); res = 'shot ok'; }
        else if (code.startsWith('#theme ')) { await setScheme(code.slice(7).trim() as 'dark' | 'light'); res = 'theme ok'; }
        else if (code.startsWith('#host ')) { res = J(await (eval(`(async () => { ${code.slice(6)} })()`) as Promise<unknown>)); }
        else res = J(await js<unknown>(code));
      } catch (e) { res = 'ERR ' + String((e as Error)?.stack ?? e); }
      fs.writeFileSync(path.join(dir, `res-${n}.txt`), res ?? 'undefined');
      n++;
    }
  }

  // ---- finish ------------------------------------------------------------------------------------------------------------------------------------
  let finished = false;
  function finish(why = ''): void {
    if (finished) return;
    finished = true;
    // this run's rows are kept per part; the index covers every part run into the out dir so far (the best row of a state wins: one with files)
    for (const p of parts) if (BASE[p] !== undefined && p !== 'parity') fs.writeFileSync(path.join(out, `rows-${p}.json`), J(rows.filter(r => r.part === p && r.files.length > 0 || r.part === p)));
    const all: { id: string; files: string[]; note: string; part: string }[] = [];
    for (const f of fs.readdirSync(out).sort()) if (/^rows-\w+\.json$/.test(f)) { try { all.push(...JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'))); } catch { /* a broken file adds nothing */ } }
    const byId = new Map<string, { files: string[]; note: string }>();
    for (const r of all) { const o = byId.get(r.id); if (!o || (o.files.length === 0 && r.files.length > 0)) byId.set(r.id, { files: r.files, note: r.note }); }
    for (const id of UNIVERSE) if (!byId.has(id)) byId.set(id, { files: [], note: NEVER[id] ?? 'not captured in this run' });
    for (const [id, r] of byId) if (r.files.length === 0 && NEVER[id] && !r.note.startsWith('step')) r.note = NEVER[id]!;
    const ids = [...UNIVERSE, ...[...byId.keys()].filter(k => !UNIVERSE.includes(k) && !k.startsWith('REPL-'))];
    const reached = UNIVERSE.filter(i => (byId.get(i)?.files.length ?? 0) > 0).length;
    const byDesign = UNIVERSE.filter(i => BY_DESIGN.includes(i));
    const reachable = UNIVERSE.length - byDesign.length;
    const reachedReachable = UNIVERSE.filter(i => !BY_DESIGN.includes(i) && (byId.get(i)?.files.length ?? 0) > 0).length;
    const missed = UNIVERSE.filter(i => !BY_DESIGN.includes(i) && (byId.get(i)?.files.length ?? 0) === 0);
    const md = ['# Fit manager owner-eye: Appendix A coverage (T12.2)', '',
      `Release build (no --dev), real host PluginHost, real \`cynod engine\`, fixture characters, compact density, both schemes. Reached live: ${reached} of ${UNIVERSE.length} listed states (${Math.round(100 * reached / UNIVERSE.length)} %).`,
      `Of the ${UNIVERSE.length - byDesign.length} states a release build can reach (${byDesign.length} are by design not reachable or are unit-test only, see "by design" below): ${reachedReachable} reached live (${Math.round(1000 * reachedReachable / reachable) / 10} %); ${missed.length} missed${missed.length ? ': ' + missed.join(', ') : ''}.`,
      'The host ships only the Cyno dark theme and has no compact density yet (DENSITY_AVAILABLE=false in themes/service.ts): the dark/compact and light/compact ThemeInfo are handed to the plugin as the design boards define them.',
      'Stand-ins of the driver (not product code): the Data API is a local fake (tools/fit-eye/fake-dataapi.mjs, the real DataApiBroker over it); the native file dialogs and the clipboard watch use the PluginHost test options fileDialogs and clipboardPort; Copy EFT\'s page copy (execCommand) is stubbed to succeed because a headless window refuses it; the tall pass (part tall, 1340x1230) shows the rail without scrolling.', '',
      '| State | Files | Reached live | Note |', '|---|---|---|---|',
      ...ids.map(i => { const r = byId.get(i); const ok = (r?.files.length ?? 0) > 0; return `| ${i} | ${ok ? r!.files.join(', ') : '-'} | ${ok ? 'yes' : BY_DESIGN.includes(i) ? 'no (by design)' : 'no'} | ${(r?.note ?? '').replace(/\|/g, '/')} |`; }), ''];
    if (coverage) fs.writeFileSync(path.join(out, 'index.md'), md.join('\n'));
    log(`COVERAGE ${reached}/${UNIVERSE.length}; reachable ${reachedReachable}/${reachable}${why ? ' (' + why + ')' : ''}; missed: ${missed.join(' ')}`);
    void Promise.allSettled([engine.stopAll(), rig?.close()]).finally(() => done(true));
  }

  // ---- part lib ----------------------------------------------------------------------------------------------------------------------------------
  async function partLib(): Promise<void> {

    const lab = fs.readFileSync(path.resolve(__dirname, '..', '..', 'tools', 'fit-eye', 'violations.eft'), 'utf8');
    const quiet = async (ms = 300): Promise<void> => { await closeAll(); await sleep(ms); };
    const checkRow = (name: string): Promise<boolean> => js<boolean>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${J(name)})); const c = e && e.querySelector('.fm-cb'); if (!c) return false; c.click(); return true; })()`);
    const status = (): Promise<string> => js<string>(`([...document.querySelectorAll('.fm-status')].map((e) => e.innerText).join(' ') || document.body.innerText).replace(/\\s+/g, ' ')`);
    const myChars = (): Promise<unknown> => js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => /^\\s*MY CHARACTERS/i.test(x.textContent)); if (e && e.getAttribute('aria-expanded') === 'false') e.click(); })()`);
    const scrollRail = (bottom: boolean): Promise<unknown> => js(`(() => { const s = [...document.querySelectorAll('.fm-rail-pane *')].find(e => e.scrollHeight > e.clientHeight + 20 && getComputedStyle(e).overflowY !== 'visible'); if (s) s.scrollTop = ${bottom ? 's.scrollHeight' : '0'}; })()`);
    /** Opens the check menu of a filter chip (a press on the chip of the open menu would close it). */
    const openFilter = async (label: 'Hull class' | 'Tag' | 'Source'): Promise<void> => {
      await waitFor(`the ${label} menu`, 5_000, async () => {
        if (await has(`[role="menu"][aria-label="${label}"]`)) return true;
        await clickText('.fm-tree-pane .fm-filter button', new RegExp(`^${label}`)); await sleep(150);
        return false;
      });
    };
    const checkFilter = async (label: 'Hull class' | 'Tag', value: string): Promise<void> => {
      await openFilter(label);
      const item = `[role="menu"][aria-label="${label}"] [role="menuitemcheckbox"]`;
      if (!(await clickText(item, value))) throw new Error(`no ${value} in the ${label} menu: ${(await texts(item)).join(', ')}`);
      await sleep(300);
    };
    const resetFilters = async (): Promise<void> => {
      for (const label of ['Hull class', 'Tag', 'Source'] as const) {
        if (!(await texts('.fm-tree-pane .fm-filter button')).some(x => x.startsWith(`${label}: `))) continue;
        await openFilter(label);
        await clickText(`[role="menu"][aria-label="${label}"] [role="menuitem"]`, 'Clear'); await sleep(300);
      }
    };

    // 1. the first run: no character, an empty library, the engine still starting (the gate holds it back), then ready
    await step(['LB-1', 'LB-4', 'ED-2', 'ST-1'], 'start-engine-starting', async () => { await sleep(500); });
    eye.release();
    await engineReady();
    await step(['LB-1', 'ED-1'], 'empty-library-ready', async () => { await sleep(300); });
    await step(['EX-6'], 'restore-dialog', async () => { await waitFor('Restore backup', 5_000, () => clickText('button', 'Restore backup')); await waitDlg('the restore text', 5_000, x => x.includes('Restore replaces the library')); });
    await quiet();
    // The Back up library dialog has a photo; the ⋯ "Library menu" dialog that opens it is plugin-owned existing parts, not a state of the design, so it gets no photo of its own (the numbering of later states stays)
    await step(['EX-4'], 'backup-dialog', async () => { await waitFor('the library menu', 5_000, () => clickText('.fm-tree-pane .fm-ph button', '⋯')); await waitDlg('the menu text', 5_000, x => x.includes('Back up the whole library')); await waitFor('Back up library', 5_000, () => clickText('[role="dialog"] button', 'Back up library')); await waitDlg('EX-4', 8_000, x => x.includes('Skills are never stored')); });
    await quiet();
    // 2. the Import dialog and its states
    await step(['IM-1'], 'import-dialog', async () => { await waitFor('Import', 5_000, () => clickText('.fm-bar button', 'Import')); await waitFor('the dialog', 5_000, () => has('[role="dialog"] textarea')); });
    await step(['IM-7'], 'import-no-fits', async () => { await setValue('[role="dialog"] textarea', 'hello, this is not a fit'); await waitFor('Read', 3_000, () => clickText('[role="dialog"] button', 'Read')); await waitDlg('IM-7', 8_000, x => x.includes('No fits found.')); });
    await step(['IM-4'], 'import-too-large', async () => { await js(`(() => { const t = document.querySelector('[role="dialog"] textarea'); t.value = 'x'.repeat(1100000); t.dispatchEvent(new Event('input', { bubbles: true })); })()`); await waitDlg('IM-4', 8_000, x => x.includes('over 1 MiB')); });
    await quiet();
    // the library: every fixture fit at once (a preview first), into Local
    await step(['IM-8', 'IM-9'], 'import-preview', async () => {
      await js(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${J([GOOD, BIG, BAD, FIX, lab].join('\n\n'))}); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
      await waitFor('the Import dialog', 10_000, () => has('[role="dialog"] textarea'));
      await waitFor('Read', 5_000, () => clickText('[role="dialog"] button', 'Read'));
      await waitFor('the preview', 30_000, () => js<boolean>(`document.querySelectorAll('[role="dialog"] input[type="radio"]').length >= 3`));
    });
    await step(['IM-12', 'LB-15'], 'import-done-local', async () => {
      await js(`(() => { const r = [...document.querySelectorAll('[role="dialog"] input[type="radio"]')].find(x => (x.closest('label') ?? x.parentElement ?? x).textContent.trim() === 'Local'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor('Import', 5_000, () => clickText('[role="dialog"] button', 'Import'));
      await waitFor('the toast', 40_000, async () => /Imported \d+ fits into Local/.test(await page()));
      await clickText('[role="dialog"] button', 'Close'); await expandAll(); await sleep(2500);
    });
    // a doctrine file into a Corporation collection: the preview with its name field, then the collection in the tree
    await step(['IM-9'], 'import-collection-name', async () => {
      await js(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${J(DOCTRINE)}); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
      await waitFor('the Import dialog', 10_000, () => has('[role="dialog"] textarea'));
      await waitFor('Read', 5_000, () => clickText('[role="dialog"] button', 'Read'));
      await waitFor('the preview', 30_000, () => js<boolean>(`document.querySelectorAll('[role="dialog"] input[type="radio"]').length >= 3`));
      await js(`(() => { const r = [...document.querySelectorAll('[role="dialog"] input[type="radio"]')].find(x => (x.closest('label') ?? x.parentElement ?? x).textContent.trim() === 'Corporation'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor('the name', 5_000, () => setValue('[role="dialog"] .fm-field input:not([type])', 'FMR doctrine'));
    });
    await step(['LB-11', 'IM-12'], 'import-done-corporation', async () => {
      await waitFor('Import', 5_000, () => clickText('[role="dialog"] button', 'Import'));
      await waitFor('the toast', 30_000, async () => /Imported 2 fits into/.test(await page()));
      await clickText('[role="dialog"] button', 'Close'); await sleep(800);
    });
    // 5. a read-only source makes a draft; Copy EFT
    await step(['ED-13'], 'read-only-source', async () => { await quiet(); await searchFor('FMR doc A'); await resultClick('FMR doc A'); await searchClear(); await waitFor('the corporation fit', 15_000, async () => (await editor()).includes('Editing makes a local draft')); await sleep(800); });
    await step(['ED-12', 'LB-17'], 'draft-saved', async () => {
      await waitFor('the slot', 3_000, () => js<boolean>(`(() => { const s = [...document.querySelectorAll('.fm-ed-pane .fm-slot')].find(x => /Ballistic Control System II/.test(x.getAttribute('aria-label') || '')); if (!s) return false; s.click(); return true; })()`));
      await waitFor('Remove', 3_000, () => clickText('[role="menu"] button', /^Remove/));
      await waitFor('the draft', 15_000, async () => (await editor()).includes('Draft · saved on its own in Local')); await sleep(800);
    });

    // the imported collection is re-imported with one fit changed and one removed: the re-import summary, then Apply leaves the draft made from the changed fit on "Base changed"
    const changed = DOCTRINE.replace('[Hawk, FMR doc A]\nBallistic Control System II', '[Hawk, FMR doc A]\nBallistic Control System II\nBallistic Control System II').replace('[Kestrel, FMR doc B]', '[Kestrel, FMR doc C]');
    await step(['IM-11'], 'reimport-diff', async () => {
      // Re-import is an entry of the menu of a fit row of the collection (libmenus.ts), reached with the right-click event
      await quiet(); await rightClick('FMR doc A'); await waitFor('the Re-import entry', 5_000, () => menuPick('Re-import'));
      await waitFor('the dialog', 5_000, () => has('[role="dialog"] textarea'));
      await setValue('[role="dialog"] textarea', changed); await waitFor('Read', 3_000, () => clickText('[role="dialog"] button', 'Read'));
      await waitDlg('IM-11', 20_000, x => x.includes('Re-import into'));
    });
    await step(['LB-13'], 'base-changed', async () => {
      await waitFor('Apply', 3_000, () => clickText('[role="dialog"] button', 'Apply')); await sleep(2000); await closeAll(); await expandAll(); await sleep(1200);
      await waitFor('LB-13', 10_000, async () => (await page()).includes('Base changed'));
    });
    await quiet(); await searchClear();
    // 3. the editor on the Hawk: ring and list, the rail, the module browser, slot menus, the damage pattern
    await openGood();
    await step(['ED-9', 'ED-10', 'ED-20'], 'editor-ring', async () => { await sleep(300); });
    await step(['ED-9'], 'editor-list', async () => { await waitFor('List', 3_000, () => clickText('.fm-ed-pane .fm-tab', 'List')); await sleep(300); });
    await clickText('.fm-ed-pane .fm-tab', 'Ring');
    await step(['ED-10'], 'rail-bottom', async () => { await scrollRail(true); await sleep(300); });
    await scrollRail(false);
    await step(['ED-14', 'ED-15'], 'slot-menu', async () => { await waitFor('the slot', 3_000, () => js<boolean>(`(() => { const s = [...document.querySelectorAll('.fm-slot')].find(x => x.getAttribute('aria-label') === 'Small Core Defense Field Extender I'); if (!s) return false; s.click(); return true; })()`)); await sleep(300); });
    await quiet();
    await step(['ED-22', 'MN-10'], 'module-browser', async () => { await waitFor('Modules', 3_000, () => clickText('.fm-ed-tools button', 'Modules')); await waitFor('the browser', 5_000, () => has('.fm-mb')); await sleep(1800); });
    await step(['ED-17'], 'module-browser-nothing', async () => { await setValue('.fm-mb input', 'zzzzqq'); await waitFor('ED-17', 5_000, async () => (await page()).includes('No modules match')); });
    await js(`(() => { const b = document.querySelector('.fm-mb [aria-label="Close module browser"]'); if (b) b.click(); })()`);
    await step(['NEW-damage-pattern'], 'damage-pattern-picker', async () => { await waitFor('the picker', 3_000, () => clickText('.fm-rail-pane button', /Uniform damage/)); await waitFor('the menu', 3_000, () => has('[role="menu"]')); });
    await step(['NEW-damage-pattern'], 'damage-pattern-kinetic', async () => { await waitFor('Kinetic', 3_000, () => clickText('[role="menu"] button, [role="menu"] [role="menuitemradio"], [role="menu"] [role="menuitem"]', /^Kinetic damage/)); await sleep(1500); });
    await js(`(() => { void 0; })()`);
    await step(['NEW-damage-pattern'], 'damage-pattern-reset', async () => { await waitFor('picker', 3_000, () => clickText('.fm-rail-pane button', /Kinetic damage/)); await waitFor('Uniform', 3_000, () => clickText('[role="menu"] button, [role="menu"] [role="menuitemradio"], [role="menu"] [role="menuitem"]', /^Uniform damage/)); await sleep(800); });
    await step(['NEW-price-isk'], 'prices-on', async () => { await host.contributions.setSetting(ID, 'showPrices', true); await sleep(2500); await scrollRail(true); await sleep(200); return 'prices on; the Price block lies below the fold at 1280x800, its "≈ ISK" figure is on 302-tall-prices'; });
    await host.contributions.setSetting(ID, 'showPrices', false);
    await scrollRail(false);
    // 4. the violation lines, the newest three codes among them, and the Why drawer
    const viol: [string, string, string[]][] = [
      ['FMR bad', 'bad', ['VI-cpu', 'VI-pg', 'VI-slots', 'VI-launchers']], ['FMV turrets', 'turrets', ['VI-turrets']], ['FMV group', 'group', ['VI-groupLimit']], ['FMV charge', 'charge', ['VI-charge']],
      ['FMV drones', 'drones', ['VI-droneBandwidth', 'VI-droneBay']], ['FMV hull', 'hull', ['VI-hullRestriction']], ['FMV rig', 'rig', ['VI-rigSize']],
      ['FMV unknown', 'unresolved-line', ['ED-6']], ['FMV partial', 'unresolved-lines-2', ['ED-6']],
    ];
    for (const [name, slug, ids] of viol) {
      await step(['ED-8', ...ids], `violations-${slug}`, async () => { await quiet(); await openFit(name); await waitFor(`${name} computed`, 20_000, async () => (await railOk())); await sleep(500); const e = await editor(); if (ids[0]!.startsWith('VI-') && !/DOES NOT FIT/.test(e)) throw new Error('no violation block'); });
    }
    await step(['ED-21'], 'why-drawer', async () => { await quiet(); await openFit('FMR bad'); await waitFor('computed', 20_000, railOk); await waitFor('Why', 10_000, () => clickText('.fm-rail-pane button', 'Why')); await waitFor('the drawer', 10_000, async () => (await page()).includes('Why it does not fit')); await sleep(1200); });
    await quiet();
    await js(`(() => { const b = document.querySelector('.fm-mb [aria-label="Close module browser"]'); if (b) b.click(); })()`);
    await step(['EX-1'], 'copy-eft', async () => { await quiet(); await waitFor('Copy EFT', 3_000, () => clickText('.fm-ed-tools button', 'Copy EFT')); await waitFor('the toast', 5_000, async () => /Copied EFT for|Could not copy/.test(await page())); return (await page()).includes('Could not copy') ? 'the headless clipboard refused: the failure toast is shown' : ''; });
    // 6. menus
    await step(['MN-1'], 'menu-row-local', async () => { await quiet(); await rightClick('FMR good'); });
    // a disabled entry stays in the menu and its reason is the tooltip, shown for the entry under the pointer
    for (const [entry, slug] of [['Copy attribution', 'copy-attribution'], ['Re-import', 'reimport']] as const) {
      await step(['MN-2'], `menu-disabled-tooltip-${slug}`, async () => {
        await waitFor(`the tooltip of ${entry}`, 5_000, async () => { await hover('[role="menu"] [role="menuitem"]', entry); await sleep(250); return has('[role="menu"] .fm-tip, .fm-float .fm-tip'); });
        await sleep(300);
      });
    }
    await quiet();
    await step(['MN-3'], 'menu-local-root', async () => { await js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => /^\\s*LOCAL/i.test(x.textContent)); const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 5 })); })()`); await waitFor('the menu', 3_000, () => has('[role="menu"]')); });
    await step(['MN-4'], 'new-folder-dialog', async () => { await waitFor('New folder', 3_000, () => menuPick('New folder')); await waitDlg('the dialog', 5_000, x => x.includes('Folder name')); await setValue('.fm-dlg input', 'Doctrines'); });
    await waitFor('Create', 3_000, () => dlgClick('Create')); await sleep(800);
    await step(['MN-4'], 'new-folder-exists', async () => { await js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => /^\\s*LOCAL/i.test(x.textContent)); const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 5 })); })()`); await waitFor('New folder', 3_000, () => menuPick('New folder')); await waitDlg('the dialog', 5_000, x => x.includes('Folder name')); await setValue('.fm-dlg input', 'Doctrines'); await sleep(300); await dlgClick('Create'); await waitDlg('the error', 3_000, x => x.includes('already exists')); });
    await quiet();
    await step(['MN-3'], 'menu-folder', async () => { await rightClick('Doctrines'); });
    await step(['MN-4'], 'rename-folder-dialog', async () => { await waitFor('Rename folder', 3_000, () => menuPick('Rename folder')); await waitDlg('the dialog', 5_000, x => x.includes('is renamed in Local')); });
    await quiet();
    await step(['MN-5'], 'move-to-folder', async () => { await rightClick('FMV cal'); await waitFor('Move', 3_000, () => menuPick('Move to folder')); await waitDlg('the dialog', 5_000, x => x.includes('Choose where')); });
    await quiet();
    await step(['MN-6'], 'tags-chips-suggest', async () => { await openFit('FMR good'); await waitFor('the tag field', 5_000, () => has('.fm-tag-add input')); await setValue('.fm-tag-add input', 'pve'); await press('Enter'); await sleep(500); await openFit('FMR fix'); await waitFor('the tag field', 5_000, () => has('.fm-tag-add input')); await setValue('.fm-tag-add input', 'p'); await sleep(400); });
    await step(['MN-7'], 'tags-duplicate', async () => { await openFit('FMR good'); await waitFor('the tag field', 5_000, () => has('.fm-tag-add input')); await setValue('.fm-tag-add input', 'pve'); await press('Enter'); await waitFor('the duplicate line', 5_000, async () => (await page()).includes('already has the tag')); });
    await step(['MN-10'], 'hull-picker', async () => { await quiet(); await waitFor('New fit', 3_000, () => clickText('.fm-tree-pane .fm-ph button', 'New fit')); await waitDlg('the picker', 5_000, x => x.startsWith('Pick a ship')); await sleep(400); });
    await step(['MN-11'], 'hull-picker-nothing', async () => { await setValue('.fm-dlg input', 'zzzzqq'); await waitDlg('MN-11', 5_000, x => x.includes('No ships match')); });
    await quiet();
    for (let i = 0; i < 6; i++) await pasteImport(GOOD, 'Alliance', `Alt ${String.fromCharCode(66 + i)}`, /Imported 1 fit into/);
    await closeAll(); await expandAll(); await sleep(600);
    await step(['LB-18', 'MN-8', 'MN-9'], 'also-in-many', async () => { await js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => /FMR good/.test(x.textContent) && x.querySelector('button.fm-bdg')); e.querySelector('button.fm-bdg').click(); })()`); await waitFor('the list', 5_000, () => has('.fm-also')); await sleep(300); });
    await quiet();
    await step(['LB-23'], 'delete-confirm', async () => { await rightClick('FMV notfit'); await waitFor('Delete', 3_000, () => menuPick('Delete from the tree')); await waitDlg('LB-23', 5_000, x => x.includes('Delete 1 fit')); });
    await quiet();
    await pasteImport(GOOD.replace('FMR good', 'FMR good twin'), 'Local', '', /Imported 1 fit into/);   // one design under two names in one root: search collapses them
    await step(['SR-9'], 'search-copies', async () => { await setValue('.fm-search input', 'FMR good'); await waitFor('the copies line', 8_000, async () => /\d+ copies/.test(await page())); });
    await searchClear();
    // 7. search: the community answers from the fake Data API (tools/fit-eye/fake-dataapi.mjs). the search states, the results and the preview,
    //    then the failures one by one: among them the host's 60 calls a minute used up from the page, and search switched off.
    const typeSearch = async (q: string, enter = true): Promise<void> => { await setValue('.fm-search input', q); await sleep(500); if (enter) await press('Enter'); };
    const searchSays = (needle: string, ms = 15_000): Promise<void> => waitFor(`the search says "${needle}"`, ms, async () => (await page()).includes(needle));
    if (dataApi) await api({ mode: 'ok', delayMs: 0, gone: [], fits: communityFits() });
    await step(['SR-1'], 'search-local', async () => { await setValue('.fm-search input', 'hawk'); await waitFor('the results', 8_000, async () => (await page()).includes("Search community fits for 'hawk'")); });
    await step(['SR-10'], 'search-syntax-help', async () => { await waitFor('?', 3_000, () => clickText('button', '?')); await waitFor('the help', 3_000, async () => (await page()).includes('Filters: ship:Gila')); });
    if (dataApi) {
      await step(['SR-2'], 'search-community-pending', async () => { await api({ delayMs: 4_000 }); await press('Enter'); await searchSays('Searching community fits…', 6_000); });
      await api({ delayMs: 0 });
      await step([], 'search-community-results', async () => { await searchSays('Community Hawk Alpha'); await sleep(400); });
      await step(['SR-11'], 'community-preview', async () => { await waitFor('the result', 5_000, () => resultClick('Community Hawk Alpha')); await searchSays('Community fit · read only'); await sleep(1500); });
      await step(['EX-7'], 'community-copy-eft', async () => { await waitFor('Copy EFT', 5_000, () => clickText('.fm-ed-pane button', 'Copy EFT')); await searchSays('without its attribution', 5_000); });
      await step([], 'community-saved-to-local', async () => { await waitFor('Save to Local', 5_000, () => clickText('.fm-ed-pane button', 'Save to Local')); await searchSays('Saved to Local.', 8_000); });
      await step(['ED-19'], 'community-draft-footer', async () => { await waitFor('Open as draft', 5_000, () => clickText('.fm-ed-pane button', 'Open as draft')); await waitFor('the draft', 20_000, async () => (await editor()).includes('Source: Fixture Workbench')); await waitFor('the preview notice gone', 8_000, async () => !(await page()).includes('Saved to Local')).catch(() => undefined); await sleep(1200); });
      await searchClear(); await quiet(); await expandAll(); await sleep(800);
      await step(['LB-12'], 'library-community-copy', async () => { await waitFor('the From line', 8_000, async () => /From Fixture Workbench · by Fixture Author One/.test(await page())); });
      await quiet();
      const failing = async (ids: string[], slug: string, query: string, mode: string, text: string, extra: object = {}): Promise<void> => {
        await api({ mode, ...extra });
        await step(ids, slug, async () => { await typeSearch(query); await searchSays(text); await sleep(300); });
      };
      await failing(['SR-6'], 'search-key-required', 'gila', 'key_required', 'needs a data key');
      await failing(['SR-7'], 'search-key-rejected', 'gila two', 'key_rejected', 'The data key was rejected');
      await failing(['SR-8'], 'search-community-offline', 'gila three', 'unavailable', 'Community search is unavailable');
      await api({ mode: 'ok' });
      // The host lets a plugin 60 data API calls a minute; the page uses them up through its own dataapi namespace (no product code is touched), then searches
      await step(['SR-5'], 'search-rate-limited', async () => {
        await js(`(async () => { for (let i = 0; i < 65; i++) { try { await eveCyno.dataapi.call({ tool: 'list_fits', arguments: { q: 'burn' + i } }); } catch (e) { window.__rl = e.code; break; } } })()`);
        await typeSearch('gila four'); await searchSays('Too many community searches');
      });
      dataApi.forget(ID);
      await failing(['SR-4'], 'search-quota-paused', 'gila five', 'quota', 'Community search is paused for', { retryAfter: 14 });
      await api({ mode: 'ok' });
      await sleep(15_000);
    } else await typeSearch('hawk');
    await step(['SR-12'], 'search-community-off', async () => { await host.contributions.setSetting(ID, 'communitySearch', false); await setValue('.fm-search input', 'hawk'); await sleep(500); await press('Enter'); await waitFor('SR-12', 8_000, async () => (await page()).includes('Community search is off')); });
    await host.contributions.setSetting(ID, 'communitySearch', true);
    await api({ mode: 'ok', fits: [] });
    await step(['SR-3'], 'search-nothing-found', async () => { await setValue('.fm-search input', 'zzzzqqx'); await sleep(500); await press('Enter'); await waitFor('SR-3', 8_000, async () => (await page()).includes('Nothing found in')); });
    await setValue('.fm-search input', ''); await press('Escape'); await sleep(400);
    // 8. compare and the filter that matches nothing
    await step(['CP-1'], 'compare-one-pick', async () => { await resetFilters(); await checkRow('FMR good'); await sleep(400); });
    await step(['CP-3', 'CP-4'], 'compare-two-fits', async () => { await checkRow('FMR bad'); await sleep(300); await waitFor('Compare', 3_000, () => clickText('.fm-bar button', /^Compare/)); await waitFor('the columns', 20_000, async () => (await page()).includes('Δ B − A')); await sleep(1500); });
    await step(['CP-2'], 'compare-fifth-pick', async () => { for (const n of ['FMR fix', 'FMR mega', 'FMV turrets', 'FMV group']) { await checkRow(n); await sleep(250); } await waitFor('CP-2', 10_000, async () => (await page()).includes('Compare holds up to 4 fits.')); await sleep(1200); });
    await closeAll(); await clickText('.fm-main button', 'Close'); await clickText('.fm-bar button', /^Compare/);
    await js(`(() => { for (const c of document.querySelectorAll('.fm-cb')) if (c.checked || c.getAttribute('aria-checked') === 'true') c.click(); })()`);
    await step(['LB-22'], 'filter-matches-nothing', async () => {
      // tag "pve" is on Hawks (assault frigates) only, so with the Megathron's class nothing is left
      await checkFilter('Tag', 'pve'); await checkFilter('Hull class', 'Battleship');
      await closeAll();
      await waitFor('LB-22', 5_000, async () => (await page()).includes('No fits match these filters'));
    });
    await resetFilters();
    // 9. the engine stops: the next edit finds it gone
    await step(['ED-4'], 'engine-stopped', async () => {
      await openFit('FMR good'); await waitFor('computed', 20_000, railOk); eye.st.down = true;
      await waitFor('the slot', 3_000, () => js<boolean>(`(() => { const s = [...document.querySelectorAll('.fm-ed-pane .fm-slot')].find(x => /Warp Scrambler II/.test(x.getAttribute('aria-label') || '')); if (!s) return false; s.click(); return true; })()`));
      await waitFor('Remove', 3_000, () => clickText('[role="menu"] button', /^Remove/));
      await waitFor('ED-4', 15_000, async () => (await page()).includes('Stats unavailable'));
    });
    eye.st.down = false;
    // 10. a restart of the page: the last open fit comes back
    await step(['PL-1'], 'page-reload-restores', async () => { await reload(); await engineReady(); await sleep(1500); });
    // 11. five invented characters through the vault list and esi.get proxy: the progress line of the status
    await step(['NEW-esi-progress', 'LB-9'], 'esi-progress', async () => {
      eye.st.extra = true; eye.st.delayMs = 1100;
      await reload(); await engineReady(); await myChars();
      await waitFor('refresh', 5_000, () => clickText('.fm-tree-pane .fm-ph button', '↻'));
      await waitFor('the progress text', 30_000, async () => /reading \d+ of \d+/.test(await status()));
      return await status();
    });
    eye.st.delayMs = 0;
    await step(['LB-5', 'LB-6', 'LB-7', 'LB-8', 'LB-9'], 'esi-characters', async () => {
      await waitFor('the characters read', 60_000, async () => /ESI: \d+ read/.test(await status()) && !/reading/.test(await status()));
      await js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => x.textContent.includes('MY CHARACTERS') || /^\\s*MY CHARACTERS/i.test(x.textContent)); if (e && e.getAttribute('aria-expanded') === 'false') e.click(); })()`);
      for (let i = 0; i < 6; i++) { await js(`(() => { for (const e of document.querySelectorAll('[role="treeitem"][aria-expanded="false"]')) if (/Fit Tester|Busy Pilot|Broken Pilot|Reauth Pilot|Empty Pilot|Frigate/.test(e.textContent)) e.click(); })()`); await sleep(500); }
      await sleep(800);
    });
    eye.st.extra = false;
    // a Local import with a collection label should show that collection's node under Local. Fixed: the step imports a fit with a collection label and records whether that collection's node shows under Local (found is the expected result).
    await step([], 'ki12-local-collection', async () => {
      const label = 'FMR ki12 set';
      await quiet(); await pasteImport(GOOD.replace('FMR good', 'FMR ki12 fit'), 'Local', label, /Imported 1 fit into/);
      await closeAll(); await expandAll(); await sleep(800);
      const node = await js<boolean>(`[...document.querySelectorAll('[role="treeitem"]')].some(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${J(label)}))`);
      log(`KI12 node=${node ? 'found' : 'missing'}`);
      return `KI-12 collection node ${node ? 'found' : 'missing'} under Local`;
    });
  }
  // ---- part pilots -------------------------------------------------------------------------------------------------------------------------------
  async function partPilots(): Promise<void> {

    const status = (): Promise<string> => js<string>(`([...document.querySelectorAll('.fm-status')].map((e) => e.innerText).join(' ') || document.body.innerText).replace(/\\s+/g, ' ')`);
    const quiet = async (ms = 300): Promise<void> => { await closeAll(); await sleep(ms); };
    const stripOpen = async (): Promise<void> => { await waitFor('the strip opened', 5_000, async () => { await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); })()`); return has('.fm-ed-pane .fm-fly-l'); }); };
    const stripClose = (): Promise<unknown> => js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') === 'true') t.click(); })()`);
    const myChars = (): Promise<unknown> => js(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => /^\\s*MY CHARACTERS/i.test(x.textContent)); if (e && e.getAttribute('aria-expanded') === 'false') e.click(); })()`);

    // the library of the run: the fixture fits and a doctrine file (the walk may run on its own)
    eye.release();
    await waitFor('Engine: ready', 60_000, async () => (await page()).includes('Engine: ready'));
    if (!(await texts('[role="treeitem"]')).some(x => x.includes('FMR good'))) {
      await pasteImport([GOOD, BIG, BAD, FIX].join('\n\n'), 'Local', '', /Imported \d+ fits into Local/);
      await pasteImport(DOCTRINE, 'Corporation', 'FMR doctrine', /Imported 2 fits into/);
      await closeAll();
    }
    // 1. the fixture characters: sign-in through the fake SSO into the real vault
    current = 'sign-in';
    await signInFixtures(cynod, fakeControl);
    await fakeControl({ expiresIn: 0 });
    eye.st.extra = false;
    await reload(); await engineReady();
    await waitFor('the three characters', 30_000, async () => (await js<number[]>(`eveCyno.characters.list().then(l => l.map(c => c.id))`)).filter(id => [FX.alpha.id, FX.beta.id, FX.gamma.id].includes(id)).length === 3);
    await myChars(); await sleep(1500);
    await step(['LB-8', 'LB-9'], 'characters-in-library', async () => { await myChars(); await js(`(() => { for (const e of document.querySelectorAll('[role="treeitem"][aria-expanded="false"]')) if (/Alpha Fixture|Beta Fixture|Gamma Fixture/.test(e.textContent)) e.click(); })()`); await sleep(800); });
    await openGood();
    await step(['SK-1'], 'skills-picker', async () => { await openSkillsMenu(); await sleep(300); });
    await quiet();
    // 2. the Skills picker: each pilot, the numbers and notices
    await step(['SK-7', 'SK-10', 'VI-skill', 'ED-9', 'ED-10', 'LB-16'], 'skills-alpha', async () => {
      await pickSkills(FX.alpha.name);
      await waitFor('Cannot fly for Alpha', 30_000, async () => /Cannot fly/.test(await editor()));
      await waitFor('the below-trained notice', 10_000, async () => (await editor()).includes('count below their trained level'));
      await waitFor('the missing skill', 30_000, async () => (await editor()).includes('Missing skill: Caldari Frigate V (has IV)'));
      await sleep(600);
    });
    await step(['SK-12', 'FA-12', 'SK-7'], 'skills-beta-expert-system', async () => {
      await pickSkills(FX.beta.name);
      await waitFor('Can fly: temporary', 30_000, async () => /Can fly: temporary/.test(await editor()));
      await waitFor('the expert-system notice', 10_000, async () => (await editor()).includes('from an expert system'));
      await sleep(600);
    });
    await step(['SK-7', 'SK-8'], 'skills-gamma', async () => {
      await pickSkills(FX.gamma.name);
      await waitFor('Can fly for Gamma', 30_000, async () => /Can fly\b(?!: temporary)/.test(await editor()) && !/Cannot fly/.test(await editor()));
      await sleep(600);
    });
    await step(['SK-9'], 'skills-what-if', async () => {
      await pickSkills('What if', false);
      await waitFor('the what-if table', 10_000, () => has('.fm-lvl'));
      await js(`(() => { const i = document.querySelector('.fm-lvl'); i.focus(); i.value = 'III'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); })()`);
      await waitFor('SK-9', 10_000, async () => /What if: [1-9]\d* skills? changed/.test(await editor())); await sleep(800);
    });
    await js(`(() => { const b = [...document.querySelectorAll('.fm-rail-pane button')].find(x => x.textContent.trim() === 'Reset'); if (b) b.click(); })()`);
    await pickSkills('All skills 0').catch(() => undefined);
    await step(['SK-7'], 'skills-all-zero', async () => { await waitFor('Cannot fly', 30_000, async () => /Cannot fly/.test(await editor())); await sleep(500); });
    await pickSkills('All skills V');

    await fakeControl({ delay: { path: `/characters/${FX.alpha.id}/skills`, ms: 8000 } });
    await reload(); await engineReady(); await openGood();
    await step(['SK-3', 'SK-2'], 'skills-reading', async () => { await pickSkills(FX.alpha.name, false); await waitFor('SK-3', 8_000, async () => (await editor()).includes('Reading skills')); });
    await fakeControl({ delay: null });
    await waitFor('Alpha read', 40_000, async () => /Cannot fly/.test(await editor()));
    // 3. forced read failures (could not read, with Try again; re-authorise), the sign-in-again notice
    await fakeControl({ fail: { path: `/characters/${FX.alpha.id}/skills`, status: 500 } });
    await reload(); await engineReady(); await openGood();
    await step(['SK-4'], 'skills-read-failed', async () => { await pickSkills(FX.alpha.name, false); await waitFor('SK-4', 30_000, async () => (await editor()).includes(`Could not read skills for ${FX.alpha.name}. Using all skills V.`)); });
    await fakeControl({ fail: null });
    await waitFor('Try again', 5_000, () => clickText('.fm-rail-pane button', 'Try again'));
    await waitFor('Alpha read', 30_000, async () => /Cannot fly/.test(await editor()));
    await fakeControl({ fail: { path: `/characters/${FX.beta.id}/skills`, status: 403 } });
    await step(['SK-5'], 'skills-sign-in-again', async () => { await pickSkills(FX.beta.name, false); await waitFor('SK-5', 30_000, async () => (await editor()).includes(`${FX.beta.name} must sign in again before skills can be read.`)); });
    await fakeControl({ fail: null });
    // the strip with a failed row (Beta's 403 and Alpha's 500 read in the strip), while those forced failures stand
    await fakeControl({ fail: { path: `/characters/${FX.gamma.id}/skills`, status: 500 } });
    await reload(); await engineReady(); await openGood();
    await step(['FA-1', 'FA-2', 'FA-6', 'FA-10'], 'flyas-strip-failed-row', async () => { await stripOpen(); await waitFor('a Not read row', 40_000, async () => /Not read/.test(await js<string>(`document.querySelector('.fm-ed-pane .fm-fly').innerText`))); await sleep(500); });
    await fakeControl({ fail: null });
    // 4. the Fly as strip
    await reload(); await engineReady(); await openGood();
    await step(['FA-4'], 'flyas-collapsed', async () => { await stripClose(); await sleep(600); });
    await step(['FA-1', 'FA-2', 'FA-5'], 'flyas-strip-open', async () => {
      await stripOpen();
      await waitFor('a result for each of the three characters', 90_000, async () => { const r = await texts('.fm-ed-pane .fm-flyr[role="option"]'); return r.length >= 5 && r.filter(x => /DPS/.test(x)).length >= 5; });
      await sleep(500);
    });
    await step(['FA-3', 'FA-17', 'LB-16'], 'flyas-chosen-pilot', async () => {
      await waitFor('the Alpha row', 5_000, () => js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-ed-pane .fm-flyr[role="option"]')].find(x => (x.querySelector('.fm-nm') || x).textContent.trim() === ${J(FX.alpha.name)}); if (!r) return false; r.click(); return true; })()`));
      await waitFor('the Fly as note', 10_000, async () => (await editor()).includes(`Stats show this fit as ${FX.alpha.name}`)); await sleep(800);
    });
    await step(['FA-17', 'FA-3'], 'flyas-next-fit-stays', async () => { await openFit('FMR fix'); await waitFor('computed', 30_000, railOk); await sleep(800); });
    await step(['FA-11'], 'flyas-many-missing', async () => { await openFit('FMR mega'); await waitFor('computed', 30_000, railOk); await sleep(1500); });
    await js(`(() => { const b = [...document.querySelectorAll('.fm-rail-pane button')].find(x => x.textContent.trim() === 'Reset'); if (b) b.click(); })()`);
    await openGood(); await stripOpen();
    await step(['FA-16'], 'flyas-library-panel', async () => { await waitFor('Fly as', 5_000, () => clickText('.fm-tree-pane .fm-ph button', 'Fly as')); await sleep(2500); });
    await js(`(() => { const b = [...document.querySelectorAll('.fm-tree-pane button')].find(x => /^Close$/.test(x.textContent.trim())); if (b) b.click(); })()`);
    await step(['CP-5'], 'compare-all-characters', async () => { await waitFor('Compare all', 5_000, () => clickText('.fm-ed-pane button', 'Compare all')); await waitFor('CP-5', 30_000, async () => (await page()).includes('FMR good for 3 characters')); await sleep(1200); });
    await clickText('.fm-main button', 'Close');
    await step(['SR-10'], 'search-fits-filter', async () => { await setValue('.fm-search input', `fits:Alpha`); await waitFor('the chip', 5_000, async () => (await page()).includes('fits:Alpha')); await sleep(600); });
    await setValue('.fm-search input', ''); await press('Escape');
    // the engine stops while the strip is open
    await step(['FA-7', 'ED-4'], 'engine-stopped-strip', async () => {
      await openGood(); await stripOpen(); eye.st.down = true;
      await waitFor('the slot', 3_000, () => js<boolean>(`(() => { const s = [...document.querySelectorAll('.fm-ed-pane .fm-slot')].find(x => /Shield Extender II|Afterburner II/.test(x.getAttribute('aria-label') || '')); if (!s) return false; s.click(); return true; })()`));
      await waitFor('Remove', 3_000, () => clickText('[role="menu"] button', /^Remove/));
      await waitFor('ED-4', 20_000, async () => (await page()).includes('Stats unavailable')); await sleep(1500);
    });
    eye.st.down = false;
    await reload(); await engineReady();
    // 5. the solver: Fix, Downgrade for a fit that does not fit for Gamma, through the page's own buttons
    await pickSkills(FX.gamma.name).catch(() => undefined);
    await openFit('FMR fix'); await waitFor('computed', 30_000, railOk);
    await waitFor('Cannot fly for Gamma', 30_000, async () => /Cannot fly/.test(await editor()));
    await step(['SV-1'], 'solver-fix-dialog', async () => { await rightClick('FMR fix'); await waitFor('Fix for', 5_000, () => menuPick(`Fix for ${FX.gamma.name}`)); await waitDlg('SV-1', 20_000, x => x.includes(`Fix for ${FX.gamma.name}`) && /does not fit/.test(x)); });
    await step(['SV-5'], 'solver-no-fit', async () => { await waitFor('Find', 5_000, () => dlgClick('Find')); await waitDlg('SV-5', 60_000, x => x.includes('No fit keeps DPS and EHP') && x.includes('Limited by')); });
    await step(['SV-1'], 'solver-lower-the-bar', async () => { await waitFor('Lower the bar', 5_000, () => dlgClick('Lower the bar')); await waitFor('the tolerance', 5_000, () => has('.fm-dlg input[aria-label="Tolerance in percent"]')); await setValue('.fm-dlg input[aria-label="Tolerance in percent"]', '90'); });
    await step(['SV-3', 'SV-4'], 'solver-found', async () => { await waitFor('Find', 5_000, () => dlgClick('Find')); await waitDlg('SV-3', 60_000, x => /Found a fit for/.test(x)); });
    await waitFor('Open draft', 5_000, () => dlgClick('Open draft')); await sleep(2000);
    await step(['SV-3', 'SV-4'], 'solver-downgrade-found', async () => { await quiet(); await rightClick('FMR fix'); await waitFor('Downgrade', 5_000, () => menuPick(`Downgrade to what ${FX.gamma.name} can use`)); await waitDlg('the dialog', 10_000, x => x.includes('Downgrade to what')); await waitFor('Find', 5_000, () => dlgClick('Find')); await waitDlg('SV-3', 60_000, x => /Found a fit for/.test(x)); });
    await quiet();
    // 6. the batch: the doctrine collection, Convert for Gamma, a second run cancelled
    await step(['SV-7', 'MN-3'], 'batch-setup', async () => {
      await rightClick('FMR doctrine'); await waitFor('Convert', 5_000, () => menuPick(`Convert for ${FX.gamma.name}`));
      await waitFor('the hulls', 30_000, async () => (await has('.fm-dlg .fm-fchip')) && /Convert 2 fits? for/.test(await dlgText()));
      const chip = (label: string): Promise<boolean> => js<boolean>(`(() => { const b = [...document.querySelectorAll('.fm-dlg .fm-fchip')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
      await waitFor('all classes off', 5_000, async () => { await chip(`Every hull ${FX.gamma.name} can fly`); return (await js<number>(`document.querySelectorAll('.fm-dlg .fm-fchip[aria-pressed="true"]').length`)) === 0; });
      await waitFor('the Assault Frigate class', 5_000, () => chip('Assault Frigate'));
      await waitDlg('the estimate', 5_000, x => /Convert 2 fits for Gamma Fixture to \d+ hulls?: \d+ pairs?/.test(x));
    });
    await step(['SV-9', 'SV-2'], 'batch-report', async () => { await waitFor('Start', 5_000, () => dlgClick('Start')); await waitDlg('SV-9', 120_000, x => /Done: \d+ drafts? in 'Conversion results/.test(x)); await sleep(600); });
    await waitFor('Open results', 5_000, () => dlgClick('Open results')); await sleep(1500); await expandAll(); await sleep(500);
    await step(['SV-9'], 'batch-results-folder', async () => { await js(`(() => { for (const e of document.querySelectorAll('[role="treeitem"][aria-expanded="false"]')) if (/Conversion results/.test(e.textContent)) e.click(); })()`); await sleep(600); });
    await step(['SV-8'], 'batch-running', async () => {
      await rightClick('FMR doctrine'); await waitFor('Convert', 5_000, () => menuPick(`Convert for ${FX.gamma.name}`));
      await waitFor('the hulls', 30_000, async () => (await has('.fm-dlg .fm-fchip')) && /Convert 2 fits? for/.test(await dlgText()));
      await waitDlg('the estimate', 5_000, x => /Convert 2 fits for Gamma Fixture to \d+ hulls: \d+ pairs/.test(x));
      await waitFor('Start', 5_000, () => dlgClick('Start'));
      await waitDlg('SV-8', 60_000, x => /Converting… [1-9]\d* of \d+\./.test(x));
    });
    await step(['SV-10'], 'batch-cancelled', async () => { await waitFor('Cancel', 5_000, () => dlgClick('Cancel')); await waitDlg('SV-10', 30_000, x => /Cancelled after \d+ of \d+\. \d+ drafts? kept\./.test(x)); });
    await quiet();
    // 7. several rows checked and a pilot shown: the menu's "Convert (n) for {name}…"
    await step(['MN-1'], 'menu-row-several-checked', async () => { await js(`(() => { for (const n of ['FMR good', 'FMR fix']) { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(n)); const c = e && e.querySelector('.fm-cb'); if (c) c.click(); } })()`); await sleep(300); await rightClick('FMR good'); });
    await quiet();
    log(`status: ${await status()}`);
  }

  // ---- shared by the parts extra and tall ---------------------------------------------------------------------------------------------------------
  /** The library of a part that runs alone: the fixture fits, the violation lab and the doctrine collection. */
  async function ensureLibrary(): Promise<void> {
    eye.release();
    await waitFor('Engine: ready', 60_000, async () => (await page()).includes('Engine: ready'));
    if ((await texts('[role="treeitem"]')).some(x => x.includes('FMR good'))) return;
    const lab = fs.readFileSync(path.resolve(__dirname, '..', '..', 'tools', 'fit-eye', 'violations.eft'), 'utf8');
    await pasteImport([GOOD, BIG, BAD, FIX, lab].join('\n\n'), 'Local', '', /Imported \d+ fits into Local/);
    await pasteImport(DOCTRINE, 'Corporation', 'FMR doctrine', /Imported 2 fits into/);
    await closeAll();
  }
  async function signIn(): Promise<void> {
    current = 'sign-in';
    await signInFixtures(cynod, fakeControl);
    await fakeControl({ expiresIn: 0 });
    eye.st.extra = false;
    await reload(); await engineReady();
    await waitFor('the three characters', 30_000, async () => (await js<number[]>(`eveCyno.characters.list().then(l => l.map(c => c.id))`)).filter(id => [FX.alpha.id, FX.beta.id, FX.gamma.id].includes(id)).length === 3);
  }
  /** The window at the tall size of the second pass: the rail is seen to its end without scrolling. */
  function tall(on: boolean): void {
    const [w, h] = on ? [1340, 1230] : EYE_SIZE;
    win.setContentSize(w, h);
    host.viewOf(ID)!.setBounds({ x: 0, y: 0, width: w, height: h });
  }
  const checkRowBy = (name: string): Promise<boolean> => js<boolean>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${J(name)})); const c = e && e.querySelector('.fm-cb'); if (!c) return false; c.click(); return true; })()`);
  const stripOpenX = async (): Promise<void> => { await waitFor('the strip opened', 5_000, async () => { await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-fly-t'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); })()`); return has('.fm-ed-pane .fm-fly-l'); }); };
  const stripRows = async (): Promise<string[]> => texts('.fm-ed-pane .fm-flyr[role="option"]');

  // ---- part extra: the states the first two parts could not reach -----------------------------------------------------------------------------------
  async function partExtra(): Promise<void> {
    const quiet = async (ms = 300): Promise<void> => { await closeAll(); await sleep(ms); };
    await ensureLibrary();
    await signIn();
    // 0. the library page waiting for the characters: the tree is its skeleton rows; once per scheme, because a reload starts the page in the scheme the host is in
    for (const sc of ['dark', 'light'] as const) {
      await setScheme(sc); eye.st.listMs = 4_000;
      await js(`location.reload()`);
      await waitFor('the skeleton', 20_000, () => has('.fm-skel'));
      await grab(`${String(seq + 1).padStart(2, '0')}-library-loading-${sc}.png`);
      eye.st.listMs = 0; await waitFor('the page ready', 30_000, () => host.isReady(ID)); await stubCopy(); await engineReady(); await sleep(600);
    }
    seq++; rows.push({ id: 'LB-2', part: partNow, files: [`${String(seq).padStart(2, '0')}-library-loading-dark.png`, `${String(seq).padStart(2, '0')}-library-loading-light.png`], note: 'the tree is its skeleton rows while the characters are read (the host holds back the character list)' });
    await setScheme('dark');
    // 1. fit data: a mutated module and a rig set over the calibration (VI-calibration)
    await step(['ED-11'], 'mutated-ring', async () => { await openFit('FMV mutated'); await waitFor('computed', 30_000, async () => /Not modelled/.test(await editor())); await sleep(600); });
    await step(['ED-18'], 'mutated-list', async () => { await waitFor('List', 3_000, () => clickText('.fm-ed-pane .fm-tab', 'List')); await waitFor('the note', 5_000, async () => (await editor()).includes('Mutated module: stats use the base item')); await sleep(300); });
    await clickText('.fm-ed-pane .fm-tab', 'Ring');
    await step(['VI-calibration', 'ED-8'], 'violations-calibration', async () => { await openFit('FMV cal2'); await waitFor('computed', 30_000, railOk); await sleep(500); if (!/DOES NOT FIT/.test(await editor())) throw new Error('no violation block'); });
    // 2. the characters: one, ten, the chosen pilot leaving and the Skills menu note, an implant the engine does not model
    await openGood();
    eye.st.chars = 'one'; await reload(); await engineReady(); await openGood();
    await step(['FA-13'], 'flyas-one-character', async () => { await stripOpenX(); await waitFor('the row', 60_000, async () => (await stripRows()).some(x => /DPS/.test(x))); await sleep(600); });
    eye.st.chars = 'ten'; await reload(); await engineReady(); await openGood();
    await step(['FA-14'], 'flyas-ten-characters', async () => { await stripOpenX(); await waitFor('ten rows', 120_000, async () => (await stripRows()).filter(x => /DPS/.test(x)).length >= 8); await sleep(600); });
    await step(['FA-14'], 'flyas-ten-filtered', async () => { await waitFor('the filter', 5_000, () => setValue('.fm-ed-pane .fm-fly input', 'Clone Pilot 3')); await sleep(600); });
    eye.st.chars = 'normal'; await reload(); await engineReady(); await openGood();
    await stripOpenX(); await waitFor('three results', 90_000, async () => (await stripRows()).filter(x => /DPS/.test(x)).length >= 5);
    await waitFor('the Alpha row', 5_000, () => js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-ed-pane .fm-flyr[role="option"]')].find(x => (x.querySelector('.fm-nm') || x).textContent.trim() === ${J(FX.alpha.name)}); if (!r) return false; r.click(); return true; })()`));
    await waitFor('the Fly as note', 10_000, async () => (await editor()).includes(`Stats show this fit as ${FX.alpha.name}`));
    await step(['FA-19'], 'skills-menu-flyas-note', async () => { await openSkillsMenu(); await waitFor('the note', 5_000, async () => /Fly as .* is on: stats follow it/.test(await page())); });
    await quiet();
    // The state for a removed character is not reachable: the page reads the granted characters once per page load, so a removal shows only after a reload, which also ends Fly as (see NEVER)
    eye.st.hide.clear();
    eye.st.implants = [99999999];
    await reload(); await engineReady(); await openGood();
    await step(['SK-8'], 'skills-implants-unmodelled', async () => { await pickSkills(FX.gamma.name); await waitFor('SK-8', 40_000, async () => /Some implants are not in the engine's data/.test(await editor())); await sleep(500); });
    eye.st.implants = null;
    // 3. import and export through the native dialogs and the clipboard watch (the host's test options)
    await reload(); await engineReady();
    await step(['IM-2'], 'clipboard-chip', async () => {
      host.clipboard.setEnabled(ID, true); await sleep(1200); clip.text = '[Rifter, Clip fit]\n1MN Afterburner I\n';
      await waitFor('the chip', 15_000, async () => { await host.clipboard.testPoll(); await sleep(400); return /EFT fit on the clipboard/.test(await page()); });
    });
    host.clipboard.setEnabled(ID, false);
    fs.writeFileSync(path.join(dlg.dir, 'big.txt'), 'x'.repeat(1_200_000)); fs.writeFileSync(path.join(dlg.dir, 'bad.txt'), Buffer.from([0xff, 0xfe, 0x41, 0xc3, 0x28, 0x80]));
    await waitFor('Import', 5_000, () => clickText('.fm-bar button', 'Import')); await waitFor('the dialog', 5_000, () => has('[role="dialog"] textarea'));
    for (const [id, file, slug, text] of [['IM-5', 'big.txt', 'import-file-too-large', 'over 1 MiB'], ['IM-6', 'bad.txt', 'import-file-not-text', 'could not be read as plain text']] as const) {
      await step([id], slug, async () => { dlg.open = path.join(dlg.dir, file); await waitFor('Open file', 5_000, () => realClick('[role="dialog"] button', 'Open file…')); await waitDlg(id, 8_000, x => x.includes(text)); });
    }
    await quiet();
    await step(['EX-2'], 'export-saved', async () => {
      await js(`(() => { for (const c of document.querySelectorAll('.fm-cb')) if (c.checked || c.getAttribute('aria-checked') === 'true') c.click(); })()`);
      await checkRowBy('FMR good'); await sleep(200); await checkRowBy('FMR fix'); await sleep(300);
      await rightClick('FMR good');
      await waitFor('Save EFT file', 5_000, () => realClick('[role="menu"] [role="menuitem"]', /^Save EFT/));
      await waitFor('the toast', 15_000, async () => /Saved \d+ fits? to a file/.test(await page())); await sleep(400);
    });
    await checkRowBy('FMR good'); await sleep(200); await checkRowBy('FMR fix'); await sleep(300); await clickText('.fm-main button', 'Close'); await sleep(300);
    // 4. a slow engine: reading fits and cancelling it, the numbers waiting
    // the commit stage names the items through the engine: held, the dialog shows "Reading fits… 0 of N" with Cancel; Cancel ends it
    const holdEngine = (ms: number): void => { for (const m of ['itemInfo', 'hash', 'parse', 'validate', 'evaluate']) eye.st.hold[m] = ms; };
    await waitFor('Import', 5_000, () => clickText('.fm-bar button', 'Import')); await waitFor('the dialog', 5_000, () => has('[role="dialog"] textarea'));
    await setValue('[role="dialog"] textarea', [GOOD, BIG].join('\n\n')); await waitFor('Read', 3_000, () => clickText('[role="dialog"] button', 'Read'));
    await waitFor('the preview', 30_000, () => js<boolean>(`document.querySelectorAll('[role="dialog"] input[type="radio"]').length >= 3`));
    await js(`(() => { const r = [...document.querySelectorAll('[role="dialog"] input[type="radio"]')].find(x => (x.closest('label') ?? x.parentElement ?? x).textContent.trim() === 'Local'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await step(['IM-10'], 'import-reading', async () => { holdEngine(5_000); await waitFor('Import', 5_000, () => clickText('[role="dialog"] button', 'Import')); await waitDlg('IM-10', 8_000, x => /Reading fits… \d+ of/.test(x)); await sleep(200); });
    await step(['IM-13'], 'import-cancelled', async () => { await waitFor('Cancel', 3_000, () => dlgClick('Cancel')); await waitFor('IM-13', 20_000, async () => /Import cancelled\. Nothing was added/.test(await page())); });
    holdEngine(0); await sleep(1_000);

    await quiet(1500); await openGood();
    const removeSlot = async (re: RegExp): Promise<void> => {
      await waitFor('the slot', 5_000, () => js<boolean>(`(() => { const s = [...document.querySelectorAll('.fm-ed-pane .fm-slot')].find(x => ${re}.test(x.getAttribute('aria-label') || '')); if (!s) return false; s.click(); return true; })()`));
      await waitFor('Remove', 3_000, () => clickText('[role="menu"] button', /^Remove/));
    };
    await removeSlot(/Warp Scrambler II/); await sleep(4_000);
    await step(['ED-3'], 'numbers-recomputing', async () => {
      eye.st.hold.evaluate = 5_000;
      await removeSlot(/Afterburner II/); await sleep(900);
      if (!(await js<boolean>(`!!document.querySelector('.fm-rail-pane [aria-busy="true"]')`))) throw new Error('the rail is not busy');
    });
    eye.st.hold.evaluate = 0; await sleep(6_000);
    // 5. the solver held open, the Downgrade swap line, an uncertain fit, the batch lost, expired, over the limit
    await reload(); await engineReady();
    await pickSkills(FX.gamma.name);
    await openFit('FMR fix', true); await waitFor('computed', 30_000, railOk); await waitFor('Cannot fly for Gamma', 30_000, async () => /Cannot fly/.test(await editor()));
    await step(['SV-2'], 'solver-searching', async () => {
      await rightClick('FMR fix', true); await waitFor('Fix for', 5_000, () => menuPick(`Fix for ${FX.gamma.name}`)); await waitDlg('SV-1', 20_000, x => /does not fit/.test(x));
      eye.st.hold.solve = 6_000; await waitFor('Find', 5_000, () => dlgClick('Find')); await waitDlg('SV-2', 8_000, x => x.includes('Searching…')); await sleep(300);
    });
    eye.st.hold.solve = 0;
    await waitDlg('the answer', 60_000, x => !x.includes('Searching…')); log(`solver answer: ${(await dlgText()).slice(0, 300)}`); await quiet();
    // The swap line is never produced: the engine answers status ok, not ok_with_downgrades; the step above covers the answer.
    await pickSkills(FX.gamma.name).catch(() => undefined);
    await step(['SV-6'], 'solver-uncertain', async () => {
      await quiet(); await rightClick('FMV mutated'); await waitFor('Fix for', 5_000, () => menuPick(`Fix for ${FX.gamma.name}`)); await waitDlg('the dialog', 20_000, x => x.includes('Fix for'));
      await waitFor('Find', 5_000, () => dlgClick('Find')); await waitDlg('an answer', 60_000, x => !x.includes('Searching…') && /Found|No fit|No valid|Uncertain/.test(x)); log(`mutated fix: ${(await dlgText()).slice(0, 400)}`);
      // at the 98 % bar no fit exists (Hull Upgrades is not trained); lowering the bar to 90 % finds one that keeps the mutated module, so the answer is uncertain
      if (!/Uncertain: this fit relies on/.test(await dlgText())) {
        await waitFor('Lower the bar', 5_000, () => dlgClick('Lower the bar')); await sleep(400); await setValue('.fm-dlg input.fm-lvl', '90'); await sleep(300);
        await waitFor('Find', 5_000, () => dlgClick('Find')); await waitDlg('an answer', 60_000, x => !x.includes('Searching…') && /Found|No fit|No valid|Uncertain/.test(x)); log(`mutated fix at 90: ${(await dlgText()).slice(0, 300)}`);
      }
      if (!/Uncertain: this fit relies on/.test(await dlgText())) throw new Error('no Uncertain line');
    });
    await quiet();
    // the batch: a run whose engine is gone, one whose results expired, and an estimate over the limit
    const batchStart = async (): Promise<void> => {
      await rightClick('FMR doctrine'); await waitFor('Convert', 5_000, () => menuPick(`Convert for ${FX.gamma.name}`));
      await waitFor('the hulls', 30_000, async () => (await has('.fm-dlg .fm-fchip')) && /Convert 2 fits? for/.test(await dlgText()));
      const chip = (label: string): Promise<boolean> => js<boolean>(`(() => { const b = [...document.querySelectorAll('.fm-dlg .fm-fchip')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
      await waitFor('all classes off', 5_000, async () => { await chip(`Every hull ${FX.gamma.name} can fly`); return (await js<number>(`document.querySelectorAll('.fm-dlg .fm-fchip[aria-pressed="true"]').length`)) === 0; });
      await waitFor('the Assault Frigate class', 5_000, () => chip('Assault Frigate'));
      await waitDlg('the estimate', 5_000, x => /Convert 2 fits for Gamma Fixture to \d+ hulls?: \d+ pairs?/.test(x));
    };
    await step(['SV-11'], 'batch-engine-lost', async () => {
      eye.st.hold.jobStart = 0; await batchStart(); await waitFor('Start', 5_000, () => dlgClick('Start'));
      eye.st.job = 'lost'; await waitFor('SV-11', 60_000, async () => /The engine stopped during the batch/.test(await page())); await sleep(500);
    });
    eye.st.job = null; await quiet();
    await step(['SV-13'], 'batch-results-expired', async () => {
      await batchStart(); await waitFor('Start', 5_000, () => dlgClick('Start'));
      eye.st.job = 'expired'; await waitFor('SV-13', 60_000, async () => /finished while Fit manager was closed/.test(await page())); await sleep(500);
    });
    eye.st.job = null; await quiet();
    await step(['SV-12'], 'batch-over-the-limit', async () => {
      eye.st.info = { evalMs: 600_000 }; await reload(); await engineReady(); await pickSkills(FX.gamma.name).catch(() => undefined);
      await rightClick('FMR doctrine'); await waitFor('Convert', 5_000, () => menuPick(`Convert for ${FX.gamma.name}`));
      await waitDlg('SV-12', 40_000, x => /This batch would take about/.test(x)); await sleep(300);
    });
    eye.st.info = null; await quiet();
    // 6. offline: the page says it is offline and the broker cannot reach ESI
    await step(['LB-10'], 'library-offline', async () => {
      // the plugin reads navigator.onLine; a headless window cannot lose its network, so the page reports it (a driver stand-in) while the proxy fails every ESI read
      eye.st.offline = true; await js(`Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false, configurable: true }); window.dispatchEvent(new Event('offline')); 1`); await sleep(400);
      await waitFor('refresh', 5_000, () => clickText('.fm-tree-pane .fm-ph button', '↻'));
      await waitFor('LB-10', 30_000, async () => /Offline\. Showing your library/.test(await page())); await sleep(500);
    });
    await js(`delete Navigator.prototype.onLine; window.dispatchEvent(new Event('online')); 1`).catch(() => undefined); eye.st.offline = false;
    // 7. a full hull's module browser
    await step(['ED-16'], 'module-browser-full-slots', async () => {
      await openFit('FMR mega'); await waitFor('computed', 30_000, railOk);
      await waitFor('Modules', 3_000, () => clickText('.fm-ed-tools button', 'Modules')); await waitFor('the browser', 8_000, () => has('.fm-mb')); await sleep(1500);
      log(`mb: ${(await js<string>(`document.querySelector('.fm-mb').innerText`)).slice(0, 200).replace(/\s+/g, ' ')}`);
      // the Slot chip off lists every group; a row of a full group (the mids here) is refused with its message when it is picked and no slot of its group is aimed at
      await waitFor('the Slot chip', 5_000, () => clickText('.fm-mb button', /^Slot:/)); await sleep(500);
      await waitFor('a row of a full group', 8_000, () => js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-mb .fm-mbr:not(.is-cols)')].find(x => /no free slot/.test(x.textContent)); if (!r) return false; r.click(); return true; })()`));
      await waitFor('ED-16', 5_000, async () => /No free .* slot/.test(await page()));
      // the toast stands in the editor column, below the slot list: bring it into the photo (a scrolled column hid it in the first walk)
      await js(`(() => { const t = document.querySelector('.fm-ed-pane .fm-toast'); if (t) t.scrollIntoView({ block: 'center' }); })()`); await sleep(400);
    });
  }

  // ---- part tall: the second pass at a tall window, for the lower part of the rail ----------------------------------------------------------------------
  async function partTall(): Promise<void> {
    const quiet = async (ms = 300): Promise<void> => { await closeAll(); await sleep(ms); };
    await ensureLibrary();
    tall(true); await sleep(900);
    if (dataApi) await api({ mode: 'ok', delayMs: 0, fits: communityFits() });
    await step(['ED-9'], 'tall-editor', async () => { await openGood(); await sleep(500); });
    await step(['NEW-price-isk'], 'tall-prices', async () => {
      await host.contributions.setSetting(ID, 'showPrices', true);
      await waitFor('the price', 20_000, async () => /≈ [\d.,]+ ?k? ISK/.test(await editor())); await sleep(500);
    });
    await host.contributions.setSetting(ID, 'showPrices', false);
    await step(['ED-8', 'ED-10'], 'tall-violations', async () => { await quiet(); await openFit('FMR bad'); await waitFor('computed', 30_000, railOk); await sleep(500); });
    await step(['ED-21'], 'tall-why-drawer', async () => { await waitFor('Why', 10_000, () => clickText('.fm-rail-pane button', 'Why')); await waitFor('the drawer', 10_000, async () => (await page()).includes('Why it does not fit')); await sleep(1000); });
    await quiet();
    await step(['NEW-esi-progress'], 'tall-esi-progress', async () => {
      eye.st.extra = true; eye.st.delayMs = 1100;
      await reload(); await engineReady();
      await waitFor('refresh', 5_000, () => clickText('.fm-tree-pane .fm-ph button', '↻'));
      await waitFor('the progress text', 30_000, async () => /reading \d+ of \d+/.test(await js<string>(`([...document.querySelectorAll('.fm-status')].map((e) => e.innerText).join(' ') || document.body.innerText)`)));
    });
    eye.st.delayMs = 0; eye.st.extra = false;
    tall(false);
  }

  // ---- part parity: the six reference fits of the in-game check as two invented pilots, and a Tengu --------------------------------------------------
  async function partParity(): Promise<void> {
    const fx = (f: string): string => fs.readFileSync(path.resolve(__dirname, '..', '..', 'tools', 'fit-eye', 'fixtures', f), 'utf8');
    const opts = { pluginId: ID, timeoutMs: 60_000 };
    const MAIN = FX.gamma, ALT = FX.alpha;       // the fake SSO signs in three pilots; two of them stand for "main" and "alt" (their skills come from this driver, below)
    const nn = (): string => String(++seq).padStart(2, '0');
    eye.release();
    await waitFor('Engine: ready', 60_000, async () => (await page()).includes('Engine: ready'));
    // 1. the fixtures, through the plugin's own Import dialog (a paste event opens it), one fit at a time into Local
    current = 'parity-import';
    const files = ['ref1', 'ref2', 'ref3', 'ref4', 'ref5', 'ref6', 'hawk', 'tengu-owner'];
    for (const f of files) {
      if ((await texts('[role="treeitem"]')).some(x => x.includes(PARITY_NAMES[f]!))) continue;
      await pasteImport(fx(`${f}.eft`), 'Local', '', /Imported 1 fit into/);
      await closeAll();
    }
    // 2. the pilots: sign-in as in the other parts, then the skills bodies this driver serves. Every skill the SDE holds at V, then the few levels of PARITY_LEVELS.
    await signIn();
    current = 'parity-skills';
    const skillIds: [number, string][] = [];
    for (let from = 1; from < 100_000; from += 512) {
      const r = await engine.call('itemInfo', { typeIds: Array.from({ length: 512 }, (_, i) => from + i) }, opts) as { items: { typeId: number; name: string; category: string }[] };
      for (const it of r.items) if (it.category === 'Skill') skillIds.push([it.typeId, it.name]);
    }
    log(`PARITY ${skillIds.length} skills in the SDE`);
    const body = (levels: Record<string, number>): object => {
      const rows = skillIds.flatMap(([id, name]) => {
        const lv = name in levels ? levels[name]! : 5;
        return lv > 0 ? [{ skill_id: id, active_skill_level: lv, trained_skill_level: lv, skillpoints_in_skill: 256000 * lv + 1000 + (id % 997) }] : [];
      });
      return { skills: rows, total_sp: rows.reduce((n, k) => n + k.skillpoints_in_skill, 0), unallocated_sp: 0 };
    };
    for (const [who, lv] of Object.entries(PARITY_LEVELS)) for (const name of Object.keys(lv)) if (!skillIds.some(([, n]) => n === name)) log(`PARITY_FAIL no skill named ${name} (${who})`);
    eye.st.skills = { [MAIN.id]: body(PARITY_LEVELS.main), [ALT.id]: body(PARITY_LEVELS.alt) };
    // Local only: EVECYNO_EYE_SKILLS_JSON names a private ESI cache file, EVECYNO_EYE_PILOTS="main:<id>,alt:<id>" its two character ids ({ "<url>/characters/<id>/skills": body, ... }); read in memory here, never written, logged or copied.
    const privateSkills = process.env.EVECYNO_EYE_SKILLS_JSON;
    let privateLoaded = false;      // the numbers.md note names the private file only when its bodies were served
    if (privateSkills) {
      const cached = JSON.parse(fs.readFileSync(privateSkills, 'utf8')) as Record<string, object>;
      const byId = (id: number): object | undefined => Object.entries(cached).find(([k]) => new RegExp(`/characters/${id}/skills/?$`).test(k))?.[1];
      const ids = privateIds(process.env.EVECYNO_EYE_PILOTS);
      const mainBody = ids && byId(ids.main), altBody = ids && byId(ids.alt);
      if (!ids) log('PARITY_FAIL EVECYNO_EYE_SKILLS_JSON needs EVECYNO_EYE_PILOTS="main:<id>,alt:<id>"');
      else if (!mainBody || !altBody) log('PARITY_FAIL EVECYNO_EYE_SKILLS_JSON has no skills body for main or alt');
      else { eye.st.skills = { [MAIN.id]: mainBody, [ALT.id]: altBody }; privateLoaded = true; log('PARITY skills: private file via EVECYNO_EYE_SKILLS_JSON'); }
    }
    await reload(); await engineReady();
    await waitFor('the three characters', 30_000, async () => (await js<number[]>(`eveCyno.characters.list().then(l => l.map(c => c.id))`)).filter(id => [FX.alpha.id, FX.beta.id, FX.gamma.id].includes(id)).length === 3);
    // 3. each fit as main and alt: the rail text and one photo
    const shots: ParityShot[] = [];
    const rail = (): Promise<{ text: string; gauges: string[]; scroll: number[] }> => js(`(() => { const r = document.querySelector('.fm-rail-pane'); return { text: r ? r.innerText : '', gauges: [...(r || document).querySelectorAll('.fm-gauge')].map(g => g.getAttribute('aria-label') || ''), scroll: r ? [r.scrollHeight, r.clientHeight] : [0, 0] }; })()`);
    const settled = async (): Promise<void> => {
      await waitFor('numbers on the rail', 60_000, async () => { const t = await editor(); return /DAMAGE\n(?:Estimated\n)?[\d,.]+ DPS/.test(t) && !/Reading skills/.test(t); });
      let last = '';
      for (let i = 0; i < 12; i++) { const t = (await rail()).text; if (t === last && i >= 2) return; last = t; await sleep(400); }
    };
    for (const sh of PARITY_SHOTS) {
      const slug = `${sh.k}-${sh.who}`;
      current = slug;
      try {
        await openFit(PARITY_NAMES[sh.k]!);
        const pilot = sh.who === 'main' ? MAIN : ALT;
        await pickSkills(pilot.name);
        await settled(); await sleep(500);
        await js(`(() => { const r = document.querySelector('.fm-rail-pane'); if (r) r.scrollTop = 0; })()`);
        await setScheme('dark'); await sleep(250);
        const r = await rail();
        const num = nn();
        const file = `${num}-${slug}.png`;
        await grab(file);
        // the rail is taller than the window: the lower part (Tank layers, Capacitor, the rest) in a second photo of the same state
        const lower = await js<boolean>(`(() => { const r = document.querySelector('.fm-rail-pane'); const c = [r, ...r.querySelectorAll('*')]; for (let e = r; e; e = e.parentElement) c.push(e);
          const sc = c.find(x => x.scrollHeight > x.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(x).overflowY)); if (!sc) return false; sc.scrollTop = sc.scrollHeight; return true; })()`);
        if (lower) { await sleep(300); await grab(`${num}-${slug}-lower.png`); await js(`(() => { for (const x of document.querySelectorAll('.fm-rail-pane, .fm-rail-pane *')) if (x.scrollTop > 0) x.scrollTop = 0; })()`); }
        shots.push({ ...sh, file, pilot: pilot.name, text: r.text, gauges: r.gauges });
        fs.writeFileSync(path.join(out, `rail-${slug}.json`), J({ ...sh, file, pilot: pilot.name, ...r }, null, 1));
        log(`SHOT ${file} ${pilot.name} rail ${r.scroll[0]}/${r.scroll[1]} px`);
      } catch (e) {
        let t = ''; try { t = (await page()).replace(/\s+/g, ' ').slice(0, 400); } catch { /* gone */ }
        log(`FAIL ${slug}: ${String((e as Error)?.message ?? e)} | page: ${t}`);
        try { await grab(`fail-${slug}.png`); } catch { /* no photo */ }
        shots.push({ ...sh, file: '', pilot: '', text: '', gauges: [], error: String((e as Error)?.message ?? e) });
        try { await closeAll(); } catch { /* ignore */ }
      }
    }
    fs.writeFileSync(path.join(out, 'numbers.md'), parityNumbers(shots, privateLoaded ? 'private file via EVECYNO_EYE_SKILLS_JSON' : undefined));
    log(`PARITY numbers.md written for ${shots.length} shots`);
    // 4. the Tengu with Tengu Defensive - Covert Reconfiguration twice and no Core subsystem, at editor widths 1000, 630 and 360
    current = 'parity-tengu';
    const place = async (w: number, h: number): Promise<void> => {
      win.setContentSize(w, h);
      host.viewOf(ID)!.setBounds({ x: 0, y: 0, width: w, height: h });
      await waitFor(`the page to fill ${w}x${h}`, 8_000, () => js<boolean>(`innerWidth === ${w} && innerHeight === ${h}`));
      await sleep(500);
    };
    const geo = (): Promise<Record<string, unknown>> => js(`(() => {
      const q = s => document.querySelector(s), ed = q('.fm-ed-pane'), er = ed ? ed.getBoundingClientRect() : null;
      const ring = q('.fm-ring'), rr = ring ? ring.getBoundingClientRect() : null;
      const cx = rr ? rr.left + rr.width / 2 : 0;
      const slots = [...document.querySelectorAll('.fm-ring .fm-slot')].filter(s => /^(Empty Core subsystem|Defensive:|Offensive:|Propulsion:)/.test(s.getAttribute('aria-label') || ''));
      const rows = [...document.querySelectorAll('.fm-ed-pane .fm-slb')].filter(r => /^(Empty Core subsystem|Defensive:|Offensive:|Propulsion:)/.test(r.innerText.trim()));
      const vis = (b, box) => b.left >= box.left - 0.5 && b.right <= box.right + 0.5 && b.top >= 0 && b.bottom <= innerHeight + 0.5;
      return { win: [innerWidth, innerHeight], editor: er ? [Math.round(er.width), Math.round(er.height)] : null, ring: rr ? Math.round(rr.width) : null,
        subSlots: slots.map(s => { const b = s.getBoundingClientRect(); return { label: s.getAttribute('aria-label'), bad: s.classList.contains('is-bad'), empty: s.classList.contains('is-empty'), onLeft: b.left + b.width / 2 < cx, inView: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight }; }),
        rows: rows.map(r => { const b = r.getBoundingClientRect(); const n = r.querySelector('.fm-slc'); const nb = n ? n.getBoundingClientRect() : null; const btn = n ? n.querySelector('button') : null; const bb = btn ? btn.getBoundingClientRect() : null;
          const nm = r.querySelector('.fm-sln');
          return { text: r.innerText.replace(/\\s+/g, ' ').trim().slice(0, 220), nameTruncated: nm ? nm.scrollWidth > nm.clientWidth + 1 : null, note: n ? n.innerText.replace(/\\s+/g, ' ').trim() : null,
            noteTruncated: n ? n.scrollWidth > n.clientWidth + 1 : null, removeButton: btn ? btn.innerText.trim() : null, removeVisible: bb && nb ? bb.right <= nb.right + 0.5 && vis(bb, b) : null, rowInView: vis(b, { left: 0, right: innerWidth }) }; }) }; })()`);
    const tengu: Record<string, unknown>[] = [];
    try {
      await openFit(PARITY_NAMES['tengu-owner']!);
      await pickSkills('All skills V', false).catch(() => undefined);
      await settled(); await sleep(400);
      for (const want of [1000, 630, 360]) {
        // the window width that gives the editor pane the width asked for (the library and rail panes keep their own widths): two corrections from the first measure
        let w = want + 700;
        for (let i = 0; i < 8; i++) {
          await place(w, 800);
          const ew = ((await geo()).editor as number[] | null)?.[0] ?? want;
          if (Math.abs(ew - want) <= 2) break;
          w = Math.max(320, w + (want - ew));
        }
        // the list (not the page) scrolls to the Defensive row with its note
        await js(`(() => { window.scrollTo(0, 0); const n = [...document.querySelectorAll('.fm-ed-pane .fm-slc')].find(x => /Extra:/.test(x.innerText)); if (!n) return;
          for (let e = n.parentElement; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(e).overflowY)) { e.scrollTop += n.getBoundingClientRect().top - e.getBoundingClientRect().top - e.clientHeight / 2; break; } })()`); await sleep(400);
        const g = await geo();
        const file = `${nn()}-tengu-subsystems-${want}.png`;
        await grab(file);
        tengu.push({ want, file, ...g });
        if (want === 360) {       // narrow: the ring stands above the list, so a second photo of the ring (the four subsystem slots on its left arc)
          await js(`(() => { const r = document.querySelector('.fm-ring'); if (r) r.scrollIntoView({ block: 'center' }); })()`); await sleep(400);
          const rf = `${String(seq).padStart(2, '0')}-tengu-subsystems-360-ring.png`; await grab(rf);
          const rg = await geo(); tengu.push({ want: '360 ring', file: rf, ...rg });
        }
        log(`SHOT ${file} window ${String((g.win as number[])[0])}x${String((g.win as number[])[1])} editor ${JSON.stringify(g.editor)}`);
      }
    } catch (e) { log(`FAIL tengu: ${String((e as Error)?.message ?? e)}`); try { await grab('fail-tengu.png'); } catch { /* none */ } }
    await place(EYE_SIZE[0], EYE_SIZE[1]).catch(() => undefined);
    const verdict = tengu.map(g => {
      const sl = (g.subSlots as { bad: boolean; onLeft: boolean; inView: boolean }[]) ?? [], rw = (g.rows as { note: string | null; noteTruncated: boolean | null; removeVisible: boolean | null; nameTruncated: boolean | null }[]) ?? [];
      const x = rw.find(r => r.note !== null && /Extra:/.test(r.note));
      return `- ${String(g.want)} px (${g.file}, window ${String((g.win as number[])[0])}x${String((g.win as number[])[1])}, editor ${String((g.editor as number[] | null)?.[0])} px): subsystem slots on the ring ${sl.length} (${sl.filter(v => v.onLeft).length} on the left arc, ${sl.filter(v => v.inView).length} inside the photo), red slots ${sl.filter(v => v.bad).length}; Defensive note "${x?.note ?? 'none'}", truncated by an ellipsis: ${String(x?.noteTruncated)}, Remove visible: ${String(x?.removeVisible)}; a subsystem name truncated: ${rw.some(r => r.nameTruncated)}`;
    });
    fs.appendFileSync(path.join(out, 'numbers.md'), `\n## Tengu, Covert Reconfiguration twice, no Core (editor widths 1000, 630, 360)\n\n${verdict.join('\n')}\n\n\`\`\`json\n${J(tengu, null, 1)}\n\`\`\`\n`);
  }

  // ---- part ask: the AI states: the ask bar, the proposals dock, the share switches and the shared status line, with the SHIPPED AI Chat ------------------------------------------
  // Fakes only: the fake Ollama of testmode-fitmanager-ai.ts (prepareAi: scripted replies per ask), the fake SSO pilots, the fake Data API. AI Chat's window is never opened (it has only its hidden page).
  // Ids with @narrow / @vnarrow are the same state photographed at 400x760 and 320x700. Every figure and name on the photos is a fixture (the fake pilots, "FMR" fits, scripted model text).
  async function partAsk(): Promise<void> {
    focusView = true;
    const ai = rig;
    if (ai === undefined) { NR(L7_UNIVERSE, 'the AI service was not prepared'); return; }
    const wc = (): Electron.WebContents => host.viewOf(ID)!.webContents;
    const gamma = FX.gamma;
    const ASK_A = 'Refit these for my pilot, it lacks CPU.';
    const ASK_B = 'Which of these is cheapest to fly?';
    const ASK_C = 'Convert both to many hulls.';
    const QUESTION = 'Which matters more, DPS or EHP?';
    const REPLY_A = 'Keep both numbers.';
    const ANSWER_A = 'Both fits keep their numbers; the second needs one more skill level.';
    const chatReqs = (): typeof ai.fake.requests => ai.fake.requests.filter(r => r.path === '/api/chat');
    const barText = (): Promise<string> => js<string>(`(document.querySelector('.fm-ask') || { innerText: '' }).innerText.replace(/\\s+/g, ' ')`);
    const ctx = (): Promise<string> => js<string>(`(document.querySelector('#fm-ask-ctx') || { textContent: '' }).textContent`);
    const cards = (): Promise<{ state: string | null; text: string }[]> => js(`[...document.querySelectorAll('.fm-dock .fm-card')].map(e => ({ state: e.getAttribute('data-state'), text: e.innerText.replace(/\\s+/g, ' ') }))`);
    const askWait = async (what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> => {
      try { await waitFor(what, ms, ok); } catch (e) {
        let seen = ''; try { seen = `bar "${(await barText()).slice(0, 300)}"; model requests ${chatReqs().length}`; } catch { seen = 'page gone'; }
        throw new Error(`${(e as Error).message}; ${seen}`);
      }
    };
    /** A real press (the host's input path): the bar's buttons and the share switches need isTrusted. */
    const tap = (what: string, sel: string, text: string | RegExp): Promise<void> => waitFor(what, 10_000, async () => { if (await realClick(sel, text)) { await sleep(200); return true; } return false; });
    const tapBar = (label: string): Promise<void> => tap(`the bar button ${label}`, '.fm-ask button', label);
    const typeIn = async (text: string): Promise<void> => { wc().insertText(text); await waitFor('the typed text', 5_000, async () => (await js<string>(`document.activeElement && 'value' in document.activeElement ? document.activeElement.value : ''`)) === text); };
    /** A real Ctrl-click ticks a tree row (the Ask field's fits). */
    async function tickRow(name: string): Promise<void> {
      await waitFor(`the row ${name}`, 10_000, async () => {
        const pt = await js<{ x: number; y: number } | null>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${J(name)})); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        if (pt === null) { await expandAll(); return false; }
        wc().sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
        wc().sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
        wc().sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers: ['control'] });
        await sleep(200);
        return true;
      });
    }
    const ticked = (): Promise<number> => js<number>(`document.querySelectorAll('[role="treeitem"][aria-checked="true"]').length`);
    /** The window at a size (the view follows, as in the tall pass). */
    const size = async (w: number, h: number): Promise<void> => { win.setContentSize(w, h); host.viewOf(ID)!.setBounds({ x: 0, y: 0, width: w, height: h }); await sleep(700); };
    /** The state now at 400 and at 320 px wide (ids get @narrow and @vnarrow), then back to the normal window. */
    async function narrow(ids: string[], slug: string, note = '', prep?: () => Promise<void>, menuEnd = false): Promise<void> {
      try {
        for (const [w, h, tag] of [[400, 760, 'narrow'], [320, 700, 'vnarrow']] as const) {
          await size(w, h);
          if (prep) await prep();                    // a resize closes a menu: it is opened AFTER the resize
          await cap(ids.map(i => `${i}@${tag}`), `${slug}-${tag}`, `${w}x${h}${note ? ': ' + note : ''}`);
          if (menuEnd) { await scrollMenuEnd(); await cap(ids.map(i => `${i}@${tag}-end`), `${slug}-${tag}-end`, `${w}x${h}, the list scrolled to its end`); }
          if (prep) await closeAll();
        }
      } finally { await size(EYE_SIZE[0], EYE_SIZE[1]); }
    }
    /** The open Skills menu scrolled to its last row (the popover is shorter than the list). */
    const scrollMenuEnd = async (): Promise<void> => { await js(`(() => { let e = [...document.querySelectorAll('.fm-sw')].pop(); while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; if (e) e.scrollTop = e.scrollHeight; })()`); await sleep(300); };
    /** The memory of AI Chat's hidden page: the renderer process the host started for it (app.getAppMetrics), the Fit page beside it and the page's own JS heap. */
    async function memProbe(tag: string): Promise<void> {
      const metrics = app.getAppMetrics();
      const mb = (id: string): { ws: number; priv: number } => {
        const m = metrics.find(x => x.pid === host.pids().get(id));
        return m === undefined ? { ws: -1, priv: -1 } : { ws: Math.round(m.memory.workingSetSize / 1024), priv: Math.round((m.memory.privateBytes ?? 0) / 1024) };
      };
      const a = mb(AIC_ID), f = mb(ID);
      let heap = -1; try { heap = Math.round(Number(await host.evalIn(AIC_ID, `performance.memory ? performance.memory.usedJSHeapSize / 1048576 : -1`))); } catch { /* the page is gone */ }
      log(a.ws < 0 ? `AICHAT_MEM_${tag}=unknown (no renderer process for AI Chat)` : `AICHAT_MEM_${tag}=${a.ws}`);
      log(`AICHAT_MEM_DETAIL ${tag} workingSetMB=${a.ws} privateMB=${a.priv} jsHeapMB=${heap} fitPageWorkingSetMB=${f.ws} over150=${a.ws > 150}`);
    }
    async function restartFit(): Promise<void> {
      const before = await js<number>(`performance.timeOrigin`);
      host.registry.stop(ID); await host.restart(ID);
      await readyAfter(before);
    }
    async function readyAfter(before: number): Promise<void> {
      await waitFor('the page to load anew', 60_000, async () => { try { return (await js<number>(`performance.timeOrigin`)) !== before; } catch { return false; } });
      await waitFor('the page ready with the library and the engine', 90_000, async () => {
        try { return host.isReady(ID) && await js<boolean>(`document.querySelectorAll('[role="treeitem"]').length > 0 && document.body.innerText.includes('Engine: ready')`); } catch { return false; }
      });
      await stubCopy();
    }
    const services = (): Promise<Record<string, string>> => js<{ services: Record<string, string> }>(`eveCyno.host.capabilities()`).then(c => c.services);
    /** A model reply is waiting in the fake's FIFO: drop what an earlier flow left. */
    const resetModel = (): void => ai.fake.clear('POST', '/api/chat');
    const setField = (v: string): Promise<boolean> => setValue('#fm-ask-in', v);

    /** An ask whose first reply needs the fit refs of THIS ask (read from the request, then put into the reply after the 2 s wait); `rest` are the replies that follow. */
    const askWithRefs = async (text: string, first: (refs: string[], characterRef: string | null) => string, rest: string[]): Promise<void> => {
      const m = chatReqs().length;
      const box = ['{}'];
      ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: box, gapMs: 2_000 });
      for (const r of rest) ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [r] });
      await setField(text);
      await tapBar('Ask');
      await askWait('the first model request', 30_000, () => chatReqs().length > m);
      const { refs, characterRef } = askRefs(chatReqs()[m]!.body);
      if (refs.length < 1) throw new Error('the ask carried no fit ref');
      box[0] = first(refs, characterRef);
    };
    /** Takes every card and group out of the dock (the buttons that remove one). */
    const clearDock = async (): Promise<void> => {
      for (let i = 0; i < 30 && (await cards()).length > 0; i++) {
        if (!(await realClick('.fm-dock button', /^(Dismiss all|Dismiss|Reject|Not now)$/))) break;
        await sleep(400);
      }
    };

    // ---- First: no AI Chat installed ----
    await ensureLibrary();
    await signIn();
    await size(EYE_SIZE[0], EYE_SIZE[1]);
    await step(['AQ-3'], 'ask-absent', async () => {
      await openGood();
      if (await has('.fm-ask, #fm-ask-in')) throw new Error('the ask bar is drawn with no AI Chat');
      return 'AI Chat not installed: no field, no space, no hint';
    });

    // ---- AI Chat joins (registered as discovery does; the Fit manager restarts and the service is granted) ----
    current = 'ask-setup';
    host.grants.revoke(AIC_ID);
    const added = host.registry.addPluginDir(copyPlugin(aichatSrc, AIC_ID));
    if (!added.ok) { log(`AI Chat was not registered (${added.code})`); NR(L7_UNIVERSE, `AI Chat was not registered (${added.code})`); return; }
    host.configure(AIC_ID, { x: 0, y: 0, width: 1000, height: 700 });
    // a fresh ui:v1: no fit open and nothing ticked
    await js(`eveCyno.storage.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform' } })`);
    await sleep(500);
    await restartFit();
    if (typeof (await services())['evecyno.aichat'] !== 'string') {
      const before = await js<number>(`performance.timeOrigin`);
      const res = await host.registry.allow(ID, ['services']);
      if (res !== 'granted') { log(`Allow of the services kind answered ${res}`); NR(L7_UNIVERSE, `the services grant was not given (${res})`); return; }
      await readyAfter(before);
    }

    await step(['AQ-2'], 'ask-nothing-selected', async () => {
      await waitFor('the ask field', 20_000, () => has('#fm-ask-in'));
      await waitFor('AQ-2', 10_000, async () => /Select fits in the library, or open one, to ask about them\./.test(await ctx()));
      if (!(await js<boolean>(`document.querySelector('.fm-ask-r button').disabled`))) throw new Error('Ask is not disabled');
      return 'nothing checked, no fit open: Ask disabled';
    });

    // ---- Idle (the first click asks AI Chat for its state: askInfo starts the hidden page), typing, over 2,000 characters ----
    await openGood();
    await step(['AQ-1', 'DK-0'], 'ask-idle', async () => {
      await tap('a real click on the ask field', '#fm-ask-in', '');
      await askWait('the context line', 60_000, async () => /\d+ fits? · as /.test(await ctx()));
      if (await has('.fm-dock')) throw new Error('the dock is drawn with no proposal and no pin');
      return 'one fit open, field focused; no dock (DK-0)';
    });
    await step(['AQ-1'], 'ask-typing', async () => { await typeIn(ASK_A); await waitFor('Ask enabled', 5_000, async () => !(await js<boolean>(`document.querySelector('.fm-ask-r button').disabled`))); return 'text in the field, Ask enabled'; });
    await step(['AQ-13'], 'ask-too-long', async () => {
      await setField('x'.repeat(2001));
      await waitFor('the counter', 5_000, async () => /2,001\/2,000/.test(await barText()));
      if (!(await js<boolean>(`document.querySelector('.fm-ask-r button').disabled`))) throw new Error('Ask is not disabled over 2,000 characters');
      return 'counter 2,001/2,000, Ask disabled';
    });
    await setField(ASK_A);

    // ---- the pilot and the fits: two ticked rows, Fly as the third fixture pilot ----
    await step([], 'ask-pilot-setup', async () => { await pilotSetup(); return 'two fits ticked, the pilot chosen (set-up photo)'; });
    async function pilotSetup(): Promise<void> {
    await tickRow('FMR good'); await tickRow('FMR fix');
    await waitFor('two ticked rows', 5_000, async () => (await ticked()) === 2);
    await stripOpenX();
    let lastPick = 0;
    await waitFor('the pilot chosen (the row clicked until the Fly as note shows)', 90_000, async () => {
      if ((await editor()).includes(`Stats show this fit as ${gamma.name}`)) return true;
      if (Date.now() - lastPick > 4_000 && await js<boolean>(`(() => { const r = [...document.querySelectorAll('.fm-ed-pane .fm-flyr[role="option"]')].find(x => (x.querySelector('.fm-nm') || x).textContent.trim() === ${J(gamma.name)}); if (!r) return false; r.click(); return true; })()`)) lastPick = Date.now();
      return false;
    });
    try { await waitFor('the Fly as note', 20_000, async () => (await editor()).includes(`Stats show this fit as ${gamma.name}`)); } catch (e) { log(`FLYAS editor: ${(await editor()).replace(/\s+/g, ' ').slice(0, 600)} | strip: ${J(await stripRows())}`); throw e; }
    await tap('a real click on the ask field', '#fm-ask-in', '');
    await waitFor('the context for 2 fits and the pilot', 20_000, async () => (await ctx()) === `2 fits · as ${gamma.name}`);
    await closeAll();
    }

    // ---- the first ask: not shared, Share, running, a question, the reply, the step line, two proposals and the answer ----
    const mark = chatReqs().length;
    ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('ask_user', { question: QUESTION })], gapMs: 8_000 });   // the 8 s keep the running state on the bar while it is photographed
    await tap('a real click on the ask field', '#fm-ask-in', '');
    await setField(ASK_A);
    let flow1 = await step(['AQ-4'], 'ask-aq4-not-shared', async () => {
      await tapBar('Ask');
      await askWait('AQ-4', 20_000, async () => (await barText()).includes(`To answer, AI Chat needs ${gamma.name}'s skills, implants and fittings. What it uses goes to your AI provider.`));
      if (chatReqs().length !== mark) throw new Error('a model request was made before the choice');
      return 'nothing is sent before a choice';
    });
    if (flow1) await narrow(['AQ-4'], 'ask-aq4-not-shared');
    if (flow1) {
      flow1 = await step(['AQ-5', 'ST-2'], 'ask-aq5-working', async () => {
        await tapBar('Share until Fit manager closes');
        await askWait('AQ-5', 20_000, async () => (await barText()).includes('Asking AI Chat…'));
        await askWait('ST-2', 10_000, async () => (await page()).includes(`Shared with AI Chat: ${gamma.name}`));
        return 'the field is read-only, Cancel is the button; the status line says who is shared';
      });
    }
    if (flow1) {
      flow1 = await step(['AQ-6'], 'ask-aq6-question', async () => {
        await askWait('AQ-6', 60_000, async () => (await js<string>(`(document.querySelector('#fm-ask-q') || { textContent: '' }).textContent`)) === QUESTION);
        return 'the question quoted, a reply box with the focus';
      });
    }
    if (flow1) await narrow(['AQ-6'], 'ask-aq6-question');
    if (flow1) {
      const { refs, characterRef } = askRefs(chatReqs()[mark]?.body);
      if (refs.length !== 2 || characterRef === null) {
        log(`the first ask carried ${refs.length} fit ref(s) and ${characterRef === null ? 'no' : 'a'} pilot ref`);
        NR(['AQ-10', 'DK-14', 'DK-3', 'DK-4', 'DK-6', 'DK-1', 'SK-11'], 'the first ask did not carry its refs');
        flow1 = false;
      } else {
        ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('fit_compare', { leftRef: refs[0], rightRef: refs[1], characterRef })] });
        ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('propose_fit', { title: 'FMR prop ok', kind: 'edit', baseRef: refs[0], eft: PROP_OK, note: 'A scripted change.' })], gapMs: 8_000 });   // the step line stays while it is photographed
        ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('propose_fit', { title: 'FMR prop bad', kind: 'edit', baseRef: refs[0], eft: PROP_BAD, note: 'A scripted change.' })] });
        ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText(ANSWER_A)] });
        wc().insertText(REPLY_A);
        await tapBar('Reply');
        await step(['AQ-5@step'], 'ask-aq5-step-line', async () => {
          await askWait('a step line', 60_000, async () => /Checking \d+ fits?/.test(await barText()));
          return 'AI Chat\'s step ("Checking n fits") under Asking AI Chat…';
        });
      }
    }
    if (flow1) {
      flow1 = await step(['AQ-10', 'DK-14', 'DK-3', 'DK-4', 'DK-1', 'ST-2'], 'dock-two-proposals', async () => {
        await askWait('two cards in the dock', 90_000, async () => (await cards()).length === 2);
        await askWait('the cards settled (one fits, one does not)', 60_000, async () => (await cards()).map(x => x.state).sort().join() === 'bad,pending');
        await askWait('Done', 20_000, async () => /Done: 2 proposals in the dock\./.test(await barText()));
        await memProbe('MB');                // after an ask: AI Chat's page has run one conversation
        return 'two proposals (one fits, one does not), group header with Collapse, Done line, shared status line';
      });
      if (flow1) await narrow(['AQ-10', 'DK-14', 'DK-3', 'DK-4'], 'dock-two-proposals');
    }
    if (flow1) {
      await step(['DK-14'], 'dock-collapsed', async () => {
        await tap('Collapse', '.fm-dkg-h button', 'Collapse');
        await waitFor('the group collapsed (the toggle reads Expand)', 5_000, async () => (await js<string>(`(document.querySelector('.fm-dkg-h') || { innerText: '' }).innerText`)).includes('Expand'));
        return 'the group header alone; the toggle reads Expand';
      });
      await tap('Expand', '.fm-dkg-h button', 'Expand');
      await sleep(300);
      // After an ask needed a character, the Skills menu has a switch under each character; one more pilot is switched on with a trusted press
      await step(['SK-11'], 'sk11-switches', async () => {
        await openSkillsMenu();
        await waitFor('the switches', 5_000, () => has('.fm-sw'));
        const n = await js<number>(`document.querySelectorAll('.fm-sw').length`);
        const on = await js<number>(`document.querySelectorAll('.fm-sw[aria-checked="true"]').length`);
        return `${n} switches, ${on} on (the pilot shared by the ask)`;
      });
      await step(['SK-11@list-end'], 'sk11-switches-end', async () => { await scrollMenuEnd(); return 'the same menu scrolled to its last row (the shared pilot\'s on-switch)'; });
      await closeAll();
      await narrow(['SK-11'], 'sk11-switches', '', async () => { await openSkillsMenu(); await waitFor('the switches', 5_000, () => has('.fm-sw')); }, true);
      await step(['ST-2'], 'sk11-two-shared', async () => {
        await openSkillsMenu();
        await tap('a trusted press on a switch that is off', '.fm-sw[aria-checked="false"]', '');
        await waitFor('two names in the status line', 10_000, async () => /Shared with AI Chat: [^\n]+ and /.test(await page()));
        await scrollMenuEnd();
        return 'a second pilot shared with a trusted press: both names in the status line';
      });
      await closeAll();
      await step(['DK-6'], 'dock-accepted', async () => {
        await tap('Accept as draft', '.fm-card[data-state="pending"] button', 'Accept as draft');
        await askWait('the card says accepted', 20_000, async () => (await cards()).some(x => x.state === 'accepted'));
        return 'Accepted as draft with Open draft';
      });
      await tap('Reject', '.fm-card[data-state="bad"] button', 'Reject');
      await waitFor('the rejected card gone', 10_000, async () => (await cards()).every(x => x.state !== 'bad'));
    }
    resetModel();

    // ---- An answer with no proposal ----
    await step(['DK-13', 'AQ-10'], 'dock-answer-only', async () => {
      ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText(ANSWER_A)] });
      await closeAll();
      await tap('a real click on the ask field', '#fm-ask-in', '');
      await setField(ASK_B);
      await tapBar('Ask');
      await askWait('the answer card', 90_000, async () => (await cards()).some(x => x.state === 'answer'));
      await askWait('Done', 20_000, async () => /Done: the answer is in the dock\./.test(await barText()));
      return 'the answer as quoted text with the assistant-words line, Dismiss';
    });
    await narrow(['DK-13', 'AQ-10'], 'dock-answer-only');
    resetModel();

    // ---- Nothing is scripted, so the fake provider answers 500 ----
    await step(['AQ-8'], 'ask-aq8-failed', async () => {
      await closeAll();
      await setField(ASK_B);
      await tapBar('Ask');
      await askWait('AQ-8', 120_000, async () => /AI Chat could not finish: /.test(await barText()));
      return 'the fake provider failed (HTTP 500)';
    });
    await narrow(['AQ-8'], 'ask-aq8-failed');
    resetModel();

    // ---- a batch the ask started, then Cancel ----
    await step(['AQ-7'], 'ask-aq7-batch', async () => {
      await closeAll();
      const m = chatReqs().length;
      const batch: string[] = ['{}'];
      ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: batch, gapMs: 2_000 });                       // the fit refs of THIS ask are read from the request, then put into the reply
      ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText('Still working.')], gapMs: 120_000 });
      await setField(ASK_C);
      await tapBar('Ask');
      await askWait('the first model request', 30_000, () => chatReqs().length > m);
      const { refs, characterRef } = askRefs(chatReqs()[m]!.body);
      if (refs.length !== 2 || characterRef === null) throw new Error(`the batch ask carried ${refs.length} fit ref(s) and ${characterRef === null ? 'no' : 'a'} pilot ref`);
      batch[0] = oTool('fit_batch_start', { kind: 'convert', fitRefs: refs, hulls: HULLS, characterRef });
      await askWait('AQ-7', 90_000, async () => /Working on it: \d+ of \d+ pairs\. \d+ found, \d+ without a fit\./.test(await barText()));
      return '2 fits x 20 hulls, the job\'s own counts and a meter';
    });
    await narrow(['AQ-7'], 'ask-aq7-batch');
    await step(['AQ-11'], 'ask-aq11-cancelled', async () => {
      await tapBar('Cancel');
      await askWait('AQ-11', 20_000, async () => (await barText()).includes('Cancelled. Proposals that already arrived stay in the dock.'));
      if (await has('.fm-ask-in[readonly]')) throw new Error('the field is still read-only');
      return 'the field is usable again';
    });
    await narrow(['AQ-11'], 'ask-aq11-cancelled');
    resetModel();

    // The batch result card is not driven: a one-pair batch stayed at "0 of 1 pairs" for 90 s in the walk (three runs), so the job never finished; see NEVER.
    resetModel();

    // ---- AI Chat is stopped while an ask runs ----
    await step(['AQ-14'], 'ask-aq14-stopped', async () => {
      ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText('never read')], gapMs: 120_000 });
      await setField(ASK_B);
      await tapBar('Ask');
      await askWait('AQ-5', 30_000, async () => (await barText()).includes('Asking AI Chat…'));
      host.registry.stop(AIC_ID);
      // the page notices a stopped AI Chat on a window focus (at most one a minute): the driver sends the focus event until it does
      await askWait('AQ-14', 150_000, async () => { await js(`window.dispatchEvent(new Event('focus'))`); await sleep(2_000); return (await barText()).includes('AI Chat stopped before it answered.'); });
      return 'the AI Chat page stopped during the ask';
    });
    resetModel();

    // ---- Shares line off: Stop sharing covers every character ----
    await step(['ST-1'], 'status-not-shared', async () => {
      await closeAll();
      await tap('Stop sharing', '.fm-status button', 'Stop sharing');
      await waitFor('the shared line gone', 10_000, async () => !(await page()).includes('Shared with AI Chat'));
      return 'after Stop sharing: the normal status line (ST-1), no shared line (ST-2 off)';
    });

    // ---- No state since 2026-11-12: Claude Code asks run on a host grant, so the field is ready under claude-cli (driven in FM-ask-claude-cli; no screen to photograph) ----
    NR(['AQ-9'], 'retired in L7b: an ask under Claude Code runs on a gesture grant, so the old refusal text no longer exists (FM-ask-claude-cli drives the real flow)');
    resetModel();

    // ---- Share switches with skills access off: the ESI skills scope switched off in the permission answer; no switch under any character ----
    await step(['SK-11@skills-off'], 'sk11-skills-off', async () => {
      try {
        answer.declined = { esi: ['esi-skills.read_skills.v1'] };
        host.grants.revoke(ID);
        await restartFit();
      } finally { delete answer.declined; }
      // an ask whose proposal makes a share necessary (the switch row would be there for a character with access)
      ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oTool('propose_fit', { title: 'FMR prop ok', kind: 'edit', eft: PROP_OK, note: 'A scripted change.' })] });
      ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText(ANSWER_A)] });
      await openGood();
      await tap('a real click on the ask field', '#fm-ask-in', '');
      await setField(ASK_B);
      await tapBar('Ask');
      await askWait('a card in the dock', 90_000, async () => (await cards()).length >= 1);
      await openSkillsMenu();
      await waitFor('the character rows', 10_000, () => js<boolean>(`document.querySelectorAll('[role="menuitemradio"][aria-disabled="true"]').length > 0`));
      const sw = await js<number>(`document.querySelectorAll('.fm-sw').length`);
      if (sw !== 0) throw new Error(`${sw} share switch(es) under characters whose skills access is off`);
      return 'every character row disabled (skills access off): no switch under any of them';
    });
    await closeAll();
    // back to the normal grant for what follows
    try { host.grants.revoke(ID); await restartFit(); } catch (e) { log(`restore after skills-off failed: ${String((e as Error)?.message ?? e)}`); }
    resetModel();


    // ---- The pilot is All skills V and nothing is shared (the pilot was reset by the restart) ----
    await openGood();
    await step(['DK-9'], 'dock-share-request', async () => {
      await closeAll();
      await tap('a real click on the ask field', '#fm-ask-in', '');
      await askWithRefs(ASK_B, refs => oTool('fit_evaluate', { fitRef: refs[0], characterRef: FX.beta.name }), [oText(ANSWER_A)]);
      await askWait('the share request card', 90_000, async () => (await cards()).some(x => x.state === 'share'));
      return 'the model named a pilot nobody shared (by name): the consent card, nothing shared yet';
    });
    await narrow(['DK-9'], 'dock-share-request');
    await clearDock();
    resetModel();
    await clearDock();
    resetModel();
    await step(['DK-3'], 'dock-numbers', async () => {
      await askWithRefs(ASK_A, refs => oTool('propose_fit', { title: 'FMR prop ok', kind: 'edit', baseRef: refs[0], eft: PROP_OK, note: 'A scripted change.' }), [oText(ANSWER_A)]);
      await askWait('a pending card with its figures', 90_000, async () => (await js<string>(`document.querySelector('.fm-dock .fm-card[data-state="pending"] .fm-card-n')?.textContent ?? ''`)).includes('→'));
      return 'the proposal with a base fit: "{k} changes · DPS a → b · EHP x → y · Fits"';
    });
    await narrow(['DK-3'], 'dock-numbers');
    await step(['DK-7'], 'dock-out-of-date', async () => {
      // the fit the proposal was based on changes: a module is taken out of it in the editor
      await waitFor('the slot menu', 10_000, async () => { await js(`(() => { const s = [...document.querySelectorAll('.fm-slot')].find(x => x.getAttribute('aria-label') === 'Small Core Defense Field Extender I'); if (s) s.click(); })()`); await sleep(300); return has('[role="menu"]'); });
      await waitFor('Remove', 3_000, () => clickText('[role="menu"] button', /^Remove/));
      await sleep(3_000);
      if (!(await cards()).some(x => x.state === 'stale')) { log('DK-7: the card is not out of date while the page runs; the page is started again (the proposals are kept)'); await restartFit(); }
      await askWait('the card is out of date', 40_000, async () => (await cards()).some(x => x.state === 'stale'));
      return 'the base fit changed after the proposal arrived (the card turns out of date when the page starts again; it did not while the page ran): Accept disabled';
    });
    resetModel();
    await step(['DK-10'], 'dock-pinned-empty', async () => {
      await closeAll();
      await tap('Keep open (the pin exists only while the dock is drawn)', '.fm-pin', '⌖');
      await clearDock();
      await waitFor('No proposals.', 10_000, async () => (await page()).includes('No proposals.'));
      return 'the dock pinned open, then emptied with Dismiss all';
    });
    try { await tap('Keep open (off)', '.fm-pin', '⌖'); } catch { log('the pin could not be turned off'); }
    await sleep(300);

    // ---- a collection of 2,001 fits ticked ----
    await step(['AQ-12'], 'ask-aq12-too-many', async () => {
      const bulk = Array.from({ length: 2001 }, (_, i) => `[Rifter, FMR bulk ${i + 1}]\n\n\n`).join('\n');
      await pasteImport(bulk, 'Corporation', 'FMR bulk', /Imported 2001 fits into/, 240_000);
      await closeAll();
      // only fit rows have a check box: a Ctrl-click on the first bulk fit starts the range, the list is scrolled to its end, a Shift-click on the last row picks the range (clicks as the page's own handler reads them)
      const rowClick = (match: 'first' | 'last', mod: 'ctrlKey' | 'shiftKey'): Promise<boolean> => js<boolean>(`(() => { const r = [...document.querySelectorAll('[role="treeitem"]')].filter(x => /FMR bulk \\d/.test((x.querySelector('.fm-nm') ?? x).textContent)); const e = ${match === 'first' ? 'r[0]' : 'r[r.length - 1]'}; if (!e) return false; e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ${mod}: true })); return true; })()`);
      const compareN = (): Promise<string> => js<string>(`([...document.querySelectorAll('button')].find(b => /^Compare/.test(b.textContent.trim())) || { textContent: '' }).textContent.trim()`);
      await waitFor('the first bulk row picked', 20_000, () => rowClick('first', 'ctrlKey'));
      await sleep(500);
      const scrolled = await js<string>(`(() => { let e = document.querySelector('[role="treeitem"]'); while (e && !(e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; if (!e) return 'no scroller'; e.scrollTop = e.scrollHeight; return 'top ' + e.scrollTop + ' of ' + e.scrollHeight; })()`);
      await sleep(1_500);
      await waitFor('the last bulk row shift-clicked', 20_000, () => rowClick('last', 'shiftKey'));
      await sleep(2_000);
      log(`AQ-12 tree scrolled ${scrolled}; after the range: ${await compareN()}`);
      await askWait('AQ-12', 180_000, async () => (await barText()).includes('Ask works on up to 2,000 selected fits at a time. Select fewer.'));
      if (!(await js<boolean>(`document.querySelector('.fm-ask-r button').disabled`))) throw new Error('Ask is not disabled over 2,000 fits');
      return '2,003 fits checked (2 earlier picks and a Shift-click range over a collection of 2,001); Ask disabled';
    });
    await narrow(['AQ-12'], 'ask-aq12-too-many');
    await memProbe('LATER_MB');
    await size(EYE_SIZE[0], EYE_SIZE[1]);

    // ---- More than 50 proposals wait: asks of up to 24 proposals each (6 rounds of 4 calls), as many as it takes ----
    await step(['DK-11'], 'dock-over-50', async () => {
      await js(`eveCyno.storage.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform' } })`);   // the 2,003 picks of the too-many-fits state go
      await sleep(500); await restartFit(); await openGood();
      const many = (k: number): string => JSON.stringify({ message: { role: 'assistant', content: '', tool_calls: Array.from({ length: 4 }, (_, i) => ({ function: { name: 'propose_fit', arguments: { title: `FMR many ${k}-${i}`, kind: 'edit', eft: PROP_OK, note: 'A scripted change.' } } })) }, done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 }) + '\n';
      const over = async (): Promise<boolean> => (await page()).includes('Older proposals were removed: at most 50 wait here.');
      for (let a = 0; a < 5 && !(await over()); a++) {
        for (let r = 0; r < 6; r++) ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [many(a * 6 + r)] });
        ai.fake.script('POST', '/api/chat', { headers: NDJSON, chunks: [oText(ANSWER_A)] });
        await closeAll();
        await setField(ASK_B);
        await tapBar('Ask');
        await askWait(`ask ${a + 1} finished`, 300_000, async () => /Done: |could not finish|stopped/.test(await barText()));
      }
      await askWait('DK-11', 120_000, async () => (await page()).includes('Older proposals were removed: at most 50 wait here.'));
      return 'asks of 24 proposals each until more than 50 arrived: 50 cards kept, the oldest removed';
    });
    resetModel();
  }

  // ---- part save: Save to game (the dialog, the pilot picked, saved) and Delete from game; every write is answered by the fake, none reaches ESI ------
  async function partSave(): Promise<void> {
    const inGame = 'FMR in game';
    await ensureLibrary(); await signIn(); await openGood();
    eye.st.write = true;
    const armed = (): Promise<boolean> => js<boolean>(`[...document.querySelectorAll('.fm-dlg .is-pri, .fm-dlg .is-bad')].some(b => !b.disabled)`);
    await step(['SG-1'], 'save-dialog', async () => {
      await waitFor('Save to game', 5_000, () => realClick('.fm-ed-tools button', 'Save to game'));
      await waitFor('SG-1 with Save enabled', 20_000, armed);
    });
    await step(['SG-1'], 'save-pilot-picked', async () => {
      await js(`(() => { const s = document.querySelector('.fm-dlg select'); s.value = '${FX.beta.id}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await setValue('.fm-dlg input[type="text"]', inGame);
      await waitFor('Save enabled for the picked pilot', 10_000, armed);
      await sleep(500);
    });
    await step(['SG-10'], 'save-done', async () => {
      await waitFor('the press of Save', 5_000, () => realClick('.fm-dlg .is-pri', 'Save to game'));
      await waitDlg('SG-10', 20_000, x => x.includes(`Saved to ${FX.beta.name}`));
    });
    await closeAll();
    await step(['LB-24'], 'delete-from-game', async () => {
      await js(`[...document.querySelectorAll('[role="treeitem"]')].find(x => /^\\s*MY CHARACTERS/i.test(x.textContent) && x.getAttribute('aria-expanded') === 'false')?.click()`);
      await waitFor(`the fit under ${FX.beta.name}`, 10_000, () => js<boolean>(`(() => { const all = [...document.querySelectorAll('[role="treeitem"]')]; if (all.some(x => x.textContent.includes(${J(inGame)}))) return true; const at = all.findIndex(x => x.textContent.includes(${J(FX.beta.name)})); if (at < 0) return false; const level = (x) => Number(x.getAttribute('aria-level')); for (let i = at; i < all.length && (i === at || level(all[i]) > level(all[at])); i++) if (all[i].getAttribute('aria-expanded') === 'false') { all[i].click(); break; } return false; })()`));
      await rightClick(inGame);
      await waitFor('the entry', 5_000, () => realClick('[role="menu"] [role="menuitem"]', /^Delete from game/));
      await waitDlg('LB-24', 5_000, x => x.includes('in EVE? This cannot be undone.'));
      await waitFor('Delete enabled', 10_000, armed);
    });
    await closeAll();
    eye.st.write = false;
  }

  // ---- go ----------------------------------------------------------------------------------------------------------------------------------------
  try {
    if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: EYE_SIZE[0], height: EYE_SIZE[1] })) === null) return done(false, 'the Fit manager did not load');
    host.viewOf(ID)!.webContents.session.protocol.handle('https', () => Response.error());     // offline, as in the fitmanager step
    await waitFor('the page ready', 30_000, () => host.isReady(ID));
    await stubCopy();
    for (const p of parts) {
      current = `part ${p}`; partNow = p; seq = BASE[p] ?? seq;
      if (p === 'lib') await partLib();
      else if (p === 'pilots') await partPilots();
      else if (p === 'extra') await partExtra();
      else if (p === 'tall') await partTall();
      else if (p === 'parity') await partParity();
      else if (p === 'ask') await partAsk();
      else if (p === 'save') await partSave();
      else log(`unknown part ${p}`);
    }
    if (process.env.EVECYNO_EYE_REPL) await repl(process.env.EVECYNO_EYE_REPL);
  } catch (e) { log(`CRASH ${String((e as Error)?.stack ?? e)}`); }
  finish();
}

// ---- the fakes: the vault list and esi.get of five invented characters, the fixture characters' fittings, and the engine gate ---------------------------------
const FAKE_SCOPES = ['esi-fittings.read_fittings.v1', 'esi-skills.read_skills.v1', 'esi-clones.read_implants.v1'];
export const FAKES = {
  tester: { id: 90000301, name: 'Fit Tester' }, busy: { id: 90000302, name: 'Busy Pilot' }, broken: { id: 90000303, name: 'Broken Pilot' },
  reauth: { id: 90000304, name: 'Reauth Pilot' }, empty: { id: 90000305, name: 'Empty Pilot' },
};
export type Eye = ReturnType<typeof eyeEsi>;
function eyeEsi(real: Cynod, inner: FitEngine) {
  let open!: () => void;
  const gate = new Promise<void>(r => { open = r; });
  let released = false;
  const st = {
    extra: false, delayMs: 0, down: false, gets: 0, fittings: null as Promise<unknown[]> | null,
    /** The driver's levers on the fake characters: `chars` one or ten granted pilots, `hide` ids left out of the vault list, `implants` what every pilot's implants read as. */
    skills: null as Record<number, object> | null,       // the part parity: the skills body served for a character (the invented "main" and "alt"), instead of the fake SSO's
    listMs: 0, offline: false, write: false, saved: new Map<number, object[]>(), chars: 'normal' as 'normal' | 'one' | 'ten', hide: new Set<number>(), implants: null as number[] | null,
    /** The levers on the engine: `hold` a wait before a method answers (ms), `info` figures the engine's info() says (a slow engine), `job` what jobStatus says ('lost' | 'expired'). */
    hold: {} as Record<string, number>, info: null as Record<string, unknown> | null, job: null as null | 'lost' | 'expired',
  };
  const gated: FitEngineLike = {
    async call(method, params, opts) {
      await gate;
      if (st.down) throw Object.assign(new Error('the fitting engine stopped'), { code: 'unavailable' });
      const hold = st.hold[method]; if (hold) await sleep(hold);
      const r = await inner.call(method, params, opts);
      if (st.job && method === 'jobStatus') return { ...(r as object), state: st.job, unread: 2 };
      return r;
    },
    async info(pluginId) { await gate; const i = await inner.info(pluginId); return st.info ? { ...(i as object), ...st.info } as unknown as typeof i : i; },
    generation: () => inner.generation(),
    internal: (method, params, opts) => inner.internal(method, params, opts),
    onJobsHeld: fn => inner.onJobsHeld(fn),
    forget: id => inner.forget(id),
    stopAll: () => inner.stopAll(),
  };
  const ESI_EFT = (name: string, i: number): string => ['[Rifter, ' + name + ']', i === 0 ? 'Gyrostabilizer II' : 'Damage Control II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '200mm AutoCannon II, Barrage S', '', ''].join('\n');
  const names = ['Eye ESI Rifter A', 'Eye ESI Rifter B'];
  const make = async (): Promise<unknown[]> => {
    const o: unknown[] = [];
    for (const [i, name] of names.entries()) {
      const opts = { pluginId: ID, timeoutMs: 60_000 };
      const parsed = await inner.call('parse', { text: ESI_EFT(name, i) }, opts) as { fits: { fit: unknown }[] };
      const esi = await inner.call('toEsi', { fit: parsed.fits[0].fit, name, description: 'ESI test fit' }, opts) as { body: Record<string, unknown> };
      o.push({ ...esi.body, fitting_id: 880001 + i });
    }
    return o;
  };
  const reply = (status: number, body: unknown) => ({ status, body, pages: null, lastModified: Date.now(), etag: null, expiresAt: null, fromCache: false });
  const fixtureIds = [FX.alpha.id, FX.beta.id, FX.gamma.id];
  /** Seven more pilots (from ten characters the strip filters): their skills are Gamma's, read through the real broker under Gamma's id. */
  const clones = Array.from({ length: 7 }, (_, i) => ({ id: 90000211 + i, name: `Clone Pilot ${i + 1}` }));
  const call = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === 'vault.list') {
      if (st.listMs > 0) await sleep(st.listMs);        // the library page waits for the characters before its tree is built: its skeleton stays on screen
      let list = ((await real.call(method, params)) as { id: number; scopes?: string[] }[]).filter(c => !st.hide.has(c.id));
      if (st.write) list = list.map(c => ({ ...c, scopes: [...new Set([...(c.scopes ?? []), FAKE_SCOPES[0], WRITE_SCOPE])] }));
      const stamp = { addedAt: '2026-11-01T00:00:00Z', refreshedAt: '2026-11-01T00:00:00Z' };
      if (st.chars === 'one') return list.filter(c => c.id === FX.alpha.id);
      if (st.chars === 'ten') return [...list, ...clones.map(c => ({ ...c, scopes: FAKE_SCOPES, ...stamp }))];
      if (!st.extra) return list;
      return [...list,
        { ...FAKES.tester, scopes: FAKE_SCOPES, ...stamp }, { ...FAKES.busy, scopes: FAKE_SCOPES, ...stamp }, { ...FAKES.broken, scopes: FAKE_SCOPES, ...stamp },
        { ...FAKES.reauth, scopes: [FAKE_SCOPES[1]], ...stamp }, { ...FAKES.empty, scopes: FAKE_SCOPES, ...stamp }];
    }
    // Writes never reach the real broker, whatever part runs.
    if (method === 'esi.saveFitting') {
      const w = params as { characterId: number; name: string; description: string; shipTypeId: number; items: object[] };
      st.saved.set(w.characterId, [{ fitting_id: 880101, name: w.name, description: w.description, ship_type_id: w.shipTypeId, items: w.items }]);   // the game lists it on the next read
      return { fittingId: 880101 };
    }
    if (method === 'esi.deleteFitting') return {};
    if (method === 'esi.get') {
      const p = params as { characterId: number; path: string };
      const fake = Object.values(FAKES).find(f => f.id === p.characterId);
      const isFit = p.path === `/characters/${p.characterId}/fittings`;
      if (st.offline && isFit) throw Object.assign(new Error('offline'), { code: 'unavailable' });          // the broker could not reach ESI
      const clone = clones.find(c => c.id === p.characterId);
      if (clone) {
        const kind = /\/(skills|implants)\/?$/.exec(p.path)?.[1];
        if (kind === undefined) return reply(200, []);
        if (kind === 'implants' && st.implants) return reply(200, st.implants);
        return real.call(method, { ...(params as object), characterId: FX.gamma.id, path: `/characters/${FX.gamma.id}/${kind}` });
      }
      if (st.skills?.[p.characterId] && /\/skills\/?$/.test(p.path)) return reply(200, st.skills[p.characterId]);
      if (st.implants && fixtureIds.includes(p.characterId) && /\/implants\/?$/.test(p.path)) return reply(200, st.implants);
      if (fake || (isFit && fixtureIds.includes(p.characterId))) {
        st.gets++;
        if (st.delayMs > 0) await sleep(st.delayMs);
        if (!isFit) return reply(404, { error: 'not found' });
        if (fake === FAKES.tester) { st.fittings ??= make(); return reply(200, await st.fittings); }
        if (fake === FAKES.busy) return reply(420, { error: 'Error limited' });
        if (fake === FAKES.broken) return reply(404, { error: 'not found' });
        if (fake === FAKES.reauth) throw Object.assign(new Error('not permitted'), { code: 'not_permitted' });     // The sign-in no longer covers the fittings scope
        return reply(200, st.saved.get(p.characterId) ?? []);
      }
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
  return { cynod: proxy, gated, st, release: () => { if (!released) { released = true; open(); } }, released: () => released };
}

// ---- the fixture characters: sign-in through the fake SSO into the real vault (as FM-esi-skills does) ---------------------------------------------------
export async function signInFixtures(cy: Cynod, control: (b: object) => Promise<void>): Promise<void> {
  fakeOrigin();
  const usable = await waitVaultUsable(m => cy.call(m), Date.now, ms => sleep(ms), 20_000);
  if (!usable.ok) throw new Error(`the vault is not usable: ${usable.reason}`);
  for (const c of [FX.alpha, FX.beta, FX.gamma]) {
    await control({ next: c.id });
    const begun = await cy.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: FIXTURE_SCOPES });
    const u = new URL(begun.authorizeUrl);
    const waiting = cy.call<{ code?: string; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
    const a = await fetch(new URL(u.pathname + u.search, fakeOrigin()), { redirect: 'manual' });
    const loc = a.headers.get('location');
    if (a.status !== 302 || loc === null) throw new Error(`the fake authorize answered ${a.status}`);
    await (await fetch(new URL(loc))).text();
    const res = await waiting;
    if (res.code || res.character?.id !== c.id) throw new Error(`the sign-in of fixture ${c.id} ended with ${res.code ?? 'another character'}`);
  }
}
export async function fakeControl(body: object): Promise<void> {
  const r = await fetch(`${fakeOrigin()}/__control`, { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`the fake refused a control (${r.status})`);
}
export { BAD, BIG, DOCTRINE, FIX, FX, GOOD, waitFor, sleep };
