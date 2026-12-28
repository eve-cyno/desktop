// --test=ui-privacy (test builds only): Settings > Privacy  through the real host calls and the real main page.
// Fixtures: `privacy` (one of each revocable permission; two copies, one with its game-logs part denied), `clipboard` (a stub port stands in for the
// system clipboard: nothing here reads or writes it), `ui` (declares nothing) and `echo` with `echoclient` (a service provider and its consumer: the Services
// row). The vault is three fake pilots (nameguard knows them); nothing here prints a name or an id.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { installNameGuard } from './nameguard';
import { ScriptedPrompter, ensureGrant } from './grants';
import type { GrantRecord } from './grants';
import { emptyGranted } from './grants';
import { storageFor } from './storage';
import { scopeLabel } from './permtext';
import { loaded, page, reporter, until, booted, clearWindowSpots, clearUninstallRecords, click, clickG, clickArmed, centerOf, mouse, cursorJs, cursorOk, pressEarly, early, FIXTURE, type CursorReport } from './testmode-ui';
import type { StartProduct } from './testmode-tray';
import { copyPlugin, done } from './testmodes';
import { optPrivacyChecks, optPrivacyLatteChecks } from './testmode-optprivacy';
import { optLivePrivacyChecks } from './testmode-optlive';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const PRIV = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.privacy');
const CLIP = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.clipboard');
const PILOTS = [{ id: 7101, name: 'Pilot One' }, { id: 7102, name: 'Pilot Two' }, { id: 7103, name: 'Pilot Three' }];
const N7 = 'EVE-Cyno gives each plugin its own stable key for every character and window: the same character always gives one plugin the same key, and another plugin a different one. A plugin can remember a layout per character without learning who the character is.';
const SCOPES = ['esi-location.read_location.v1', 'esi-location.read_online.v1'];
const HINT = 'Text only, at most 16 KiB, while the switch is on. Nothing during a sign-in, never from a password manager.';

