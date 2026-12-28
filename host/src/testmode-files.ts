// --test=files: files.saveText / files.openText end to end (API 1.1.0) with scripted file dialogs (no OS dialog opens; the dialogs answer a
// path in a temp folder). The multiclient fixture is copied twice: as it is (`dev.evecyno.test.nofiles`) and with `permissions.files` added
// at copy time (`dev.evecyno.test.multiclient`). A gesture is a real input event into the plugin's view (sendInputEvent: the path a user's
// click takes, no OS input injection). Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. No path is printed.
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow } from 'electron';
import type { OverlayInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { HOST_API } from './manifest';
import type { FileDialogs } from './files';
import { PluginHost } from './plugins';
import { sharedPlugin } from './paths';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';

const MC = 'dev.evecyno.test.multiclient', PLAIN = 'dev.evecyno.test.nofiles';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
// Not ASCII, a CRLF, a tab and an astral character: the bytes must come back exactly.
const TEXT = '{"format":"test","n":1}\r\nline two łódź ✓ \u{1F680}\n\tend\n';

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ok()) return; await sleep(25); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

// The fixture with `permissions.files: true` added to its manifest (as copyPlugin sets `main` for a mode that needs another page).
function copyWithFiles(id: string): string {
  const dir = copyPlugin(sharedPlugin(MC), id);
  const file = path.join(dir, 'plugin.json');
  const mf = JSON.parse(fs.readFileSync(file, 'utf8'));
  mf.permissions = { ...mf.permissions, files: true };
  fs.writeFileSync(file, JSON.stringify(mf, null, 2));
  return dir;
}

