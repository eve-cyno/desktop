// --test=ui-esiwrite (test builds only): the host's ESI write confirmation (for the Fit manager's Save to game) in real Electron windows: the main window's
// host page and a plugin's own pop-out, with real input events (webContents.sendInputEvent) into the plugin's page and into the page that draws B2.
// The selftests rebuild the wiring and read the renderer's source; this step runs the real wiring (main.ts watchInput, the grant
// listener, OsServices.onReset, the focus re-arm) and the real renderer (Cancel focused first, Escape, the 500 ms disarm).
//
// Fakes only: cynod's `call` is wrapped for the plugin's vault row, its read of the fittings and the two writes (nothing reaches ESI, no token exists),
// the vault service runs on the real test sidecar's empty vault, the presence ESI call answers 404, and the engine's item names come from a fake
// `call` on the host's fitting engine (no engine process). The plugin is a temp fixture written here: each mouse press in its page makes one call of
// the mode the test sets (save, replace or delete) and keeps the answer in window.__ew. Fake character and ids only; nothing here prints a name.
//
// Checks, in order (each B2 starts from a real press in the plugin's page, so the host's main-page credit is real):
//   PR-esiwrite-drawn         B2 is drawn in the main window for the plugin's request: the host's texts, the fake vault name, the engine's names
//   PR-esiwrite-cancel-focus  Cancel has the focus first; a real Enter after the arming answers Cancel: cancelled, nothing written
//   PR-esiwrite-escape        a replace names the old fitting and its ship; a real Escape answers Cancel: cancelled, nothing written
//   PR-esiwrite-armed         a real double click on the confirm button before the arming does not confirm; a real press after it saves, once
//   PR-esiwrite-plugin-reload the plugin's page reloads while B2 is open: B2 goes (cancelled), nothing written
//   PR-esiwrite-host-reload   the host page reloads while B2 is open: B2 is drawn again, disarmed (an early press does not count), Cancel focused;
//                             a real press on Cancel then cancels
//   PR-esiwrite-host-reload-escape  after a host reload with B2 open, once the page has the window's focus (webContents.focus(), the focus re-arm over), a real Escape
//                             answers Cancel (no early press on confirm before it: PR-esiwrite-early-escape has that one)
//   PR-esiwrite-early-escape  a real press on the confirm button within its 500 ms does not count and leaves the focus on Cancel; a real Escape right after
//                             it answers Cancel once: cancelled, nothing written
//   PR-esiwrite-escape-body   a real click on B2's text takes the focus to the page body; Escapes a script dispatches at the body, the document and the scrim
//                             answer nothing (not trusted); a real Escape answers Cancel once; a late real Escape after the close meets no B2 listener
//   PR-esiwrite-grant-change  the plugin's grant changes while B2 is open (its page stays): B2 goes, nothing written
//   PR-esiwrite-popout        requested from the plugin's own pop-out (720x560), B2 is drawn there and not in the main window; a real press there saves
//   PR-esiwrite-notice        the pop-out is resized under 480x400 (B2-9): it draws the notice (the dialog's title, 'Drawn by EVE-Cyno', Show request alone), not B2;
//                             a real press on Show request draws B2 in the main window, where a real press on Cancel answers it
//   PR-esiwrite-escape-off    B2's Escape listener on the document is there while each B2 is on screen (one, also after a resize redraw) and gone after
//                             every close (Enter, Escape, save, plugin reload, grant change, pop-out save); the B2-9 notice has none, and a real Escape there answers nothing
// Mutations these catch: `confirm.focus()` after `cancel.focus()` in showEsiWrite (cancel-focus: Enter then confirms and writes),
// no `grants.onChange -> cancelPlugin` in main.ts (grant-change: B2 stays), no `os.onReset -> cancelPlugin` in plugins.ts (plugin-reload: B2 stays).
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { WebContents } from 'electron';
import type { Cynod } from './cynod';
import { ScriptedPrompter, ensureGrant } from './grants';
import { click, clearWindowSpots, page, reporter, until, loaded, booted } from './testmode-ui';
import { done, mkTemp } from './testmodes';
import type { ProductHandle, StartProduct } from './testmode-tray';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

const READ = 'esi-fittings.read_fittings.v1', WRITE = 'esi-fittings.write_fittings.v1';
// Fake ids and names: a character no vault holds, type ids no game has, the engine's names for them from the fake below.
const CH = 90000777, CH_NAME = 'Test Pilot W', OLD = 70000001;
const SHIP = 990001, MOD_A = 990002, MOD_B = 990003, OLD_SHIP = 990004;
const NAMES: Record<number, string> = { [SHIP]: 'Test Hull', [MOD_A]: 'Test Module A', [MOD_B]: 'Test Module B', [OLD_SHIP]: 'Old Test Hull' };
const FIT = { name: 'GUI test fit', description: 'Made by the ui-esiwrite step', ship_type_id: SHIP, items: [{ type_id: MOD_A, flag: 'HiSlot0', quantity: 1 }, { type_id: MOD_B, flag: 'MedSlot0', quantity: 1 }] };
const OLD_FIT = { fitting_id: OLD, name: 'Old test fit', description: '', ship_type_id: OLD_SHIP, items: [{ type_id: MOD_A, flag: 'HiSlot0', quantity: 1 }] };