export async function runUiPrivacyTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const leaks = installNameGuard();
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  try {
    clearWindowSpots();
    clearUninstallRecords();
    const run = Date.now().toString(36);
    const ALPHA = `dev.evecyno.test.pva${run}`, BETA = `dev.evecyno.test.pvb${run}`, CLIPID = `dev.evecyno.test.pvc${run}`, UIID = `dev.evecyno.test.pvu${run}`;
    const rename = (dir: string, name: string): void => {
      const f = path.join(dir, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      m.name = name;
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
    };
    const alphaDir = copyPlugin(PRIV, ALPHA); rename(alphaDir, 'Pv Alpha');
    const betaDir = copyPlugin(PRIV, BETA); rename(betaDir, 'Pv Beta');
    const clipDir = copyPlugin(CLIP, CLIPID); rename(clipDir, 'Pv Clip');
    const uiDir = copyPlugin(FIXTURE, UIID); rename(uiDir, 'Pv Plain');
    let stubReads = 0;
    const clipboardPort = { readText: async () => { stubReads++; return ''; }, hasHint: async () => false };
    const h = await start({ hidden: false, dirs: [], clipboardPort, characters: () => PILOTS });
    const host = h.host;
    const J = JSON.stringify;
    const q = <T>(js: string) => page<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const call = <T>(m: string, p: unknown = {}) => q<{ ok: boolean; v: T; code?: string }>(`window.evecyno.call(${J(m)}, ${J(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    const sizeTo = async (w: number, hh: number, mode: string): Promise<boolean> => {
      h.main()!.setBounds({ ...h.main()!.getBounds(), width: w, height: hh });
      return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
    };
    await sizeTo(1280, 760, 'g3');

    // ---- the plugins: Alpha (everything granted), Beta (a denied update: the game-logs part is not granted), Clip, Plain (declares nothing) ------------------
    const preGrant = async (id: string): Promise<void> => { await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(id)!, {}); };
    check('UI-pv-add', host.registry.addPluginDir(alphaDir).ok === true && host.registry.addPluginDir(clipDir).ok === true && host.registry.addPluginDir(uiDir).ok === true);
    // Beta's record exists first, as a denied version of the same manifest with every part but the game logs: it is not asked again by itself
    const betaM = JSON.parse(fs.readFileSync(path.join(betaDir, 'plugin.json'), 'utf8')) as { version: string; permissions: { esi: string[]; network: string[] } };
    const betaRec: GrantRecord = {
      pluginId: BETA, version: betaM.version, decidedAt: '2026-01-01T00:00:00Z', deniedVersion: betaM.version, background: true,
      granted: { ...emptyGranted(), characters: 'all', esi: betaM.permissions.esi, network: betaM.permissions.network },
    };
    host.grants.set(betaRec);
    check('UI-pv-add-beta', host.registry.addPluginDir(betaDir).ok === true);
    await preGrant(ALPHA); await preGrant(CLIPID); await preGrant(UIID);
    await host.registry.activate(ALPHA); await host.registry.activate(CLIPID);
    check('UI-pv-fixture', await until(10_000, () => host.isReady(ALPHA)) && await until(10_000, () => host.clipboard.holds(CLIPID)) && host.grants.get(ALPHA)?.granted.network.length === 2);

    const openPage = async (): Promise<boolean> => (await click(h, '.rail .ri.host[title="Settings"]')) && (await until(5_000, () => exists('.snav .si[data-page="privacy"]')))
      && (await click(h, '.snav .si[data-page="privacy"]')) && (await until(5_000, () => exists('.spage .slab[data-plugin]')));
    const slab = (id: string) => `.spage .slab[data-plugin="${id}"]`;
    const rowOf = (id: string, kind: string) => `${slab(id)} .pr2[data-kind="${kind}"]`;
    const linkText = (id: string, kind: string) => text1(`${rowOf(id, kind)} .lnk`);
    const valueOf = (id: string, kind: string) => q<string>(`document.querySelector(${J(rowOf(id, kind))})?.children[1]?.textContent.trim() ?? ''`);
    // A revoked Hosts or Permissions row names its item first and says "Revoked by you" under it (optional permissions design); the other kinds read just "Revoked by you".
    const revokedNamed = async (id: string, kind: string, named: string): Promise<boolean> => (await valueOf(id, kind)) === `${named}Revoked by you`;
    const slabText = (id: string) => q<string[]>(`[...document.querySelectorAll(${J(slab(id) + ' .pr2, ' + slab(id) + ' > .stl')})].map(e => e.textContent.trim().replace(/\\s+/g, ' '))`);

    check('UI-pv-open', await openPage() && (await text1('.snav .si.on')) === 'Privacy' && (await text1('.spage h1')) === 'Privacy' && !(await q<boolean>(`document.querySelector('.snav .si[data-page="privacy"]').hidden`)));

    // ---- the intro sentence, once at the top ----------------------------------------------------------------------------------------------------------
    check('UI-pv-key-sentence', (await count('.spage .note')) === 1 && (await text1('.spage .note')) === N7 && (await q<boolean>(`!!document.querySelector('.spage .note svg use[href="#i-key"]') && document.querySelector('.spage .note').nextElementSibling.tagName === 'DIV'`)));

    // ---- one slab per plugin in home order, only declared rows ----------------------------------------------------------------------------------------
    check('UI-pv-order-set', (await call('home.reorder', { ids: [CLIPID, ALPHA, UIID, BETA] })).ok && await until(5_000, async () => J(await q<string[]>(`[...document.querySelectorAll('.spage .slab[data-plugin]')].map(s => s.dataset.plugin)`)) === J([CLIPID, ALPHA, UIID, BETA])));
    check('UI-pv-slabs', (await count('.spage .slab[data-plugin]')) === 4 && (await q<boolean>(`[...document.querySelectorAll('.spage .slab[data-plugin]')].every(s => [...s.classList].some(c => /^c-/.test(c)) && [...s.querySelector('.pn2').classList].some(c => /^c-/.test(c)))`))
      && J(await texts(`${slab(ALPHA)} .pr2 .lbl`)) === J(['Characters', 'Permissions', 'Hosts', 'Game logs', 'Background'])
      && J(await texts(`${slab(BETA)} .pr2 .lbl`)) === J(['Characters', 'Permissions', 'Hosts', 'Game logs', 'Background'])
      && J(await texts(`${slab(CLIPID)} .pr2 .lbl`)) === J(['Clipboard']) && (await count(`${slab(UIID)} .pr2`)) === 0 && (await text1(`${slab(ALPHA)} .pn2`)) === 'Pv Alpha',
      J(await texts(`${slab(ALPHA)} .pr2 .lbl`)));
    check('UI-pv-values', J(await q<string[]>(`[...document.querySelectorAll(${J(rowOf(ALPHA, 'characters') + ' .chips2 .tag')})].map(t => t.textContent)`)) === J(['All 3'])
      && (await valueOf(ALPHA, 'esi')) === SCOPES.map(scopeLabel).join(', ') && (await valueOf(ALPHA, 'network')) === 'data.eve-cyno.dev, zkillboard.com' && (await valueOf(ALPHA, 'background')) === 'Keeps running without its view', await valueOf(ALPHA, 'esi'));

    // ---- Revoke shows on hover or focus and is reachable with Tab ------------------------------------------------------------------------------------
    const op = (sel: string) => q<string>(`getComputedStyle(document.querySelector(${J(sel)})).opacity`);
    const revNet = `${rowOf(ALPHA, 'network')} .lnk.bad`;
    await mouse.move(h, 2, 2);
    check('UI-pv-revoke-reveal-hidden', (await op(revNet)) === '0' && (await q<number>(`document.querySelector(${J(revNet)}).tabIndex`)) === 0 && (await text1(revNet)) === 'Revoke');
    await q<boolean>(`(document.querySelector(${J(rowOf(ALPHA, 'esi') + ' .lnk.bad')}).focus(), true)`);
    h.mainWindow.hostView()!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    h.mainWindow.hostView()!.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    check('UI-pv-revoke-reveal-tab', await until(3_000, async () => (await q<boolean>(`document.activeElement === document.querySelector(${J(revNet)})`)) && (await op(revNet)) === '1'));
    await q<boolean>(`(document.activeElement.blur(), true)`);
    const c = await centerOf(h, rowOf(ALPHA, 'network'));
    if (c) await mouse.move(h, c.x, c.y);
    check('UI-pv-revoke-reveal-hover', !!c && await until(3_000, async () => (await op(revNet)) === '1'));
    await mouse.move(h, 2, 2);

    // ---- a Hosts revoke: the confirm, Cancel, Revoke ---------------------------------------------------------------------------------------------------
    const cfm = `${slab(ALPHA)} .menu.cfm`;
    await click(h, revNet);
    check('UI-pv-revoke-hosts-confirm', await until(3_000, () => exists(cfm)) && (await text1(`${cfm} .cfm-b b`)) === 'Revoke 2 hosts for Pv Alpha?' && (await text1(`${cfm} .cfm-b`)).includes('It can no longer contact them.')
      && !(await exists(`${cfm} .rnote`)) && J(await texts(`${cfm} .cfm-f .btn`)) === J(['Cancel', 'Revoke']) && (await text1(`${cfm} .mh`)) === 'Revoke');
    check('UI-pv-revoke-hosts-cancel', await click(h, `${cfm} .cfm-f .btn`) && await until(3_000, async () => !(await exists(cfm))) && host.grants.get(ALPHA)?.granted.network.length === 2 && host.grants.get(ALPHA)?.revoked === undefined
      && (await valueOf(ALPHA, 'network')) === 'data.eve-cyno.dev, zkillboard.com');
    // One word for one thing, the confirm of the ESI row says permissions, not scopes
    await click(h, `${rowOf(ALPHA, 'esi')} .lnk.bad`);
    check('UI-pv-revoke-esi-confirm-word', await until(3_000, () => exists(cfm)) && (await text1(`${cfm} .cfm-b b`)) === 'Revoke permissions for Pv Alpha?', await text1(`${cfm} .cfm-b b`));
    await click(h, `${cfm} .cfm-f .btn`);
    await until(3_000, async () => !(await exists(cfm)));
    // Cancel and Escape work at once; Revoke is armed 500 ms after the confirm opens (a click, Enter or Space before that does
    // nothing), then the revoke runs
    const openRev = `document.querySelector(${J(revNet)}).click()`, unchanged = () => host.grants.get(ALPHA)?.revoked === undefined && host.grants.get(ALPHA)?.granted.network.length === 2;
    const pvCancelAt = await pressEarly(h, openRev, `${cfm} .cfm-f .btn:not(.bad)`, 'b.click();');
    check('UI-pv-revoke-cancel-at-once', early(pvCancelAt) && await until(3_000, async () => !(await exists(cfm))) && unchanged(), String(pvCancelAt));
    const pvEscAt = await pressEarly(h, openRev, `${cfm} .cfm-f .btn:not(.bad)`, `b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`);
    check('UI-pv-revoke-escape-at-once', early(pvEscAt) && await until(3_000, async () => !(await exists(cfm))) && unchanged(), String(pvEscAt));
    const startsBefore = host.registry.state(ALPHA);
    const pvEarly = await pressEarly(h, openRev, `${cfm} .cfm-f .btn.bad`);
    await sleep(150);
    check('UI-pv-revoke-armed-early', early(pvEarly) && (await exists(cfm)) && unchanged() && (await valueOf(ALPHA, 'network')) === 'data.eve-cyno.dev, zkillboard.com', String(pvEarly));
    check('UI-pv-revoke-hosts', await clickArmed(h, `${cfm} .cfm-f .btn.bad`) && await until(10_000, async () => (await revokedNamed(ALPHA, 'network', 'data.eve-cyno.dev, zkillboard.com')) && (await linkText(ALPHA, 'network')) === 'Allow')
      && JSON.stringify(host.grants.get(ALPHA)?.revoked) === '["network"]' && host.grants.get(ALPHA)?.granted.network.length === 0 && startsBefore === 'running' && await until(10_000, () => Promise.resolve(host.registry.state(ALPHA) === 'running')));

    // ---- game logs: allowed with Revoke, not granted with Allow (the prompt; a No leaves it revoked), revoked with Allow -----------------------------------------------------------
    const lines = await slabText(ALPHA);
    check('UI-pv-logs-allowed', (await valueOf(ALPHA, 'gamelogs')) === 'Allowed' && (await linkText(ALPHA, 'gamelogs')) === 'Revoke' && lines.includes('Only the gamelogs folder.') && (await op(`${rowOf(ALPHA, 'gamelogs')} .lnk`)) === '1');
    check('UI-pv-logs-not-granted', (await valueOf(BETA, 'gamelogs')) === 'Not granted' && (await linkText(BETA, 'gamelogs')) === 'Allow' && (await slabText(BETA)).includes('Pv Beta asks for it; Allow opens the permission prompt.'));
    const quietPrompt = async (): Promise<boolean> => await until(10_000, async () => h.prompts.current() === null && await q<boolean>(`!document.querySelector('.scrim')`));
    // Answers No: the dialog's `.btn.n` ("Deny" on a first ask, "Keep <version>" on an update).
    const answer = async (id: string, _no: 'Deny'): Promise<boolean> => {
      if (!(await until(10_000, () => Promise.resolve(h.prompts.current()?.pluginId === id))) || !(await until(5_000, () => exists('.scrim .dlg')))) return false;
      await sleep(650); // a new dialog ignores its buttons for 500 ms
      const ok = await q<boolean>(`(() => { const b = document.querySelector('.dlg-f .btn.n'); if (!b) return false; b.click(); return true; })()`);
      return ok && await quietPrompt();
    };
    // The Allow of a not-granted row is Reconsider (`plugin.review`): it clears the denial, and the ask that follows is an ordinary update. A fixture reads as bundled in a
    // test build and Beta never held the game logs, so a No there keeps Beta running with the game logs revoked, no denied version (since 2026-11-06,
    // docs/platform-notes.md "A Deny of a new kind keeps a bundled plugin running"): the row then reads "Revoked by you" with Allow.
    await clickG(h, `${rowOf(BETA, 'gamelogs')} .lnk`);
    check('UI-pv-logs-allow-prompt', await answer(BETA, 'Deny') && await until(5_000, async () => (await valueOf(BETA, 'gamelogs')) === 'Revoked by you') && (await linkText(BETA, 'gamelogs')) === 'Allow'
      && J(host.grants.get(BETA)?.revoked) === J(['gamelogs']) && host.grants.get(BETA)?.deniedVersion === undefined, await valueOf(BETA, 'gamelogs'));
    await click(h, `${rowOf(ALPHA, 'gamelogs')} .lnk`);
    check('UI-pv-logs-revoke', await until(3_000, () => exists(cfm)) && (await text1(`${cfm} .cfm-b b`)) === 'Revoke game logs for Pv Alpha?' && await clickArmed(h, `${cfm} .cfm-f .btn.bad`)
      && await until(10_000, async () => (await valueOf(ALPHA, 'gamelogs')) === 'Revoked by you' && (await linkText(ALPHA, 'gamelogs')) === 'Allow') && (await slabText(ALPHA)).includes('Keeps running without logs.'));

    check('UI-pv-logs-revoke-reloaded', await until(10_000, () => Promise.resolve(host.registry.state(ALPHA) === 'running' && host.isReady(ALPHA))));

    // ---- a Characters revoke: the confirm carries the reset note; the plugin's data is wiped to __settings and the issued overlay keys -----------------------
    const userData = app.getPath('userData');
    const alphaM = host.registry.manifestOf(ALPHA)!;
    const rect = { x: 1, y: 2, width: 3, height: 4 };
    host.issuedKeys.record(ALPHA, 'issued-key');
    const st = storageFor(userData, alphaM, host.grants.get(ALPHA)!.granted);
    st.set('layout', { a: 1 });
    st.setInternal('__settings', { theme: 'ice' });
    st.setInternal('__overlays', [['issued-key', rect], ['other-key', rect]]);
    st.flush();
    await click(h, `${rowOf(ALPHA, 'characters')} .lnk.bad`);
    check('UI-pv-revoke-characters-confirm', await until(3_000, () => exists(cfm)) && (await text1(`${cfm} .cfm-b b`)) === 'Revoke character access for Pv Alpha?' && (await exists(`${cfm} .rnote`))
      && (await text1(`${cfm} .rnote`)) === 'Pv Alpha is reset: it could see character names, so it starts again with its data cleared.' && (await text1(`${cfm} .cfm-b`)).includes('You can grant it again with Edit permissions.'));
    check('UI-pv-revoke-characters', await clickArmed(h, `${cfm} .cfm-f .btn.bad`) && await until(15_000, async () => (await valueOf(ALPHA, 'characters')) === 'Revoked by you' && (await text1(`${rowOf(ALPHA, 'characters')} .lnk`)) === 'Allow')
      && await until(15_000, () => Promise.resolve(host.registry.state(ALPHA) === 'running'))
      && J(Object.keys(storageFor(userData, alphaM, emptyGranted()).snapshot()).sort()) === J(['__overlays', '__settings'])
      && J(storageFor(userData, alphaM, emptyGranted()).getInternal('__overlays')) === J([['issued-key', rect]]) && J(storageFor(userData, alphaM, emptyGranted()).getInternal('__settings')) === J({ theme: 'ice' })
      && host.grants.get(ALPHA)?.granted.characters === 'none');
    // With Characters revoked the scopes row is off and has no Revoke
    check('UI-pv-needs-characters', (await valueOf(ALPHA, 'characters')) === 'Revoked by you' && !(await exists(`${rowOf(ALPHA, 'esi')} .lnk`)) && (await slabText(ALPHA)).includes('Off while Characters is revoked.')
      && (await valueOf(ALPHA, 'esi')) === SCOPES.map(scopeLabel).join(', ') && (await linkText(ALPHA, 'network')) === 'Allow', J(await slabText(ALPHA)));

    // ---- Allow, then Deny: still revoked, the plugin still running; and the question is not asked twice --------------------------------------------
    const state0 = host.registry.state(ALPHA);
    await clickG(h, `${rowOf(ALPHA, 'characters')} .lnk`);
    check('UI-pv-allow-prompt', await until(10_000, () => Promise.resolve(h.prompts.current()?.pluginId === ALPHA)) && await until(5_000, () => exists('.scrim .dlg')));
    await clickG(h, `${rowOf(ALPHA, 'characters')} .lnk`); // a second click brings the open question forward, it asks nothing new
    await sleep(300);
    check('UI-pv-allow-once', h.prompts.current()?.pluginId === ALPHA && (await count('.scrim .dlg')) === 1);
    check('UI-pv-allow-deny', await answer(ALPHA, 'Deny') && (await valueOf(ALPHA, 'characters')) === 'Revoked by you' && JSON.stringify(host.grants.get(ALPHA)?.revoked?.includes('characters')) === 'true'
      && host.registry.state(ALPHA) === state0 && state0 === 'running' && host.registry.disabledBy(ALPHA) === undefined);

    // ---- Background ---------------------------------------------------------------------------------------------------------------------------
    await click(h, `${rowOf(ALPHA, 'background')} .lnk.bad`);
    check('UI-pv-background-confirm', await until(3_000, () => exists(cfm)) && (await text1(`${cfm} .cfm-b b`)) === 'Revoke background running for Pv Alpha?');
    check('UI-pv-background', await clickArmed(h, `${cfm} .cfm-f .btn.bad`) && await until(10_000, async () => (await valueOf(ALPHA, 'background')) === 'Revoked by you') && (await slabText(ALPHA)).includes('Revoked, it stops when you close its view.')
      && host.grants.get(ALPHA)?.revoked?.includes('background') === true);

    // ---- Edit permissions: only with something not granted; it opens the prompt ---------------------------------------------------------------------
    check('UI-pv-edit-shown', (await exists(`${slab(ALPHA)} .btn`)) && (await exists(`${slab(BETA)} .btn`)) && !(await exists(`${slab(CLIPID)} .btn`)) && !(await exists(`${slab(UIID)} .btn`)) && (await text1(`${slab(ALPHA)} .btn`)) === 'Edit permissions');
    await clickG(h, `${slab(ALPHA)} .btn`);
    check('UI-pv-edit', await answer(ALPHA, 'Deny') && (await revokedNamed(ALPHA, 'network', 'data.eve-cyno.dev, zkillboard.com')));
    await clickG(h, `${slab(BETA)} .btn`);
    check('UI-pv-edit-beta', await until(10_000, () => Promise.resolve(h.prompts.current()?.pluginId === BETA)) && await answer(BETA, 'Deny'));

    // ---- A revoke that fails leaves the focus on its Revoke link, and later renders keep it off `body` ---------------------------------
    const deps = (host.registry as unknown as { deps: { resetPlugin?: (id: string, prompted: boolean) => Promise<void> } }).deps;
    const realReset = deps.resetPlugin;
    deps.resetPlugin = async () => { throw new Error('disk'); };
    const betaRev = `${rowOf(BETA, 'characters')} .lnk.bad`;
    const focusedKey = () => q<string>(`document.activeElement?.dataset?.focus ?? (document.activeElement === document.body ? 'body' : '?')`);
    await click(h, betaRev);
    const betaCfm = `${slab(BETA)} .menu.cfm`;
    await until(3_000, () => exists(betaCfm));
    await clickArmed(h, `${betaCfm} .cfm-f .btn.bad`);
    // Beta's game logs are revoked since UI-pv-logs-allow-prompt; the failed Characters revoke adds nothing to that
    check('UI-pv-revoke-failed-focus', await until(10_000, async () => (await focusedKey()) === `rev-${BETA}-characters`) && J(host.grants.get(BETA)?.revoked) === J(['gamelogs']), await focusedKey());
    await call('home.reorder', { ids: [UIID, CLIPID, ALPHA, BETA] }); // another render
    await sleep(300);
    check('UI-pv-revoke-failed-focus-kept', (await focusedKey()) !== 'body' && (await exists(slab(BETA))), await focusedKey());
    deps.resetPlugin = realReset;

    // ---- a revoke the permissions file cannot keep is refused: the rows stay granted, nothing is wiped, one host notice per refusal ---------
    {
      const store = host.grants as unknown as { write: (file: string, data: string) => void };
      const realWrite = store.write;
      store.write = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
      let wipes = 0;
      deps.resetPlugin = async (id, prompted) => { wipes++; await realReset?.(id, prompted); };
      const told = () => host.notifications.list().filter(n => n.source === 'host' && n.title === "Pv Beta's permission could not be revoked" && n.body === 'The permissions file could not be saved, so its permissions were not changed. Try again.').length;
      const told0 = told(), st0 = host.registry.state(BETA), rec0 = JSON.stringify(host.grants.get(BETA));
      for (const kind of ['network', 'characters']) {
        await click(h, `${rowOf(BETA, kind)} .lnk.bad`);
        await until(3_000, () => exists(betaCfm));
        await clickArmed(h, `${betaCfm} .cfm-f .btn.bad`);
        const n = told0 + (kind === 'network' ? 1 : 2);
        check(`UI-pv-revoke-not-saved-${kind}`, await until(10_000, async () => told() === n && (await focusedKey()) === `rev-${BETA}-${kind}`)
          && !(await valueOf(BETA, kind)).endsWith('Revoked by you') && (await linkText(BETA, kind)) === 'Revoke' && JSON.stringify(host.grants.get(BETA)) === rec0 && wipes === 0 && host.registry.state(BETA) === st0,
          `notices+${told() - told0} focus-on-revoke=${(await focusedKey()) === `rev-${BETA}-${kind}`} link=${await linkText(BETA, kind)} wipes=${wipes} ${host.registry.state(BETA)}`); // no plugin id in the output
      }
      store.write = realWrite;
      deps.resetPlugin = realReset;
    }

    // ---- the Clipboard row and its status strip -----------------------------------------------------------------------------------------------------
    const strip = () => q<string[]>(`[...document.querySelectorAll('.top .st .sti[data-row="host:clipboard"]')].map(e => e.textContent.trim())`);
    const clipRow = rowOf(CLIPID, 'clipboard');
    check('UI-pv-clipboard-off', !(await q<boolean>(`document.querySelector(${J(clipRow + ' .tog')}).classList.contains('on')`)) && !(await exists(`${slab(CLIPID)} .watch`)) && (await texts(`${slab(CLIPID)} > .stl`)).join('|') === HINT
      && (await valueOf(CLIPID, 'clipboard')) === 'On request; watch' && J(await strip()) === '[]');
    const reads0 = stubReads;
    // Watching on needs a user gesture (since 2026-11-06); off (UI-pv-clipboard-off-again) needs none
    check('UI-pv-clipboard', await clickG(h, `${clipRow} .tog`) && await until(5_000, async () => (await text1(`${slab(CLIPID)} .watch`)) === 'Watching the clipboard' && J(await strip()) === J(['Clipboard']))
      && host.clipboard.isEnabled(CLIPID) && await q<boolean>(`document.querySelector(${J(clipRow + ' .tog')}).classList.contains('on')`) && await until(3_000, () => Promise.resolve(stubReads > reads0)));
    host.clipboard.pendingRound(true); // a sign-in round holds the clipboard
    check('UI-pv-clipboard-paused', await until(5_000, async () => (await text1(`${slab(CLIPID)} .watch.paused`)) === 'Paused during a sign-in' && J(await strip()) === J(['Clipboard paused']))
      && J(await texts(`${slab(CLIPID)} > .stl`)).includes('Nothing is delivered until the sign-in round ends.'));
    host.clipboard.pendingRound(false);
    check('UI-pv-clipboard-resumed', await until(5_000, async () => (await text1(`${slab(CLIPID)} .watch`)) === 'Watching the clipboard' && !(await exists(`${slab(CLIPID)} .watch.paused`))));
    check('UI-pv-clipboard-off-again', await click(h, `${clipRow} .tog`) && await until(5_000, async () => !(await exists(`${slab(CLIPID)} .watch`)) && J(await strip()) === '[]') && !host.clipboard.isEnabled(CLIPID));

    // ---- "Manage in Settings" of the badge list opens Privacy at that plugin ------------------------------------------------------------------------
    await sizeTo(1280, 600, 'g3');
    // the plugin is the last slab (row 2): its slab starts below the fold, so only the jump can bring it into view
    await call('home.reorder', { ids: [ALPHA, UIID, BETA, CLIPID] });
    await sleep(300);
    check('UI-pv-manage-open', await click(h, `.rail .ri[data-id="${CLIPID}"]`) && await until(10_000, () => exists('.fh .perm')) && await click(h, '.fh .perm') && await until(5_000, () => exists('.pop2')));
    check('UI-pv-manage-link', (await text1('.pop2 .btn')) === 'Manage in Settings' && !(await q<boolean>(`document.querySelector('.pop2 .btn').hidden || document.querySelector('.pop2 .btn').parentElement.hidden`)) && await click(h, '.pop2 .btn')
      && await until(5_000, async () => (await q<string | undefined>(`document.querySelector('.main')?.dataset.route`)) === `settings:privacy/${CLIPID}`) && await until(5_000, () => exists(slab(CLIPID))));
    // the jump: the page opened at the top, so a scrolled page with the slab inside it is the proof
    check('UI-pv-manage-scrolled', await until(3_000, () => q<boolean>(`(() => { const sp = document.querySelector('.spage'), s = document.querySelector(${J(slab(CLIPID))}).getBoundingClientRect(), p = sp.getBoundingClientRect(); return sp.scrollTop > 0 && s.top >= p.top - 1 && s.bottom <= p.bottom + 1; })()`)),
      await q<string>(`(() => { const sp = document.querySelector('.spage'); return [sp.scrollTop, sp.scrollHeight, sp.clientHeight].join('/'); })()`));

    // ---- narrow: two columns ---------------------------------------------------------------------------------------------------------------
    const cols = () => q<number>(`getComputedStyle(document.querySelector('.spage .slab[data-plugin]').parentElement).gridTemplateColumns.split(' ').length`);
    const wide = await cols();
    check('UI-pv-narrow', await sizeTo(960, 600, 'narrow') && await until(5_000, async () => (await text1('.stabs span.on')) === 'Privacy') && await until(5_000, () => exists('.spage.n1 .slab[data-plugin]'))
      && (await cols()) === 2 && wide === 3 && (await count('.spage .note')) === 1 && (await count('.spage .slab[data-plugin]')) === 4, `${wide} ${await cols()}`);
    await sizeTo(1280, 760, 'g3');
    // Settings > Plugins through the real host: the rows exist for the registered plugins, and a copy that is not an installed plugin is not removable
    const pl = await call<{ id: string; removable: boolean; hasSettings: boolean; tag: string | null }[]>('plugins.list');
    check('UI-pl-list-real', pl.ok && [ALPHA, BETA, CLIPID, UIID].every(id => pl.v.some(r => r.id === id)) && pl.v.every(r => r.removable === false), J(pl.ok ? pl.v.map(r => r.id.slice(-3)) : pl));
    check('UI-pl-uninstall-refused-real', (await call('plugins.uninstall', { id: UIID })).code === 'not_permitted' && (await call('plugins.uninstall', { id: 'dev.evecyno.test.nope' })).code === 'not_found' && host.registry.state(UIID) !== undefined);

    // ---- a plugin with a database (design 'Settings, Privacy, plugin database'): the Database row from file sizes, the Characters revoke confirm with the data-delete box ----
    {
      const GAMMA = `dev.evecyno.test.pvg${run}`;
      const gammaDir = copyPlugin(PRIV, GAMMA); rename(gammaDir, 'Pv Gamma');
      check('UI-pv-gamma-add', host.registry.addPluginDir(gammaDir).ok === true);
      await preGrant(GAMMA);
      const dbDir = path.join(userData, 'plugins', GAMMA, 'db');
      fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dbDir, 'main.sqlite-wal'), Buffer.alloc(3 * 1024 * 1024)); // only the size is read; no main.sqlite, so a delete finds no database (not_found)
      const withQuota = (mb: number): void => { const r = host.grants.get(GAMMA)!; host.grants.set({ ...r, granted: { ...r.granted, databaseMB: mb } }); };
      const dbRow = rowOf(GAMMA, 'database');
      check('UI-pv-db-none-without-grant', !(await exists(rowOf(ALPHA, 'database'))) && !(await exists(rowOf(CLIPID, 'database'))));
      withQuota(40);
      check('UI-pv-db-row', await until(5_000, () => exists(dbRow)) && (await q<boolean>(`(() => { const r = document.querySelector(${J(dbRow)}); return r.className === 'pr2' && r.children.length === 2 && r.children[0].className === 'lbl' && r.children[0].textContent === 'Database' && !r.hasAttribute('data-near') && !r.querySelector('.lnk'); })()`))
        && (await valueOf(GAMMA, 'database')) === '3 MB of 40 MB' && !(await q<boolean>(`document.querySelector(${J(dbRow)}).children[1].hasAttribute('style')`)), await valueOf(GAMMA, 'database'));
      withQuota(1024);
      check('UI-pv-db-thousands', await until(5_000, async () => (await valueOf(GAMMA, 'database')) === '3 MB of 1,024 MB'), await valueOf(GAMMA, 'database'));
      withQuota(3);
      check('UI-pv-db-near', await until(5_000, () => q<boolean>(`document.querySelector(${J(dbRow)})?.dataset.near === 'true'`)) && (await q<string>(`document.querySelector(${J(dbRow)}).children[1].getAttribute('style')`)) === 'color:var(--c-warn-text)' && (await valueOf(GAMMA, 'database')) === '3 MB of 3 MB');
      withQuota(40);
      await until(5_000, async () => (await valueOf(GAMMA, 'database')) === '3 MB of 40 MB');
      // the confirm: the confirm texts, no reset note, the box off; toggling flips aria-checked and the tick
      const revokeCalls: [string, boolean][] = [];
      const od = host.ownerDeletes as unknown as { revoke: (id: string, file: boolean) => Promise<void> };
      const realRevoke = od.revoke.bind(od);
      od.revoke = (id, file) => { revokeCalls.push([id, file]); return realRevoke(id, file); };
      const gcfm = `${slab(GAMMA)} .menu.cfm`, box = `${gcfm} .row[data-t="cfm-delete-data"] .chk`;
      await click(h, `${rowOf(GAMMA, 'characters')} .lnk.bad`);
      check('UI-pv-db-confirm', await until(3_000, () => exists(gcfm)) && (await text1(`${gcfm} .cfm-b b`)) === 'Revoke characters for Pv Gamma?'
        && (await q<string>(`document.querySelector(${J(gcfm + ' .cfm-b')}).childNodes[2]?.textContent ?? ''`)) === 'Everything Pv Gamma read with your characters is deleted. Your own rows in its database stay.'
        && !(await exists(`${gcfm} .rnote`)) && (await q<string | null>(`document.querySelector(${J(box)}).getAttribute('aria-checked')`)) === 'false'
        && (await q<string | null>(`document.querySelector(${J(box)}).getAttribute('aria-label')`)) === 'Also delete my own data in Pv Gamma'
        && (await text1(`${gcfm} .row[data-t="cfm-delete-data"] > span:not(.chk)`)) === 'Also delete my own data in Pv Gamma' && !(await exists(`${box}.on`)));
      await click(h, box);
      check('UI-pv-db-box-ticked', await until(2_000, () => exists(`${box}.on svg.i.s use[href="#i-check"]`)) && (await q<string | null>(`document.querySelector(${J(box)}).getAttribute('aria-checked')`)) === 'true' && (await q<string | null>(`document.querySelector(${J(box)}).getAttribute('role')`)) === 'checkbox');
      await click(h, `${gcfm} .row[data-t="cfm-delete-data"] > span:not(.chk)`); // the label toggles too
      check('UI-pv-db-box-unticked', await until(2_000, async () => !(await exists(`${box}.on`))) && (await q<string | null>(`document.querySelector(${J(box)}).getAttribute('aria-checked')`)) === 'false' && !(await exists(`${box} svg`)));
      // Cancel closes it with no call; opening again starts unticked even after a tick
      await click(h, box);
      await click(h, `${gcfm} .cfm-f .btn:not(.bad)`);
      check('UI-pv-db-cancel', await until(2_000, async () => !(await exists(gcfm))) && revokeCalls.length === 0);
      await click(h, `${rowOf(GAMMA, 'characters')} .lnk.bad`);
      check('UI-pv-db-box-resets', await until(3_000, () => exists(gcfm)) && (await q<string | null>(`document.querySelector(${J(box)}).getAttribute('aria-checked')`)) === 'false');
      await click(h, box);
      check('UI-pv-db-revoke-with-box', await clickArmed(h, `${gcfm} .cfm-f .btn.bad`) && await until(15_000, async () => (await valueOf(GAMMA, 'characters')) === 'Revoked by you') && J(revokeCalls) === J([[GAMMA, true]]), J(revokeCalls));
      od.revoke = realRevoke;
      check('UI-pv-db-row-stays', (await valueOf(GAMMA, 'database')) !== '' && !(await exists(`${rowOf(GAMMA, 'database')} .lnk`)));
    }
    // The permission list reads well in the narrow card: up to three labels as one line of text, more as a count with two examples (the full list in the title)
    {
      const MANY = ['esi-location.read_location.v1', 'esi-location.read_online.v1', 'esi-location.read_ship_type.v1', 'esi-skills.read_skills.v1', 'esi-skills.read_skillqueue.v1', 'esi-wallet.read_character_wallet.v1',
        'esi-assets.read_assets.v1', 'esi-universe.read_structures.v1', 'esi-markets.read_character_orders.v1', 'esi-contracts.read_character_contracts.v1', 'esi-industry.read_character_jobs.v1', 'esi-clones.read_clones.v1',
        'esi-clones.read_implants.v1', 'esi-characters.read_standings.v1', 'esi-characters.read_loyalty.v1', 'esi-characters.read_medals.v1', 'esi-characters.read_titles.v1', 'esi-characters.read_fatigue.v1',
        'esi-fittings.read_fittings.v1', 'esi-fleets.read_fleet.v1', 'esi-bookmarks.read_character_bookmarks.v1', 'esi-calendar.read_calendar_events.v1', 'esi-mail.read_mail.v1', 'esi-planets.manage_planets.v1', 'esi-ui.open_window.v1'];
      const rec = host.grants.get(BETA)!;
      host.grants.set({ ...rec, granted: { ...rec.granted, characters: 'all', esi: MANY } });
      await openPage();
      const row = rowOf(BETA, 'esi'), labels = MANY.map(scopeLabel);
      const lines = () => q<number>(`(() => { const e = document.querySelector(${J(row)})?.children[1]; if (!e) return -1; return Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)); })()`);
      await until(5_000, async () => (await valueOf(BETA, 'esi')).startsWith('25 permissions'));
      check('UI-pv-esi-many-text', (await valueOf(BETA, 'esi')) === `25 permissions (e.g. ${labels[0]}, ${labels[1][0].toLowerCase()}${labels[1].slice(1)})`, await valueOf(BETA, 'esi'));
      check('UI-pv-esi-many-title', (await q<string>(`document.querySelector(${J(row)}).children[1].title`)) === labels.join(', '));
      check('UI-pv-esi-many-height', (await lines()) <= 4, String(await lines()));
      host.grants.set({ ...rec, granted: { ...rec.granted, characters: 'all', esi: SCOPES } });
      await until(5_000, async () => (await valueOf(BETA, 'esi')) === SCOPES.map(scopeLabel).join(', '));
      check('UI-pv-esi-two-text', (await valueOf(BETA, 'esi')) === SCOPES.map(scopeLabel).join(', ') && (await lines()) <= 4, `${await valueOf(BETA, 'esi')} ${await lines()}`);
    }
    // ---- Services (the Fit manager's AI ask; design "Settings, Privacy, services"): the row names its provider by plugin name, with Revoke; the confirm is the design's 340 px
    // pv-cfm-svc with its approved texts; Revoke leaves "Revoked by you" with Allow, and the focus goes to that Allow ---------------------------------------------------
    {
      const FX = path.join(__dirname, '..', 'test', 'fixtures', 'plugins');
      const PROV = `dev.evecyno.test.pve${run}`, SVC = `dev.evecyno.test.pvs${run}`;
      const provDir = copyPlugin(path.join(FX, 'dev.evecyno.test.echo'), PROV); rename(provDir, 'Pv Echo');
      const svcDir = copyPlugin(path.join(FX, 'dev.evecyno.test.echoclient'), SVC); rename(svcDir, 'Pv Services');
      check('UI-pv-services-add', host.registry.addPluginDir(provDir).ok === true && host.registry.addPluginDir(svcDir).ok === true);
      const svcM = host.registry.manifestOf(SVC)!;
      await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), svcM, host.services.providersFor(svcM)); // both services of the fixture, from Pv Echo
      const srow = rowOf(SVC, 'services'), scfm = `${slab(SVC)} .menu.cfm`;
      const aria = (sel: string) => q<string | null>(`document.querySelector(${J(sel)})?.getAttribute('aria-label') ?? null`);
      await openPage();
      const v0 = await (async () => { await until(5_000, () => exists(srow)); return valueOf(SVC, 'services'); })();
      check('UI-pv-services-row', (await text1(`${srow} .lbl`)) === 'Services' && v0 === 'Pv Echo' && (await linkText(SVC, 'services')) === 'Revoke'
        && (await aria(`${srow} .lnk`)) === 'Revoke Services for Pv Services' && host.grants.get(SVC)?.granted.services['test.echo']?.provider === PROV,
        `name=${v0 === 'Pv Echo'} id-shown=${v0.includes(PROV)} aria=${(await aria(`${srow} .lnk`)) === 'Revoke Services for Pv Services'}`); // no plugin id in the output
      await click(h, `${srow} .lnk.bad`);
      const title = async () => text1(`${scfm} .cfm-b b`);
      check('UI-pv-services-confirm', await until(3_000, () => exists(scfm)) && (await title()) === 'Revoke services for Pv Services?'
        && (await q<string>(`document.querySelector(${J(scfm + ' .cfm-b')}).childNodes[2]?.textContent ?? ''`)) === 'It can no longer use services from Pv Echo.'
        && (await q<string>(`document.querySelector(${J(scfm)}).style.width`)) === '340px' && !(await exists(`${scfm} .rnote`)) && !(await exists(`${scfm} .chk`))
        && J(await texts(`${scfm} .cfm-f .btn`)) === J(['Cancel', 'Revoke']) && (await text1(`${scfm} .mh`)) === 'Revoke',
        `${await title()} | width ${await q<string>(`document.querySelector(${J(scfm)})?.style.width ?? ''`)}`);
      const allowKey = `allow-${SVC}-services`;
      check('UI-pv-services-revoke', await clickArmed(h, `${scfm} .cfm-f .btn.bad`) && await until(10_000, async () => (await valueOf(SVC, 'services')) === 'Revoked by you' && (await linkText(SVC, 'services')) === 'Allow')
        && await until(3_000, async () => (await focusedKey()) === allowKey) && (await aria(`${srow} .lnk`)) === 'Allow Services for Pv Services'
        && J(host.grants.get(SVC)?.revoked) === J(['services']) && J(host.grants.get(SVC)?.granted.services) === '{}',
        `revoked-row=${(await valueOf(SVC, 'services')) === 'Revoked by you'} focus-on-allow=${(await focusedKey()) === allowKey} revoked=${J(host.grants.get(SVC)?.revoked)}`); // no plugin id in the output
    }
    check('UI-cursor', await until(5_000, () => exists('.spage .slab .lnk')) && await (async () => { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .lnk', '.spage .btn'])); return cursorOk(r); })());
    // optional permissions: the per-item rows and their switches, on synthetic views (no manifest can carry `optional` yet)
    await sizeTo(1280, 760, 'g3');
    await optPrivacyChecks({ h, check, setSize: async (w, hh) => sizeTo(w, hh, w >= 1200 ? 'g3' : 'g2') });
    // seen in Latte (2026-11-09): every text of the optional rows reaches WCAG AA under Latte
    await optPrivacyLatteChecks({ h, check, setSize: async (w, hh) => sizeTo(w, hh, w >= 1200 ? 'g3' : 'narrow') });
    // The switch on (gesture, prompt, Allow, restart) and off (no prompt, restart) on a copy of the live fixture plugin
    await optLivePrivacyChecks({ h, check, run });
    check('UI-no-name-in-console', leaks().length === 0, leaks().join(' | '));

    clearTimeout(timer);
    done(failed.length === 0, failed.join(', '));
  } catch (e) {
    clearTimeout(timer);
    console.log('FAIL UI-privacy-run:', String((e as Error)?.stack ?? e).slice(0, 400));
    done(false, 'crashed');
  }
}

// ---- Disk scan for answers that must stay in memory (skills, implants and jump clones never reach disk) ----------------------------------------------------
/** One value that must (or must not) be found on disk: a decimal number or a text. `strong` needles are rare enough to be searched in the log files too (a 5-digit id is not: ports, pids and times collide). */
export interface LeakNeedle { label: string; value: number | string; strong?: boolean; /** A number of fewer than 5 digits is a whole token inside random hex (a UUID holds 1131): such a needle names the JSON key it sits behind and matches only as `"key":value`. */ jsonKey?: string }
export interface LeakScan { files: number; bytes: number; hits: Array<{ label: string; file: string }> }

/** Directories a Chromium profile fills with HTTP, shader and code caches and crash data: binary, never a plugin's own data. */
const SCAN_SKIP_DIRS: ReadonlySet<string> = new Set(['Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache', 'DawnWebGPUCache', 'DawnGraphiteCache', 'Crashpad', 'Dictionaries', 'Shared Dictionary', 'blob_storage', 'component_crx_cache', 'extensions_crx_cache']);
const MAX_SCAN_FILE = 64 * 1024 * 1024;

const isWordByte = (b: number | undefined): boolean => b !== undefined && ((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f);

/** Whether `buf` holds `needle` as a whole token, in one-byte form (JSON text in sqlite, files) or in UTF-16LE (Chromium stores strings that way): the byte before and after must not be a letter, a digit or `_`. */
export function holdsToken(buf: Buffer, value: number | string, jsonKey?: string): boolean {
  const text = String(value);
  if (jsonKey !== undefined) return holdsJsonValue(buf, jsonKey, text);
  for (const [bytes, step] of [[Buffer.from(text, 'latin1'), 1], [Buffer.from(text, 'utf16le'), 2]] as const) {
    for (let at = buf.indexOf(bytes); at >= 0; at = buf.indexOf(bytes, at + 1)) {
      const before = step === 1 ? buf[at - 1] : (at >= 2 && buf[at - 1] === 0 ? buf[at - 2] : undefined);
      const after = step === 1 ? buf[at + bytes.length] : (buf[at + bytes.length + 1] === 0 ? buf[at + bytes.length] : undefined);
      if (!isWordByte(before) && !isWordByte(after)) return true;
    }
  }
  return false;
}

/** Whether `buf` holds `"key"`, optional whitespace, `:`, optional whitespace and `text` as a whole token (one-byte or UTF-16LE): the only form in which a short number is a value and not a slice of a UUID. */
export function holdsJsonValue(buf: Buffer, key: string, text: string): boolean {
  if (buf.indexOf(Buffer.from(text, 'latin1')) < 0 && buf.indexOf(Buffer.from(text, 'utf16le')) < 0) return false;
  const esc = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`"${esc(key)}"\\s*:\\s*${esc(text)}(?![A-Za-z0-9_])`);
  return re.test(buf.toString('latin1')) || re.test(buf.toString('utf16le')) || re.test(buf.subarray(1).toString('utf16le'));
}

/**
 * Every file under `roots` (Chromium caches skipped; `logs` only for `strong` needles) searched for each needle. Returns what was found and how much was read, so a caller
 * can prove the scan looked at something (a positive control) before it trusts an empty `hits`.
 */
export function scanForLeaks(roots: readonly string[], needles: readonly LeakNeedle[]): LeakScan {
  const out: LeakScan = { files: 0, bytes: 0, hits: [] };
  const walk = (dir: string, inLogs: boolean): void => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SCAN_SKIP_DIRS.has(e.name)) walk(full, inLogs || e.name === 'logs'); continue; }
      if (!e.isFile()) continue;
      let buf: Buffer;
      try { if (fs.statSync(full).size > MAX_SCAN_FILE) continue; buf = fs.readFileSync(full); } catch { continue; }
      out.files++; out.bytes += buf.length;
      for (const n of needles) if ((!inLogs || n.strong === true) && holdsToken(buf, n.value, n.jsonKey)) out.hits.push({ label: n.label, file: full });
    }
  };
  for (const r of roots) walk(r, false);
  return out;
}
