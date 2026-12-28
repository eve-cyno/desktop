// --test=abyss-plugin, --test=abyss-demo: the Abyss Overlay plugin in the real host against synthetic Gamelogs. The plugin is not shipped in the app (an extended plugin); it is the built
// folder plugins/abyss/dist/dev.evecyno.abyss (`node plugins/abyss/scripts/build.mjs`). A fake EVE (tools/fake-eve, started by test.sh with `--logs` and `--control`; one pilot) appends the game lines the mode
// asks for (`log <pilot> <body>` in the control file); the real cynod tails them. The NPC names are real ones of the plugin's table (they are public game data); the player is invented ("Pilot Alpha[INV1]").
// Nothing leaves this machine. Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. Output carries states and counts only: no pilot name, no NPC name, no path.
// The room gap (`gapS`) is stored as 6 s through the main page's field; the waits below are 8.5 s of wall time (the fake EVE stamps the log time from the wall clock).
//   AB-ready            one overlay of type `hud`, click-through (read from the overlay manager); the chord is recorded on the main page (Record, then the keys) and the page says it is Registered
//   AB-empty            no line yet: the "No Abyssal run yet" state; the gap field holds 6 and is stored
//   AB-room1            five same-type lines in the first 300 ms of a wall second: one row, "x5", Room 1 (automatic)
//   AB-player           an invented player with a ticker shoots: no row is added, and the name is in no part of the overlay DOM
//   AB-room2            8.5 s of silence, then a line of a new type: Room 2 with that one type
//   AB-same-types       8.5 s of silence, then a line of the same type: still Room 2
//   AB-hotkey           the chord, pressed with xdotool: Room 3, manual, waiting for the first volley
//   AB-button           a line fills Room 3, then the New room button: a fourth room is Room 1 of a new run, manual
//   AB-jump             a Jump notice ends the run: "No Abyssal run yet"; a new line opens Room 1 of a new run
//   AB-idle             a MutationObserver in the overlay page counts 0 mutations during 5 s without lines (no tick)
//   AB-hidden           "Show the overlay" off: 0 mutations during 5 s of lines; on again: it draws
//   AB-overlay-unzoomed text size 150: the main page is at zoom 1.5 and the overlay page stays at 1
//   AB-move             Move overlay: click-through off and the edit frame, a drag with ten pointer moves moves the window, Done stores the display and the anchor and restores click-through
//   AB-storage          the profile's plugins/dev.evecyno.abyss/storage.json holds the key `settings` and nothing else, and no pilot name, character id, NPC name or player name
// `abyss-market` (below) installs the real archive through the Marketplace pages of the real main window; its header says what it checks.
// `abyss-demo` is for the perf step `budget-abyss` only: the plugin in a hidden host window, three fake clients writing the room-1 pattern of the fixture (test.sh's budget step writes it, with the constants below), MAIN_PID, DEMO_BASELINE and DEMO_READY.
import * as cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { OverlayInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { textZoom } from './textzoom';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { startFake, type Fake } from './testmode-updater';
import type { StartProduct } from './testmode-tray';
import { booted, clearUninstallRecords, clearWindowSpots, loaded, page, reporter, until } from './testmode-ui';
import { installRecordsFile } from './market/wire';
import { TEST_BUILD } from './buildinfo';
import { updaterStateDir } from './updater/wire';
import type { PromptView } from '../shared/hostui';

const ID = 'dev.evecyno.abyss';
const J = JSON.stringify;
const SUMMARY = 'A list of the NPCs in your Abyssal room from your game log: counts, kill order, damage and weak resists.'; // the listing's summary is capped at 120 characters (market/indexformat.ts); the manifest description is longer
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const GAP_S = 6;
const SILENCE_MS = 8500; // more than gapS, in wall time
const CHORD = 'ctrl+alt+shift+n'; // the chord the test records on the plugin's page (there is no default), as xdotool writes it
// The room-1 pattern of the fixture (plugins/abyss/test/fixtures/run-2026-11-23.ts), names and rates; test.sh's budget step writes these lines for each client.
export const ROOM1 = { every2s: [['Sparkneedle Tessella', 5], ['Strikeneedle Tessella', 1]], every5s: [['Striking Leshak', 2], ['Blinding Leshak', 1]] } as const;
const FIRST = 'Sparkneedle Tessella', SECOND = 'Devoted Smith';
const FIRST_ID = '47847';
const PLAYER = 'Pilot Alpha';
const JUMP = '(None) Jumping from Testsys to Othersys';
const hit = (name: string, hp = 60): string => `(combat) ${String(hp)} from ${name} - Hits`;

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>, every = 50): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(every);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