// The fixture plugin: each mouse press in the page makes one write call of `__ew.mode`; the answers stay in __ew.results ('pending' until then).
const FIXTURE_JS = `const ew = window.__ew = { boot: Math.random().toString(36).slice(2), mode: 'save', results: [] };
const FIT = ${J(FIT)};
window.addEventListener('mousedown', () => {
  const i = ew.results.push('pending') - 1;
  const p = ew.mode === 'replace' ? eveCyno.esi.saveFitting({ characterId: ${CH}, fitting: FIT, replaces: ${OLD} })
    : ew.mode === 'delete' ? eveCyno.esi.deleteFitting({ characterId: ${CH}, fittingId: ${OLD} })
    : eveCyno.esi.saveFitting({ characterId: ${CH}, fitting: FIT });
  p.then(r => { ew.results[i] = r; }, e => { ew.results[i] = 'ERR ' + (e && e.code); });
});
`;

type Ew = { boot: string; mode: string; results: unknown[] };
type B2 = { cx: number; cy: number; armed: string; early: boolean; focusCancel: boolean; title: string; lead: string; ship: string; name: string; then: string; confirm: string; busy: boolean };
// What the page that draws B2 shows now (null: no B2). `early`: the page's own gate still holds a press (its 500 ms from the drawing).
const B2_JS = `(() => {
  const d = document.querySelector('.scrim .dlg'); if (!d) return null;
  const c = d.querySelector('[data-t="esiw-confirm"]'), x = d.querySelector('[data-t="esiw-cancel"]'); if (!c || !x) return null;
  const r = c.getBoundingClientRect(), t = h => (d.querySelector('[data-t="' + h + '"]')?.textContent ?? '').trim();
  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, armed: c.dataset.armed ?? '', early: performance.now() < Number(document.body.dataset.promptArmed ?? 0),
    focusCancel: document.activeElement === x, title: t('esiw-title'), lead: t('esiw-lead'), ship: t('esiw-ship'), name: t('esiw-name'),
    then: (d.querySelector('[data-t="esiw-then"] span')?.textContent ?? '').trim(), confirm: c.textContent.trim(), busy: c.getAttribute('aria-busy') === 'true' };
})()`;
const ARMED_JS = `(() => { const c = document.querySelector('.scrim .dlg [data-t="esiw-confirm"]'); return !!c && c.dataset.armed === 'true' && performance.now() >= Number(document.body.dataset.promptArmed ?? 0); })()`;
// Counts the page's document keydown listeners added since this ran and not removed (B2's Escape listener is one while B2 is on screen), and keeps
// whether each Escape that reaches the window was prevented (a B2 listener left behind would prevent a late Escape). Once per page; a reload drops it.
const KEYS_JS = `(() => { if (window.__ewKeys) return true;
  const live = window.__ewKeys = new Set(); window.__ewEsc = [];
  const add = document.addEventListener, rm = document.removeEventListener;
  document.addEventListener = function (t, f, o) { if (t === 'keydown') live.add(f); return add.call(this, t, f, o); };
  document.removeEventListener = function (t, f, o) { if (t === 'keydown') live.delete(f); return rm.call(this, t, f, o); };
  window.addEventListener('keydown', e => { if (e.key === 'Escape') window.__ewEsc.push(e.defaultPrevented); });
  return true; })()`;
// The page's focused element: 'body' when nothing has the focus, else its data-t hook (or its tag)
const FOCUS_JS = `(() => { const a = document.activeElement; return !a || a === document.body ? 'body' : (a.getAttribute('data-t') ?? a.tagName); })()`;