export async function runFilesTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 120_000); // armed first: nothing below may hang the run
  const out = mkTemp('evecyno-files-');
  const target = path.join(out, 'export.json');
  // What each scripted dialog saw: its kind and title, and whether the overlay was shown while it was up (null: no overlay yet).
  const shows: { kind: 'save' | 'open'; title: string; defaultName?: string; overlayShown: boolean | null }[] = [];
  let overlayId: number | null = null;
  let host: PluginHost | undefined;
  const shownNow = (): boolean | null => (overlayId === null || !host ? null : host.os.overlays.isShown(overlayId));
  const dialogs: FileDialogs = {
    async save(o) { shows.push({ kind: 'save', title: o.title, defaultName: o.defaultName, overlayShown: shownNow() }); return target; },
    async open(o) { shows.push({ kind: 'open', title: o.title, overlayShown: shownNow() }); return target; },
  };
  const win = new BaseWindow({ width: 400, height: 300, title: 'EVE-Cyno files' });
  host = new PluginHost(win, cynod, () => {}, { prompter: allowAll(), fileDialogs: dialogs });
  const h = host;
  const opened = await Promise.all([h.open(copyWithFiles(MC), { x: 0, y: 0, width: 400, height: 300 }), h.open(copyPlugin(sharedPlugin(MC), PLAIN), { x: 300, y: 250, width: 10, height: 10 })]);
  if (opened.some(o => o === null)) return done(false, 'fixture plugin did not load');

  // Runs `expr` in a page; a rejected API call comes back as `ERR <code>: <message>` text.
  const wrap = (expr: string) => `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code) + ': ' + (e && e.message); } })()`;
  const call = (id: string, expr: string): Promise<unknown> => h.evalIn(id, wrap(expr));
  const click = async () => {
    h.inputIn(MC, { type: 'mouseDown', x: 5, y: 5, button: 'left', clickCount: 1 });
    h.inputIn(MC, { type: 'mouseUp', x: 5, y: 5, button: 'left', clickCount: 1 });
    await waitFor('the click granting a main-page credit', 2000, () => h.os.mainCredits.has(MC));
  };
  const expire = () => sleep(1100); // every credit given so far has expired (GESTURE_MS 1000)
  const save = `eveCyno.files.saveText({ suggestedName: 'export.json', text: ${JSON.stringify(TEXT)}, extensions: ['json'] })`;
  const show = (v: unknown) => String(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 80);

  const checks: [string, () => Promise<void>][] = [
    ['FI-namespace-absent-without-grant', async () => {
      const plain = await h.evalIn(PLAIN, 'typeof eveCyno.files');
      if (plain !== 'undefined') throw new Error(`the copy without the grant has eveCyno.files (${String(plain)})`);
      const caps = await call(PLAIN, 'eveCyno.host.capabilities()') as { api?: string; features?: Record<string, boolean> };
      if (caps?.features?.files !== false) throw new Error('features.files is not false without the grant');
      const keys = await h.evalIn(MC, 'Object.keys(eveCyno.files || {}).sort().join()');
      if (keys !== 'abortSave,beginSave,endSave,openText,saveText,writeChunk') throw new Error(`the granted copy has files ${String(keys)}`);
      const mine = await call(MC, 'eveCyno.host.capabilities()') as { api?: string; features?: Record<string, boolean> };
      if (mine?.features?.files !== true || mine.api !== HOST_API.version) throw new Error(`capabilities ${show(mine)}`);
    }],
    // Events a page makes itself are not user input: they never reach `input-event`, so they earn no credit and open no dialog.
    ['FI-synthetic-no-dialog', async () => {
      await h.evalIn(MC, `document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.body.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); true`);
      await sleep(300);
      if (h.os.mainCredits.has(MC) || h.os.credits.has(MC)) throw new Error('a page-made event earned a credit');
      const r = await call(MC, save);
      if (r !== 'ERR not_permitted: no user gesture') throw new Error(`saveText gave ${show(r)}`);
      if (shows.length !== 0 || fs.existsSync(target)) throw new Error('a dialog opened');
    }],
    ['FI-save-real-click', async () => {
      await click();
      const r = await call(MC, save);
      if (r !== true) throw new Error(`saveText gave ${show(r)}`);
      if (!fs.readFileSync(target).equals(Buffer.from(TEXT, 'utf8'))) throw new Error('the file does not hold the text');
      const s = shows.at(-1);
      if (shows.length !== 1 || s?.kind !== 'save' || s.title !== 'Multiclient test: Save file' || s.defaultName !== 'export.json') throw new Error(`the dialog saw ${show(s)}`);
      // One gesture, one dialog.
      const again = await call(MC, save);
      if (again !== 'ERR not_permitted: no user gesture' || shows.length !== 1) throw new Error(`a second save on one click gave ${show(again)}`);
      if (fs.readdirSync(out).some(f => f.endsWith('.tmp'))) throw new Error('a temp file was left');
    }],
    ['FI-open-real-click', async () => {
      await expire();
      await click();
      const r = await call(MC, `eveCyno.files.openText({ extensions: ['json', 'txt'] })`);
      if (r !== TEXT) throw new Error(`openText gave ${typeof r === 'string' ? `a text of ${r.length} characters` : show(r)}`);
      const s = shows.at(-1);
      if (shows.length !== 2 || s?.kind !== 'open' || s.title !== 'Multiclient test: Open file') throw new Error(`the dialog saw ${show(s)}`);
    }],
    ['FI-overlay-create', async () => {
      await expire();
      // A key no window has: the fixture's overlay page attaches a slot only to the window of its key.
      const r = await call(MC, `eveCyno.overlays.create({ type: 'thumb', key: 'files-test', bounds: { x: 40, y: 40, width: 320, height: 200 } })`) as OverlayInfo | string;
      if (typeof r !== 'object' || r === null) throw new Error(`create gave ${show(r)}`);
      overlayId = r.id;
      await waitFor('the overlay shown', 5000, () => h.os.overlays.isShown(r.id));
      await waitFor('the overlay page answering', 5000, async () => (await h.evalInOverlay(r.id, 'typeof eveCyno').catch(() => '')) === 'object');
    }],
    // The overlay page has no `files` (main page only): the call is refused before any credit is touched, so the main page's credit stays.
    ['FI-overlay-refused', async () => {
      await click();
      const r = await h.evalInOverlay(overlayId!, wrap(`eveCyno.files.openText({})`));
      if (typeof r !== 'string' || !r.startsWith('ERR not_permitted')) throw new Error(`openText from the overlay gave ${show(r)}`);
      if (!h.os.mainCredits.has(MC)) throw new Error('the refused call spent the main page credit');
      if (shows.length !== 2) throw new Error('a dialog opened');
      await expire();
    }],
    // A press in the overlay page is a gesture of the plugin (windows.focus may spend it) but not one of its main page: no dialog.
    ['FI-overlay-click-not-enough', async () => {
      h.inputInOverlay(overlayId!, { type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
      h.inputInOverlay(overlayId!, { type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
      await waitFor('the overlay click granting a credit', 2000, () => h.os.credits.has(MC));
      if (h.os.mainCredits.has(MC)) throw new Error('an overlay click earned a main-page credit');
      const r = await call(MC, `eveCyno.files.openText({})`);
      if (r !== 'ERR not_permitted: no user gesture' || shows.length !== 2) throw new Error(`openText after an overlay click gave ${show(r)}`);
      await expire();
    }],
    ['FI-overlays-hidden-during-dialog', async () => {
      if (!h.os.overlays.isShown(overlayId!)) throw new Error('the overlay is not shown before the dialog');
      await click();
      const r = await call(MC, save);
      if (r !== true) throw new Error(`saveText gave ${show(r)}`);
      const s = shows.at(-1);
      if (shows.length !== 3 || s?.overlayShown !== false) throw new Error(`the overlay was shown while the dialog was up (${show(s)})`);
      await waitFor('the overlay shown again', 5000, () => h.os.overlays.isShown(overlayId!));
    }],
  ];
  for (const [name, run] of checks) {
    try { await run(); console.log(`PASS ${name}`); }
    catch (e) { return done(false, `${name}: ${String((e as Error)?.message ?? e).split(out).join('<tmp>')}`); }
  }
  done(true);
}