const builtDir = (): string => path.resolve(__dirname, '..', '..', 'plugins', 'abyss', 'dist', ID);

interface RowRead { type: string | null; count: string; state: string | null }
interface Head { room: string | null; mode: string | null; empty: string | null }

export async function runAbyssTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 420_000); // armed first: nothing below may hang the run
  const CONTROL = process.env.EVECYNO_AB_CONTROL ?? '';
  const PILOT = (process.env.EVECYNO_AB_PILOTS ?? '').split(',').filter(Boolean)[0] ?? '';
  if (CONTROL === '') return done(false, 'EVECYNO_AB_CONTROL names no control file');
  if (PILOT === '') return done(false, 'EVECYNO_AB_PILOTS names no pilot');
  const src = builtDir();
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/abyss/scripts/build.mjs)');

  // ---- the fake EVE's control file: a temp file renamed into place (the fake never reads half a line), once the last one was consumed -------------------
  const sendControl = async (text: string): Promise<void> => {
    await waitFor('the control file free', 3000, () => !fs.existsSync(CONTROL));
    fs.writeFileSync(`${CONTROL}.tmp`, text);
    fs.renameSync(`${CONTROL}.tmp`, CONTROL);
  };
  let lastNpcAt = 0;
  /** One batch of lines in one control write (one fake-EVE poll appends them together), started in the first 80 ms of a wall second so that they share a log second. */
  const burst = async (bodies: string[], npc = true): Promise<void> => {
    await waitFor('the control file free', 3000, () => !fs.existsSync(CONTROL));
    const into = 1000 - (Date.now() % 1000);
    if (Date.now() % 1000 > 80) await sleep(into + 10);
    fs.writeFileSync(`${CONTROL}.tmp`, bodies.map(b => `log ${PILOT} ${b}\n`).join(''));
    fs.renameSync(`${CONTROL}.tmp`, CONTROL);
    if (npc) lastNpcAt = Date.now();
  };
  const silence = async (): Promise<void> => { const left = lastNpcAt + SILENCE_MS - Date.now(); if (left > 0) await sleep(left); };

  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno abyss plugin' });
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
  let ovid: number | null = null;
  const ov = async <T>(expr: string): Promise<T | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (ovid === null) ovid = (await ovList()).find(o => o.type === 'hud')?.id ?? null;
      if (ovid === null) return null;
      try { return await host.evalInOverlay(ovid, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as T | null; } catch { ovid = null; }
    }
    return null;
  };
  const rows = async (): Promise<RowRead[]> => await ov<RowRead[]>(`[...document.querySelectorAll('[data-t="row"]')].map(r => ({ type: r.getAttribute('data-type'), count: r.querySelector('[data-t="count"]')?.textContent ?? '', state: r.getAttribute('data-state') }))`) ?? [];
  const head = async (): Promise<Head> => await ov<Head>(`({ room: (document.querySelector('[data-t="room"]')?.firstChild?.textContent ?? null), mode: document.querySelector('[data-t="room"]')?.getAttribute('data-mode') ?? null, empty: document.querySelector('[data-t="empty"] b')?.textContent ?? null })`) ?? { room: null, mode: null, empty: null };
  const roomIs = async (n: number, mode: string): Promise<boolean> => { const h = await head(); return h.room === `Room ${String(n)}` && h.mode === mode; };
  const chordState = (): Promise<string | null> => main<string>(`document.querySelector('[data-t="chord-state"]')?.getAttribute('data-r') ?? null`);
  const clickMain = (sel: string): Promise<boolean | null> => main<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
  const setVisible = (on: boolean): Promise<boolean | null> => main<boolean>(`(() => { const e = document.querySelector('[data-t="toggle-visible"]'); if (!e) return false; e.checked = ${on}; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const xdotool = (args: string[]): Promise<void> => new Promise((resolve, reject) => { cp.execFile('xdotool', args, { timeout: 5000 }, err => err ? reject(new Error(`xdotool ${args[0]} failed`)) : resolve()); });
  const observe = (): Promise<unknown> => ov(`(() => { window.__ab = 0; new MutationObserver(m => { window.__ab += m.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); return true; })()`);

  const checks: [string, () => Promise<string | void>][] = [
    ['AB-ready', async () => {
      await waitFor('one overlay', 20_000, async () => (await ovList()).length === 1);
      const list = await ovList();
      if (list[0]?.type !== 'hud') throw new Error(`overlay type ${String(list[0]?.type)}`);
      const items = (host.os.overlays as unknown as { items: Map<number, { clickThrough: boolean }> }).items;
      if (items.get(list[0].id)?.clickThrough !== true) throw new Error('the overlay is not click-through');
      // No default chord: record one the way a player does, Record then the keys, and the host registers it.
      await waitFor('the Record button', 15_000, async () => await clickMain('[data-t="chord-record"]') === true, 100);
      await main(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', code: 'KeyN', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
      await waitFor('the chord registered', 15_000, async () => (await chordState()) === 'ok', 100);
    }],
    ['AB-empty', async () => {
      // The plugin reads `gamelog.characters()` at its start and, while none is listed, again after 5 s (LOG_RETRY_MS) until one is. The check proves that retry: the no-run
      // state must appear with no restart of the plugin, within the 5 s retry plus the host's listing time.
      await waitFor('the no-run state (the plugin retries the game-log read by itself)', 20_000, async () => (await head()).empty === 'No Abyssal run yet', 100).catch(async (e: Error) => {
        const st = await ov<string>(`document.querySelector('[data-t="overlay"]')?.getAttribute('data-state') ?? 'no-overlay-root'`);
        throw new Error(`${e.message} (state ${String(st)}, title ${String((await head()).empty)}, overlays ${String((await ovList()).length)})`);
      });
      await waitFor('the gap field', 10_000, async () => (await main<boolean>(`(() => { const i = document.querySelector('[data-t="gap"]'); if (!i) return false; i.value = '${String(GAP_S)}'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`)) === true);
      await waitFor('gapS stored', 10_000, () => { try { return (JSON.parse(fs.readFileSync(storageFile, 'utf8')) as { settings?: { gapS?: number } }).settings?.gapS === GAP_S; } catch { return false; } }, 100);
      return '';
    }],
    ['AB-room1', async () => {
      await burst(Array.from({ length: 5 }, () => hit(FIRST)));
      await waitFor('one row x5', 30_000, async () => { const r = await rows(); return r.length === 1 && r[0].type === FIRST_ID && r[0].count === 'x5'; }, 100);
      if (!(await roomIs(1, 'auto'))) throw new Error('not Room 1 (auto)');
    }],
    ['AB-player', async () => {
      await burst([`(combat) 40 from ${PLAYER}[INV1] - Hits`, `(combat) 40 from ${PLAYER}[INV1] - Hits`], false);
      await sleep(3000);
      const r = await rows();
      if (r.length !== 1) throw new Error(`${r.length} rows after a player line`);
      const leaked = await ov<boolean>(`document.documentElement.outerHTML.includes(${J(PLAYER)}) || document.documentElement.outerHTML.includes('INV1')`);
      if (leaked !== false) throw new Error('the player name is in the overlay DOM');
      if (!(await roomIs(1, 'auto'))) throw new Error('a player line moved the room');
    }],
    ['AB-room2', async () => {
      await silence();
      await burst([hit(SECOND)]);
      await waitFor('Room 2', 30_000, () => roomIs(2, 'auto'), 100);
      const r = await rows();
      if (r.length !== 1 || r[0].type === FIRST_ID) throw new Error(`${r.length} rows in Room 2`);
    }],
    ['AB-same-types', async () => {
      await silence();
      await burst([hit(SECOND)]);
      await sleep(3000);
      if (!(await roomIs(2, 'auto'))) throw new Error('the same types opened a new room');
      if ((await rows()).length !== 1) throw new Error('the row count changed');
    }],
    ['AB-hotkey', async () => {
      await xdotool(['key', '--clearmodifiers', CHORD]);
      await waitFor('Room 3 by the chord', 10_000, () => roomIs(3, 'manual'), 100);
      if ((await head()).empty !== 'Waiting for the first volley') throw new Error('Room 3 is not empty');
    }],
    ['AB-button', async () => {
      await burst([hit(FIRST)]); // an empty manual room takes no second press: the first volley fills Room 3
      await waitFor('Room 3 filled', 20_000, async () => (await roomIs(3, 'manual')) && (await rows()).length === 1, 100);
      await waitFor('the button enabled', 10_000, async () => (await clickMain('[data-t="new-room"]')) === true, 200);
      await waitFor('Room 1 of a new run by the button (the fourth room starts a new run)', 10_000, () => roomIs(1, 'manual'), 100);
    }],
    ['AB-jump', async () => {
      await burst([JUMP], false);
      await waitFor('the run ended', 20_000, async () => (await head()).empty === 'No Abyssal run yet', 100);
      await burst([hit(FIRST)]);
      await waitFor('Room 1 of a new run', 20_000, () => roomIs(1, 'auto'), 100);
    }],
    ['AB-idle', async () => {
      await sleep(1500);
      await observe();
      await sleep(5000);
      const n = await ov<number>('window.__ab');
      if (n !== 0) throw new Error(`${String(n)} mutations in 5 s without lines`);
    }],
    ['AB-hidden', async () => {
      if ((await setVisible(false)) !== true) throw new Error('the Show the overlay switch was not found');
      await sleep(2000);
      await observe();
      await burst([hit(SECOND), hit(SECOND), hit(SECOND)]); // a new type: the model changes while the overlay is hidden, so showing it must draw
      for (let n = 0; n < 4; n++) { await burst([hit(FIRST, 60 + n)]); await sleep(900); }
      await sleep(1500);
      const hidden = await ov<number>('window.__ab');
      if (hidden !== 0) throw new Error(`${String(hidden)} mutations while the overlay was hidden`);
      if ((await setVisible(true)) !== true) throw new Error('the switch was lost');
      await waitFor('a draw after showing', 10_000, async () => ((await ov<number>('window.__ab')) ?? 0) > 0, 100);
    }],
    ['AB-overlay-unzoomed', async () => {
      textZoom.set(150);
      try {
        await waitFor('the main page at 1.5', 10_000, async () => {
          const m = await main<number>('window.devicePixelRatio'), o = await ov<number>('window.devicePixelRatio');
          return m !== null && o !== null && o > 0 && Math.abs(m / o - 1.5) < 0.02;
        }, 100);
      } finally { textZoom.set(100); }
      await waitFor('the main page back at 1', 10_000, async () => { const m = await main<number>('window.devicePixelRatio'), o = await ov<number>('window.devicePixelRatio'); return m !== null && o !== null && Math.abs(m / o - 1) < 0.02; }, 100);
    }],
    ['AB-move', async () => {
      const items = (host.os.overlays as unknown as { items: Map<number, { clickThrough: boolean; bounds: { x: number; y: number; width: number; height: number } }> }).items;
      const id = (await ovList()).find(o => o.type === 'hud')?.id;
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
    ['AB-storage', async () => {
      await sleep(2500); // the store writes back one key at a time
      const text = fs.readFileSync(storageFile, 'utf8');
      const keys = Object.keys(JSON.parse(text) as Record<string, unknown>);
      if (keys.length !== 1 || keys[0] !== 'settings') throw new Error(`${keys.length} keys, want only settings`);
      const leaks = [PILOT, '90000001', PLAYER, 'INV1', FIRST, SECOND].filter(w => text.includes(w)).length;
      if (leaks > 0) throw new Error(`${leaks} names or ids in the storage file`);
      return '1 key';
    }],
  ];
  for (const [name, run] of checks) {
    try { const note = await run(); console.log(`PASS ${name}${note ? ` (${note})` : ''}`); }
    catch (e) { textZoom.set(100); return done(false, `${name}: ${String((e as Error)?.message ?? e)}`); }
  }
  done(true);
}

// --test=abyss-demo: the built plugin in a hidden host window with the real log root: three fake clients (test.sh's budget step writes ROOM1 for each: the fixture's room-1 pattern), left running for the memory
// measurement. Prints MAIN_PID and DEMO_BASELINE once the plugin's page is up, so budget.sh's start sample holds the plugin and its shown overlay. 10 s later: DEMO_READY overlays=<n> clients=<n> rows=<n> (measured: the listed characters and the rows in the overlay), once the
// overlay shows a row; with no row after 45 s: TEST_FAIL and a non-zero exit, no DEMO_READY. budget.sh waits 60 s for DEMO_READY after its baseline sample: 10 s + the wait must stay under 67 s. No names are printed. Runs until killed.
export async function runAbyssDemo(cynod: Cynod) {
  const src = builtDir();
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/abyss/scripts/build.mjs)');
  const win = new BaseWindow({ show: false, width: 400, height: 200, title: 'EVE-Cyno abyss overlay' }); // hidden: a shown window would take the focus from the EVE client in use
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
        const l = await host.evalIn(ID, `eveCyno.overlays.list().then(l => l.filter(o => o.type === 'hud').map(o => o.id), () => [])`) as number[];
        ovid = l[0] ?? null;
      }
      if (ovid === null) return 0;
      return await host.evalInOverlay(ovid, `document.querySelectorAll('[data-t="row"]').length`) as number;
    } catch { ovid = null; return 0; }
  };
  await waitFor('a row', 45_000, async () => (await rows()) >= 1, 500).catch(() => undefined);
  const seen = await rows();
  const listed = await host.evalIn(ID, `eveCyno.gamelog.characters().then(l => l.length, () => -1)`).then(n => Number(n), () => -1);
  if (seen < 1) return done(false, `abyss-demo: no row in the overlay after 55 s (rows=${seen} clients=${listed}): the numbers do not count`);
  console.log(`DEMO_READY overlays=${host.os.overlays.count(ID)} clients=${listed} rows=${seen}`);
  await new Promise<void>(() => undefined); // until killed
}

// --test=abyss-market: the Abyss Overlay as an extended plugin, installed and uninstalled through the Marketplace pages of the real main window (the shape of testmode-miningoverlay.ts).
// The plugin roots hold no copy of dev.evecyno.abyss (the mode passes its own `dirs`: an empty folder and the installed folder), so the id is not a bundled one. The fake release server
// (test/fake-release/server.mjs, heads signed with the TEST index key) serves a head whose catalog lists the REAL archive: plugins/abyss/scripts/build.mjs (test.sh runs it first) and archive.mjs build it.
// The version block (SHA-256, size, engines, permissions) comes from scripts/entry.mjs (archive.mjs writes the zip, entry.mjs reads it and the built plugin.json). The profile is a fresh one (a new plugin: no 0.1.0 record, no storage). Test-build difference (main.ts), as for the ledger: the id counts as a fixture and as built-in for
// installedPluginRules; the Marketplace, the installer and the prompt use isBuiltInPlugin (a root other than the installed one holds the id), which is false here.
// Checks run in order; `PASS name` / `FAIL name` lines, the run fails on any FAIL. No line names a path or a pilot name.
//   AB-mk-card        the Marketplace card: Abyss Overlay, EVE-Cyno, no Built in badge, an Install button
//   AB-mk-page        the listing's page: the same, Install
//   AB-mk-prompt      the install prompt: by EVE-Cyno, signed, Source EVE-Cyno Marketplace, the rows permtext.ts draws for the manifest (game events, hotkeys, overlays: three rows, no optional row, no switch; the overlays row says the plugin sees character names)
//   AB-mk-allow       Allow: installed at the built version, the plugin reaches ready, the grant is written with no ESI scope and no optional key
//   AB-mk-overlay     the plugin opens its one overlay window; a stored setting makes its data folder
//   AB-mk-uninstall   Uninstall from the page, Uninstall in the question: the data folder, the installed folder, the install record and the grant record are gone
const DAY = 86_400_000;
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
type Obj = Record<string, unknown>;

/** The plugin's own scripts, run on Electron's Node (ELECTRON_RUN_AS_NODE), as the selftest runs them on node. Their output is not shown: a tsc error names a path. */
function node(script: string, args: string[]): string {
  const r = cp.spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  if (r.status !== 0) throw new Error(`${path.basename(script)} exited ${String(r.status)}`);
  return r.stdout;
}

export async function runAbyssMarketTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const ck = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 420_000);
  let fake: Fake | null = null;
  try {
    if (!fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs'))) { console.log('SKIP abyss-market: the fake release server is not here (a packaged run)'); clearTimeout(timer); done(true); return; }
    const PLUGIN = path.resolve(__dirname, '..', '..', 'plugins', 'abyss');
    const dist = path.join(PLUGIN, 'dist', ID);
    if (!fs.existsSync(path.join(dist, 'plugin.json'))) throw new Error('plugin not built (node plugins/abyss/scripts/build.mjs)');

    // ---- the real archive and its version block ---------------------------------------------------------------------------------------------------------------
    const work = mkTemp('evecyno-abmarket-');
    const archives = path.join(work, 'archives'), entryFile = path.join(work, 'entry.json');
    fs.mkdirSync(archives, { recursive: true });
    const base = JSON.parse(fs.readFileSync(path.join(dist, 'plugin.json'), 'utf8')) as Obj;
    const V0 = String(base.version);
    fs.writeFileSync(entryFile, J({ id: ID, type: 'plugin', name: base.name, author: base.author, versions: [] }));
    node(path.join(PLUGIN, 'scripts', 'archive.mjs'), ['--src', dist, '--out', archives]);
    node(path.join(PLUGIN, 'scripts', 'entry.mjs'), ['--src', dist, '--out', archives, '--entry', entryFile, '--url-prefix', 'https://example.invalid/archives', '--released', '2026-11-23', '--changes', 'The first Marketplace build.']);
    const block = (JSON.parse(fs.readFileSync(entryFile, 'utf8')) as { versions: Obj[] }).versions[0];
    const file = `${ID}-${V0}.zip`;
    const buf = fs.readFileSync(path.join(archives, file));

    fake = await startFake();
    const f = fake;
    const listing: Obj = {
      id: ID, type: 'plugin', name: base.name, author: base.author, firstParty: true, summary: SUMMARY, description: '', categories: ['tools'], source: null,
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

    const emptyRoot = mkTemp('evecyno-abmarket-roots-'); // the plugin roots hold no copy of the id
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
    const cardJs = `[...document.querySelectorAll('.main .tscroll .pc')].find(c => c.querySelector('.pn').textContent.trim() === 'Abyss Overlay')`;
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

    ck('AB-mk-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await sizeTo(1280, 800);
    ck('AB-mk-not-builtin-root', h.host.registry.state(ID) === undefined && !fs.existsSync(path.join(installedDir, ID)) && !fs.existsSync(path.join(emptyRoot, ID)));
    ck('AB-mk-gate', await until(15_000, async () => { await hostCall('market.check'); return (await hostCall<{ gate: string }>('market.view')).v?.gate === 'open'; }), J((await hostCall<{ gate: string }>('market.view')).v?.gate));

    // ---- the card and the page ---------------------------------------------------------------------------------------------------------------------------
    {
      const opened1 = await openMarket();
      const v = await viewOf();
      const btn = await cardQ<string>(`c.querySelector('.ft .btn')?.textContent.trim() ?? ''`);
      const tag = await cardQ<string>(`c.querySelector('.ft .tag')?.textContent.trim() ?? ''`);
      const author = await cardQ<string>(`c.querySelector('.by')?.textContent.trim() ?? c.textContent`);
      ck('AB-mk-card', opened1 && !!v && !v.builtIn && v.firstParty && v.installed === null && btn === 'Install' && tag !== 'Built in' && /EVE-Cyno/.test(author), J({ v, btn, tag, author: author.slice(0, 80) }));
      const onPage = await openPage();
      const pageBtn = await text1(`${BOX} .btn.lg.p`), pageTag = await text1(`${BOX} .tag`);
      ck('AB-mk-page', onPage && pageBtn === 'Install' && pageTag !== 'Built in' && (await text1('.pg h1')) === 'Abyss Overlay', J({ pageBtn, pageTag }));
    }

    // ---- the install prompt -----------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300); // no user activation is left from the clicks above
    ck('AB-mk-prompt-start', await clickG(`${BOX} .btn.lg.p`) && await promptShown());
    const view: PromptView | undefined = h.prompts.current()?.item;
    {
      const rows = await rowsOf();
      const sub = await text1('.dlg .pbox .sub');
      const src = await q<string>(`document.querySelector('.dlg .sum[data-src]')?.textContent ?? ''`);
      const kinds = (view?.lines ?? []).map(l => l.kind).sort();
      const overlayLine = (view?.lines ?? []).find(l => l.kind === 'overlays');
      ck('AB-mk-prompt', !!view && view.kind === 'install' && view.source === 'market' && view.sourceKind === 'official' && view.author === 'EVE-Cyno' && view.previousVersion === undefined
        && J(kinds) === J(['gameEvents', 'hotkeys', 'overlays']) && rows.length === 3 && !(view.lines).some(l => l.kind === 'reset' || l.optional !== undefined)
        && rows.filter(r => r.optional || r.switches > 0).length === 0 && /character names/.test(overlayLine?.detail ?? '')
        && /EVE-Cyno/.test(sub) && sub.endsWith('signed') && /EVE-Cyno Marketplace/.test(src), J({ kinds, rows: rows.length, sub, src, kind: view?.kind, source: view?.source, sourceKind: view?.sourceKind }));
    }
    ck('AB-mk-allow-click', await dlgClick('Allow') && await until(20_000, async () => (await text1(`${BOX} .inst-r`)) === `Installed · v${V0}`), await text1(`${BOX} .inst-r`));
    const granted = h.host.grants.get(ID);
    ck('AB-mk-allow', await until(30_000, () => h.host.isReady(ID)) && (await viewOf())?.installed === V0 && granted?.version === V0 && (granted?.granted.esi ?? []).length === 0
      && fs.existsSync(path.join(installedDir, ID, 'plugin.json')) && await quiet(), J({ v: await viewOf(), grant: granted?.version, esi: granted?.granted.esi?.length, ready: h.host.isReady(ID) }));

    // ---- the plugin runs: its one overlay opens, and a stored setting makes its data folder ------------------------------------------------------------------
    {
      const up = await until(20_000, () => h.host.os.overlays.count(ID) === 1);
      const pressed = await until(10_000, async () => (await h.host.evalIn(ID, `(() => { const b = document.querySelectorAll('[data-t="density"] button')[1]; if (!b) return false; b.click(); return true; })()`)) === true);
      const stored = await until(10_000, () => fs.existsSync(storageFile));
      ck('AB-mk-overlay', up && pressed && stored, J({ overlays: h.host.os.overlays.count(ID), pressed, stored }));
    }

    // ---- the uninstall -------------------------------------------------------------------------------------------------------------------------------------
    await sleep(5_300);
    ck('AB-mk-uninstall-asks', await clickG(`${BOX} .inst-b .btn`, 1) && await until(8_000, async () => (await route()) === 'settings:plugins' && (await text1('.scrim .dlg h2')) === 'Uninstall Abyss Overlay?'), `${await route()} ${await text1('.scrim .dlg h2')}`);
    await sleep(700);
    ck('AB-mk-uninstall', await dlgClick('Uninstall') && await until(30_000, async () => !fs.existsSync(dataDir) && !fs.existsSync(path.join(installedDir, ID)) && h.host.grants.get(ID) === undefined && h.host.registry.state(ID) === undefined),
      J({ data: fs.existsSync(dataDir), installed: fs.existsSync(path.join(installedDir, ID)), grant: h.host.grants.get(ID) !== undefined, state: h.host.registry.state(ID) }));
    ck('AB-mk-uninstall-records', await until(10_000, () => { try { return !fs.readFileSync(installRecordsFile(userData), 'utf8').includes(ID); } catch { return true; } }) && await quiet());
  } catch (e) {
    console.log(`FAIL AB-mode ${String((e as Error)?.stack ?? e).slice(0, 600)}`);
    failed.push('AB-mode');
  } finally {
    fake?.stop();
    try { fs.rmSync(path.join(updaterStateDir(app.getPath('userData'), TEST_BUILD), 'updates.json'), { force: true }); } catch { /* the profile is a throwaway */ }
  }
  clearTimeout(timer);
  done(failed.length === 0, failed.join(' | '));
}