export async function runUiEsiWriteTest(start: StartProduct, cynod: Cynod): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 240_000);
  const realCall = cynod.call.bind(cynod);
  const writes: { method: string; characterId: unknown; fittingId?: unknown }[] = [];
  let nextId = 500_001;
  // Every answer a page sends (PromptUi's prompt.answer, wrapped as cynod's call is): a B2 is answered once
  const answers: { id: string; decision: unknown; trusted: unknown }[] = [];
  let unwrapAnswer: (() => void) | undefined;
  try {
    clearWindowSpots();
    // The fake: the plugin's vault row (both fitting scopes on the token), the host's read of the fittings, the two writes. Everything else goes to the real
    // test sidecar. The vault service gets the real call (vaultCall below), so the fake character never joins the host's vault, its rounds or its prompts.
    (cynod as { call: unknown }).call = (method: string, params?: unknown, timeoutMs?: number): Promise<unknown> => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (method === 'vault.list') return Promise.resolve([{ id: CH, name: CH_NAME, scopes: [READ, WRITE], needsReauth: false }]);
      if (method === 'esi.get' && p.path === `/characters/${CH}/fittings`) return Promise.resolve({ status: 200, body: [OLD_FIT], pages: null, fromCache: false });
      if (method === 'esi.saveFitting') { writes.push({ method, characterId: p.characterId }); return Promise.resolve({ fittingId: nextId++ }); }
      if (method === 'esi.deleteFitting') { writes.push({ method, characterId: p.characterId, fittingId: p.fittingId }); return Promise.resolve({}); }
      return realCall(method, params, timeoutMs);
    };
    const h = await start({ hidden: false, dirs: [], esiGet: async () => ({ status: 404, body: null }), vaultCall: (m, p, t) => realCall(m, p, t) });
    // B2's item names: the engine's itemInfo answered from NAMES (no engine process starts for this run).
    (h.fitEngine as { call: unknown }).call = (method: string, params: unknown): Promise<unknown> => {
      if (method !== 'itemInfo') return Promise.reject(Object.assign(new Error('not in this test'), { code: 'unavailable' }));
      const ids = ((params as { typeIds?: number[] }).typeIds ?? []).filter(t => NAMES[t] !== undefined);
      return Promise.resolve({ items: ids.map(t => ({ typeId: t, name: NAMES[t] })) });
    };
    const pui = h.promptUi as unknown as { answer(p: unknown, from: unknown): unknown };
    const realAnswer = pui.answer.bind(pui);
    pui.answer = (p: unknown, from: unknown): unknown => {
      const o = (p ?? {}) as Record<string, unknown>;
      answers.push({ id: String(o.id), decision: o.decision, trusted: o.trusted });
      return realAnswer(p, from);
    };
    unwrapAnswer = () => { delete (pui as { answer?: unknown }).answer; };
    const host = h.host;
    check('EW-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    const main = h.main()!;

    // The fixture plugin, under an id of this run (the test profile keeps grants between runs).
    const PID = `dev.evecyno.test.esiw${Date.now().toString(36)}`;
    const dir = path.join(mkTemp('evecyno-plugin-'), PID);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'plugin.json'), J({ id: PID, name: 'Fixture ESI write', version: '1.0.0', engines: { 'eve-cyno-api': '^1.24' }, main: 'index.html',
      permissions: { characters: 'all', esi: [READ], optional: { esi: [WRITE] } } }, null, 2));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><title>esiwrite</title>\n<p>ESI write fixture</p>\n<script src="index.js"></script>\n');
    fs.writeFileSync(path.join(dir, 'index.js'), FIXTURE_JS);
    const added = host.registry.addPluginDir(dir).ok;
    if (added) await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(PID)!, {}); // the optional write scope granted too
    void host.registry.activate(PID).catch(() => {});
    const ew = (): Promise<Ew | null> => (host.evalIn(PID, 'window.__ew ? JSON.parse(JSON.stringify(window.__ew)) : null') as Promise<Ew | null>).catch(() => null);
    const ready = async (): Promise<boolean> => await until(15_000, () => host.registry.state(PID) === 'running' && host.isReady(PID)) && await until(5_000, async () => (await ew()) !== null);
    const openView = async (): Promise<boolean> => {
      await click(h, '.rail .ri.host[title="Home"]');
      await until(3_000, () => page<boolean>(h, `!!document.querySelector('.tile[data-id="${PID}"]')`));
      await page(h, `document.querySelector('.tile[data-id="${PID}"]')?.click(); true`);
      return until(8_000, () => host.isViewShown(PID) && !h.layer.isRaised('main'));
    };
    const granted = host.grants.get(PID)?.granted;
    const up = added && await ready() && await openView();
    check('EW-setup: the fixture runs with read_fittings and the optional write_fittings granted, its view open in the main window',
      up && granted?.esi.includes(WRITE) === true && granted.esi.includes(READ), J([added, up, granted?.esi]));
    if (!up) return finish();

    const mainWc = (): WebContents => h.mainWindow.hostView()!.webContents;
    const popWc = (): WebContents | undefined => h.popouts.hostView(PID)?.webContents;
    const b2 = (wc: WebContents | undefined): Promise<B2 | null> => (wc ? wc.executeJavaScript(B2_JS) as Promise<B2 | null> : Promise.resolve(null)).catch(() => null);
    const armedIn = (wc: WebContents): Promise<boolean> => (wc.executeJavaScript(ARMED_JS) as Promise<boolean>).catch(() => false);
    const realClick = (wc: WebContents, x: number, y: number, times = 1): void => {
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
      for (let i = 1; i <= times; i++) {
        wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: i });
        wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: i });
      }
    };
    // Keys go to the focused element of the page (the page keeps its focus: focusMain gave it). No focus call here: a window that gains the focus arms B2 again.
    const realKey = (wc: WebContents, keyCode: string): void => { wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); };
    const focusMain = async (): Promise<boolean> => { main.focus(); mainWc().focus(); const ok = await until(5_000, () => main.isFocused()); await sleep(100); return ok; };
    // A real press in the plugin's page: one write call of `mode`. Returns B2 as the page that draws it shows it first (polled every 15 ms, so `early` holds).
    const request = async (mode: 'save' | 'replace' | 'delete', wc: () => WebContents | undefined = mainWc): Promise<{ b: B2 | null; id: string }> => {
      await host.evalIn(PID, `window.__ew.mode = ${J(mode)}; true`);
      host.inputIn(PID, { type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
      host.inputIn(PID, { type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
      let b: B2 | null = null;
      for (let i = 0; i < 400 && b === null; i++) { b = await b2(wc()); if (b === null) await sleep(15); }
      return { b, id: h.prompts.current()?.item.kind === 'esiWrite' ? h.prompts.current()!.id : '' };
    };
    const lastResult = async (): Promise<unknown> => (await ew())?.results.at(-1);
    const settled = (want: string) => until(8_000, async () => J(await lastResult()) === want);
    const gone = () => until(8_000, async () => h.prompts.current() === null && (await b2(mainWc())) === null);
    // Escape helpers: the dialog's document Escape listener (KEYS_JS counts them; -1: not counted in this page), the focused element, the centre of an element
    const keys = (wc: WebContents | undefined): Promise<number> => (wc ? wc.executeJavaScript('window.__ewKeys ? window.__ewKeys.size : -1') as Promise<number> : Promise.resolve(-1)).catch(() => -1);
    const focusOf = (wc: WebContents): Promise<string> => (wc.executeJavaScript(FOCUS_JS) as Promise<string>).catch(() => '');
    const centre = (wc: WebContents, sel: string): Promise<{ x: number; y: number } | null> => (wc.executeJavaScript(`(() => { const r = document.querySelector(${J(sel)})?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`) as Promise<{ x: number; y: number } | null>).catch(() => null);
    const answered = (from: number, ids: Record<string, string>): string[] => answers.slice(from).map(a => `${ids[a.id] ?? a.id}:${String(a.decision)}:${String(a.trusted)}`);
    // PR-esiwrite-escape-off: per B2, the page's listener count before it (base), while it is on screen (open) and after it closed (after)
    const offLog: { at: string; base: number; open: number; after: number }[] = [];
    await page(h, KEYS_JS).catch(() => false);
    const base1 = await keys(mainWc());

    // ---- PR-esiwrite-drawn and PR-esiwrite-cancel-focus: B2 in the main window, Cancel focused first; a real Enter after the arming is Cancel --------------
    await focusMain();
    const r1 = await request('save');
    const open1 = await keys(mainWc());
    const tb = await page<string>(h, `(document.querySelector('.tb .ctx.rq')?.textContent ?? '').trim()`).catch(() => '');
    check('PR-esiwrite-drawn: a plugin request draws B2 in the main window with the host\'s texts, the vault\'s character name and the engine\'s names; the title bar is the request state',
      r1.b !== null && r1.id !== '' && r1.b.title === 'Save to game' && r1.b.lead === `Fixture ESI write wants to save this fitting to ${CH_NAME}:` && r1.b.ship === 'Test Hull'
        && r1.b.name === FIT.name && r1.b.confirm === 'Save to game' && r1.b.then === '' && tb === 'Confirmation · Fixture ESI write' && (await b2(popWc())) === null,
      J([r1, tb]));
    const focusFirst = r1.b?.focusCancel === true;
    await until(3_000, () => armedIn(mainWc()));
    await sleep(150);
    realKey(mainWc(), 'Enter');
    const enterCancelled = await settled(J({ status: 'cancelled' })) && await gone();
    offLog.push({ at: 'cancel-enter', base: base1, open: open1, after: await keys(mainWc()) });
    check('PR-esiwrite-cancel-focus: Cancel has the focus when B2 is drawn; a real Enter after the arming answers Cancel: cancelled, nothing written',
      focusFirst && enterCancelled && writes.length === 0, J([r1.b?.focusCancel, await lastResult(), writes]));

    // ---- PR-esiwrite-escape: a replace names the old fitting and its ship; a real Escape is Cancel ---------------------------------------------
    await focusMain();
    const r2 = await request('replace');
    const open2 = await keys(mainWc());
    await until(3_000, () => armedIn(mainWc()));
    realKey(mainWc(), 'Escape');
    const escCancelled = await settled(J({ status: 'cancelled' })) && await gone();
    offLog.push({ at: 'escape', base: base1, open: open2, after: await keys(mainWc()) });
    check('PR-esiwrite-escape: a replace says which fitting goes (its name and ship); a real Escape answers Cancel: cancelled, nothing written',
      r2.b !== null && r2.b.then === `Then deletes ‘Old test fit’ (Old Test Hull) from ${CH_NAME}.` && r2.b.confirm === 'Save and delete old' && escCancelled && writes.length === 0,
      J([r2.b?.then, await lastResult(), writes]));

    // ---- PR-esiwrite-armed: a real double click before the arming does not confirm; a real press after it saves, exactly once ------------------------------
    await focusMain();
    const r3 = await request('save');
    const open3 = await keys(mainWc());
    const wasEarly = r3.b?.early === true && r3.b.armed === 'false';
    if (r3.b) realClick(mainWc(), r3.b.cx, r3.b.cy, 2);
    await sleep(400);
    const afterEarly = { writes: writes.length, result: await lastResult(), cur: h.prompts.current()?.id ?? '', b: await b2(mainWc()) };
    check('PR-esiwrite-armed: a real double click on the confirm button within 500 ms of the drawing does not confirm: B2 stays, nothing written, the call is open',
      wasEarly && afterEarly.writes === 0 && afterEarly.result === 'pending' && afterEarly.cur === r3.id && afterEarly.b !== null && afterEarly.b.busy === false, J([r3.b, afterEarly]));
    await until(3_000, () => armedIn(mainWc()));
    await sleep(150);
    const at = await b2(mainWc());
    if (at) realClick(mainWc(), at.cx, at.cy);
    const saved = await settled(J({ status: 'saved', fittingId: 500_001 })) && await gone();
    offLog.push({ at: 'save', base: base1, open: open3, after: await keys(mainWc()) });
    if (at) realClick(mainWc(), at.cx, at.cy); // a second press where the button was: B2 is gone, nothing more is written
    await sleep(300);
    check('PR-esiwrite-armed: a real press after the arming saves: exactly one write reached the fake, the plugin got saved, B2 closed',
      saved && J(writes) === J([{ method: 'esi.saveFitting', characterId: CH }]), J([await lastResult(), writes]));

    // ---- PR-esiwrite-plugin-reload: the plugin's page reloads while B2 is open --------------------------------------------------------------------------
    await focusMain();
    const n0 = writes.length;
    const boot0 = (await ew())?.boot;
    const r4 = await request('save');
    const open4 = await keys(mainWc());
    void host.evalIn(PID, 'setTimeout(() => location.reload(), 0); true').catch(() => {});
    const reloadGone = await gone();
    offLog.push({ at: 'plugin-reload', base: base1, open: open4, after: await keys(mainWc()) });
    const back = await until(15_000, async () => { const s = await ew(); return s !== null && s.boot !== boot0; }) && await ready();
    check('PR-esiwrite-plugin-reload: the plugin\'s page reloads while B2 is open: B2 goes and nothing is written',
      r4.b !== null && reloadGone && back && writes.length === n0, J([r4.b !== null, reloadGone, back, writes.length - n0]));

    // ---- PR-esiwrite-host-reload: the host page reloads while B2 is open: drawn again, disarmed again, Cancel focused; then cancelled -----------------------
    await openView();
    await focusMain();
    const r5 = await request('save');
    await page(h, 'window.__ewOld = true; true'); // gone once the page has reloaded: the B2 polled below is the new page's
    mainWc().reload();
    const reloaded = await until(10_000, async () => await page<boolean>(h, `!window.__ewOld && document.body.dataset.booted === 'true'`).catch(() => false));
    let again: B2 | null = null;
    for (let i = 0; i < 1000 && again === null; i++) { again = await b2(mainWc()); if (again === null) await sleep(15); }
    const earlyAgain = again?.early === true && again.armed === 'false' && again.focusCancel === true;
    if (again) realClick(mainWc(), again.cx, again.cy);
    await sleep(400);
    const stillOpen = h.prompts.current()?.id === r5.id && writes.length === n0 && (await lastResult()) === 'pending';
    await until(3_000, () => armedIn(mainWc()));
    // A real press on Cancel (this case pressed the early confirm button first; Escape after an early press has its own case below, PR-esiwrite-early-escape)
    const cancelAt = await mainWc().executeJavaScript(`(() => { const r = document.querySelector('.scrim .dlg [data-t="esiw-cancel"]')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`).catch(() => null) as { x: number; y: number } | null;
    if (cancelAt) realClick(mainWc(), cancelAt.x, cancelAt.y);
    const hostCancelled = await settled(J({ status: 'cancelled' })) && await gone();
    check('PR-esiwrite-host-reload: the host page reloads while B2 is open: B2 is drawn again disarmed with Cancel focused, an early real press does not confirm, Cancel cancels; nothing written',
      r5.b !== null && reloaded && earlyAgain && stillOpen && hostCancelled && writes.length === n0, J([reloaded, again, stillOpen, await lastResult(), writes.length - n0]));
    if (h.prompts.current() !== null) { h.prompts.cancel(PID); await gone(); } // a failed case leaves no B2 open for the next one (its call would be rate_limited)

    // ---- PR-esiwrite-host-reload-escape: after the host page reloads while B2 is open, a real Escape is Cancel ----------------------------------------------
    // The key goes to the page's focused element (Cancel, drawn focused); the test focuses the page's webContents and waits for the focus re-arm first.
    // Finding: the older host-reload case pressed Escape AFTER an early real press on the disarmed confirm button. That press took the keyboard focus
    // off Cancel (document.activeElement was the body, measured: the dimmed button takes no pointer, so the press landed on the footer), and B2's Escape
    // handler listened on the dialog, so that Escape did nothing. It was not the reload and not the test display's focus (document.hasFocus() was true at
    // once, and Escape also works without webContents.focus()). This case presses no early button, so Escape finds Cancel focused. A later fix changed the product:
    // the early press keeps the focus on Cancel and B2's Escape listens on the document; PR-esiwrite-early-escape and PR-esiwrite-escape-body (next) cover it.
    await openView();
    await focusMain();
    const r5b = await request('save');
    await page(h, 'window.__ewOld = true; true');
    mainWc().reload();
    const reloaded2 = await until(10_000, async () => await page<boolean>(h, `!window.__ewOld && document.body.dataset.booted === 'true'`).catch(() => false));
    let again2: B2 | null = null;
    for (let i = 0; i < 1000 && again2 === null; i++) { again2 = await b2(mainWc()); if (again2 === null) await sleep(15); }
    const hadFocus = await mainWc().executeJavaScript('document.hasFocus()').catch(() => null);
    mainWc().focus();
    const gotFocus = await until(5_000, async () => (await mainWc().executeJavaScript('document.hasFocus()').catch(() => false)) === true);
    await until(3_000, () => armedIn(mainWc()));
    await sleep(150);
    const escFocus = await mainWc().executeJavaScript(`document.activeElement?.getAttribute('data-t') ?? ''`).catch(() => '');
    realKey(mainWc(), 'Escape');
    const escAfterReload = await settled(J({ status: 'cancelled' })) && await gone();
    check('PR-esiwrite-host-reload-escape: the host page reloads while B2 is open: once the page has the window\'s focus (webContents.focus(), the arming over) a real Escape answers Cancel: cancelled, nothing written',
      r5b.b !== null && reloaded2 && again2 !== null && again2.focusCancel && gotFocus && escFocus === 'esiw-cancel' && escAfterReload && writes.length === n0,
      J([reloaded2, again2?.focusCancel, hadFocus, gotFocus, escFocus, await lastResult(), writes.length - n0]));
    if (h.prompts.current() !== null) { h.prompts.cancel(PID); await gone(); }

    // ---- PR-esiwrite-early-escape: an early real press on the confirm button leaves the focus on Cancel; a real Escape right after it is Cancel --------
    // The finding above, now with the early press: the press is swallowed (nothing written, the dialog stays), Cancel keeps the focus, and Escape (never armed)
    // answers at once, inside the confirm button's 500 ms.
    await until(10_000, () => booted(h));
    await openView();
    await focusMain();
    await page(h, KEYS_JS).catch(() => false); // the host page reloaded twice: count again from here
    const base2 = await keys(mainWc());
    const a8 = answers.length;
    const r8 = await request('save');
    const early8 = r8.b?.early === true && r8.b.armed === 'false' && r8.b.focusCancel;
    if (r8.b) realClick(mainWc(), r8.b.cx, r8.b.cy);
    await sleep(150);
    const pressed8 = { focus: await focusOf(mainWc()), open: (await b2(mainWc())) !== null, result: await lastResult(), writes: writes.length - n0, keys: await keys(mainWc()) };
    realKey(mainWc(), 'Escape');
    const earlyEsc = await settled(J({ status: 'cancelled' })) && await gone();
    offLog.push({ at: 'early-escape', base: base2, open: pressed8.keys, after: await keys(mainWc()) });
    const ans8 = answered(a8, { [r8.id]: 'r8' });
    check('PR-esiwrite-early-escape: a real press on the confirm button within its 500 ms does not count and leaves the focus on Cancel (B2 stays, nothing written); a real Escape then answers Cancel once: cancelled, nothing written',
      r8.b !== null && early8 && pressed8.focus === 'esiw-cancel' && pressed8.open && pressed8.result === 'pending' && pressed8.writes === 0 && earlyEsc && writes.length === n0
        && J(ans8) === J(['r8:deny:true']), J([r8.b?.early, r8.b?.armed, r8.b?.focusCancel, pressed8, await lastResult(), ans8, writes.length - n0]));
    if (h.prompts.current() !== null) { h.prompts.cancel(PID); await gone(); }

    // ---- PR-esiwrite-escape-body: with the focus on the page body, a real Escape still answers Cancel; a script's Escape does not ---------------------
    // A real click on B2's lead (text, nothing focusable) takes the focus to the page body, as any press beside a button does. First a resize draws B2 again
    // (disarmed, Cancel focused): its Escape listener is replaced, not added. A late real Escape after the close must meet no B2 listener.
    await focusMain();
    const a9 = answers.length;
    const r9 = await request('save');
    const open9 = await keys(mainWc());
    const size0 = main.getContentSize();
    await page(h, `(() => { const d = document.querySelector('[data-t="esiw-dialog"]'); if (d) d.dataset.ewOld = '1'; return true; })()`).catch(() => false);
    main.setContentSize(size0[0] + 40, size0[1]);
    const redrawn = await until(3_000, async () => await page<boolean>(h, `(() => { const d = document.querySelector('[data-t="esiw-dialog"]'); return !!d && d.dataset.ewOld !== '1'; })()`).catch(() => false));
    const redraw9 = await keys(mainWc());
    main.setContentSize(size0[0], size0[1]);
    await until(3_000, () => { const s = main.getContentSize(); return s[0] === size0[0] && s[1] === size0[1]; });
    await sleep(400); // B2 draws again for the old size (the resize is debounced 150 ms)
    const back9 = await keys(mainWc());
    await until(3_000, () => armedIn(mainWc()));
    const lead = await centre(mainWc(), '.scrim .dlg [data-t="esiw-lead"]');
    if (lead) realClick(mainWc(), lead.x, lead.y);
    await sleep(150);
    const focus9 = await focusOf(mainWc());
    await mainWc().executeJavaScript(`(() => { const s = document.querySelector('[data-t="esiw-dialog"]')?.parentElement;
      for (const t of [document.body, document, s]) t?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`).catch(() => false);
    await sleep(300);
    const synth9 = { answers: answers.length - a9, open: (await b2(mainWc())) !== null, result: await lastResult() };
    realKey(mainWc(), 'Escape');
    const bodyEsc = await settled(J({ status: 'cancelled' })) && await gone();
    const after9 = await keys(mainWc());
    offLog.push({ at: 'escape-body', base: base2, open: open9, after: after9 }, { at: 'resize-redraw', base: base2, open: redraw9, after: after9 }, { at: 'resize-back', base: base2, open: back9, after: after9 });
    const ans9 = answered(a9, { [r9.id]: 'r9' });
    check('PR-esiwrite-escape-body: a real click on B2\'s text takes the focus to the page body; Escapes a script dispatches at the body, the document and the scrim answer nothing; a real Escape then answers Cancel once: cancelled, nothing written',
      r9.b !== null && redrawn && focus9 === 'body' && synth9.answers === 0 && synth9.open && synth9.result === 'pending' && bodyEsc && writes.length === n0 && J(ans9) === J(['r9:deny:true']),
      J([redrawn, focus9, synth9, await lastResult(), ans9, writes.length - n0]));
    await focusMain();
    const esc9 = await page<number>(h, 'window.__ewEsc.length').catch(() => -1);
    const a9b = answers.length;
    realKey(mainWc(), 'Escape');
    await sleep(300);
    const late9 = { answers: answers.length - a9b, seen: await page<boolean[]>(h, `window.__ewEsc.slice(${esc9})`).catch(() => null), cur: h.prompts.current()?.id ?? '', result: await lastResult() };
    check('PR-esiwrite-escape-body: a late real Escape after the close meets no B2 listener (it reaches the window not prevented) and answers nothing',
      esc9 >= 0 && J(late9.seen) === J([false]) && late9.answers === 0 && late9.cur === '' && J(late9.result) === J({ status: 'cancelled' }), J(late9));
    if (h.prompts.current() !== null) { h.prompts.cancel(PID); await gone(); }

    // ---- PR-esiwrite-grant-change: the plugin's grant changes while B2 is open; its page stays ------------------------------------------------------------
    await until(10_000, () => booted(h));
    await openView();
    await focusMain();
    const boot1 = (await ew())?.boot;
    const r6 = await request('save');
    const open6 = await keys(mainWc());
    const rec = host.grants.get(PID)!;
    host.grants.set({ ...rec, granted: { ...rec.granted, characters: 'selected', selected: [CH] } }); // the same character, another grant: any change cancels
    const grantGone = await gone() && await settled(J({ status: 'cancelled' }));
    offLog.push({ at: 'grant-change', base: base2, open: open6, after: await keys(mainWc()) });
    const sameBoot = (await ew())?.boot === boot1;
    host.grants.set(rec);
    check('PR-esiwrite-grant-change: a change of the plugin\'s grant while B2 is open cancels it (the page did not reload); nothing written',
      r6.b !== null && grantGone && sameBoot && writes.length === n0, J([r6.b !== null, grantGone, sameBoot, await lastResult(), writes.length - n0]));

    // ---- PR-esiwrite-popout: requested from the plugin's own pop-out, B2 is drawn there; a real press there saves ---------------------------------------
    void h.popouts.open(PID).catch(() => {});
    const popUp = await until(10_000, () => h.popouts.isOpen(PID)) && await until(10_000, async () => { const wc = popWc(); return !!wc && !wc.isLoading() && await wc.executeJavaScript('document.body.dataset.booted').catch(() => '') === 'true'; });
    const pw = h.popouts.window(PID);
    pw?.setContentSize(720, 560);
    await until(5_000, () => { const b = pw?.getContentBounds(); return !!b && b.width === 720 && b.height === 560; });
    pw?.focus();
    popWc()?.focus();
    const popFocused = await until(5_000, () => pw?.isFocused() === true);
    await popWc()?.executeJavaScript(KEYS_JS).catch(() => false);
    const popBase = await keys(popWc());
    const r7 = await request('save', popWc);
    const open7 = await keys(popWc());
    const inMain = await b2(mainWc());
    const pwc = popWc();
    if (pwc) await until(3_000, () => armedIn(pwc));
    await sleep(150);
    const atPop = await b2(pwc);
    if (pwc && atPop) realClick(pwc, atPop.cx, atPop.cy);
    const popSaved = await until(8_000, async () => J(await lastResult()) === J({ status: 'saved', fittingId: 500_002 }));
    await until(5_000, async () => h.prompts.current() === null && (await b2(popWc())) === null);
    offLog.push({ at: 'popout-save', base: popBase, open: open7, after: await keys(popWc()) });
    check('PR-esiwrite-popout: from the plugin\'s own 720x560 pop-out B2 is drawn there (not in the main window); a real press there after the arming saves once',
      popUp && popFocused && r7.b !== null && r7.b.title === 'Save to game' && inMain === null && popSaved && writes.length === n0 + 1 && writes.at(-1)?.method === 'esi.saveFitting',
      J([popUp, popFocused, r7.b !== null, inMain !== null, await lastResult(), writes.length - n0]));

    // ---- PR-esiwrite-notice: the plugin's own pop-out is under 480x400: the notice, not the dialog; Show request answers it in the main window ----
    // What the user sees in the small pop-out: the dialog's title, "Drawn by EVE-Cyno", the design's words, one button; no confirm and no cancel there.
    // Show request (a real press) moves the question to the main window, where B2 is drawn as always; a real press on Cancel there answers it.
    const n1 = writes.length;
    pw?.setContentSize(400, 300);
    await until(5_000, () => { const b = pw?.getContentBounds(); return !!b && b.width === 400 && b.height === 300; });
    await sleep(300);
    await host.evalIn(PID, `window.__ew.mode = 'save'; true`);
    host.inputIn(PID, { type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
    host.inputIn(PID, { type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
    const NOTICE_JS = `(() => { const d = document.querySelector('.scrim .dlg[data-t="esiw-notice"]'); if (!d) return null;
      const bs = [...d.querySelectorAll('.btn')].map(b => b.textContent.trim()), r = d.querySelector('.dlg-f .btn')?.getBoundingClientRect();
      return { head: (d.querySelector('.dlg-h')?.firstChild?.nextSibling?.textContent ?? '').trim(), by: (d.querySelector('.dlg-h .r')?.textContent ?? '').trim(),
        lead: (d.querySelector('.lead')?.textContent ?? '').trim(), buttons: bs, confirm: !!document.querySelector('[data-t="esiw-confirm"], [data-t="esiw-cancel"]'),
        cx: r ? r.left + r.width / 2 : 0, cy: r ? r.top + r.height / 2 : 0, w: window.innerWidth, h: window.innerHeight }; })()`;
    type Notice = { head: string; by: string; lead: string; buttons: string[]; confirm: boolean; cx: number; cy: number; w: number; h: number };
    const noticeIn = (wc: WebContents | undefined): Promise<Notice | null> => (wc ? wc.executeJavaScript(NOTICE_JS) as Promise<Notice | null> : Promise.resolve(null)).catch(() => null);
    let nt: Notice | null = null;
    for (let i = 0; i < 400 && nt === null; i++) { nt = await noticeIn(popWc()); if (nt === null) await sleep(15); }
    const cur = h.prompts.current();
    const inMainBefore = await b2(mainWc());
    check('PR-esiwrite-notice: from the plugin\'s own pop-out under 480x400 the request draws the notice there, not B2: the dialog\'s title, "Drawn by EVE-Cyno", the board\'s words, Show request alone; the main window draws nothing yet, nothing is written, the call is open',
      nt !== null && nt.head === 'Save to game' && nt.by === 'Drawn by EVE-Cyno' && nt.lead === 'This window is too small to show the request. Answer it in the EVE-Cyno window.'
        && J(nt.buttons) === J(['Show request']) && !nt.confirm && nt.w < 480 && cur?.item.kind === 'esiWrite' && inMainBefore === null && writes.length === n1 && (await lastResult()) === 'pending',
      J([nt, cur?.item.kind, inMainBefore !== null, writes.length - n1, await lastResult()]));
    const npc = popWc();
    // The notice has no Cancel and takes no Escape: no B2 listener while it shows, and a real Escape in the pop-out answers nothing
    const noticeKeys = await keys(npc);
    const aN = answers.length;
    if (npc) realKey(npc, 'Escape');
    await sleep(300);
    const noticeEsc = { keys: noticeKeys, answers: answers.length - aN, up: (await noticeIn(popWc())) !== null, result: await lastResult(), cur: h.prompts.current()?.id === cur?.id };
    await sleep(400); // the notice's own 500 ms gate (arm() in showNotice): 700 ms with the Escape above
    if (npc && nt) realClick(npc, nt.cx, nt.cy);
    let noticeMain: B2 | null = null;
    for (let i = 0; i < 400 && noticeMain === null; i++) { noticeMain = await b2(mainWc()); if (noticeMain === null) await sleep(15); }
    const noticeUp = (await noticeIn(popWc())) !== null; // the notice stays while the request is open: it closes when the request is answered in the main window
    await focusMain();
    const openN = await keys(mainWc());
    await until(3_000, () => armedIn(mainWc()));
    const cancelBtn = await mainWc().executeJavaScript(`(() => { const r = document.querySelector('.scrim .dlg [data-t="esiw-cancel"]')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`).catch(() => null) as { x: number; y: number } | null;
    if (cancelBtn) realClick(mainWc(), cancelBtn.x, cancelBtn.y);
    const noticeCancelled = await settled(J({ status: 'cancelled' })) && await gone();
    const noticeGone = await until(5_000, async () => (await noticeIn(popWc())) === null);
    offLog.push({ at: 'notice-main-cancel', base: base2, open: openN, after: await keys(mainWc()) });
    check('PR-esiwrite-notice: a real press on Show request draws B2 in the main window (the notice stays, the request is open, nothing written); Cancel there answers it: cancelled, the notice goes, nothing written',
      nt !== null && noticeMain !== null && noticeMain.title === 'Save to game' && noticeUp && noticeGone && cancelBtn !== null && noticeCancelled && writes.length === n1, J([noticeMain !== null, noticeGone, await lastResult(), writes.length - n1]));
    if (h.prompts.current() !== null) { h.prompts.cancel(PID); await gone(); }
    const AT = ['cancel-enter', 'escape', 'save', 'plugin-reload', 'early-escape', 'escape-body', 'resize-redraw', 'resize-back', 'grant-change', 'popout-save', 'notice-main-cancel'];
    check('PR-esiwrite-escape-off: B2\'s Escape listener on the document is there while each B2 is on screen (one, also after a resize redraw) and gone after every close (Enter, Escape, save, plugin reload, early press then Escape, body Escape, grant change, pop-out save, Cancel after Show request); the B2-9 notice has none, and a real Escape there answers nothing',
      J(offLog.map(o => o.at)) === J(AT) && offLog.every(o => o.base >= 0 && o.open === o.base + 1 && o.after === o.base)
        && noticeEsc.keys === popBase && noticeEsc.answers === 0 && noticeEsc.up && noticeEsc.result === 'pending' && noticeEsc.cur, J([offLog, popBase, noticeEsc]));
    h.popouts.close(PID);
    await until(5_000, () => !h.popouts.isOpen(PID));
  } catch (e) {
    check('EW-no-throw', false, String((e as Error)?.message ?? e));
  }
  return finish();

  function finish(): void {
    clearTimeout(timer);
    (cynod as { call: unknown }).call = realCall;
    unwrapAnswer?.();
    done(failed.length === 0, failed.join(' | '));
  }
}
