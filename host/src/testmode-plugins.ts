// --test=ui-plugins (test builds only): Settings > Plugins through the real host calls and the real main page.
// The plugins are temp installed copies of fixtures `ui` (declares the notifications permission) and `settings` (declares none), placed in a temp
// installed-plugins directory the `installedDir` seam points at; fixture `ui2` stays in the fixtures directory (not removable). The profile is the
// test's temp profile: an uninstall removes only the copies and their data. Nothing here prints a name or an id.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { app } from 'electron';
import { installNameGuard } from './nameguard';
import { ScriptedPrompter, ensureGrant } from './grants';
import { loaded, page, reporter, until, booted, clearWindowSpots, clearUninstallRecords, click, clickG, pageG, centerOf, mouse, cursorJs, cursorOk, pressEarly, early, CONFIRM_ARMED_MS, FIXTURE, FIXTURE2, type CursorReport } from './testmode-ui';
import type { StartProduct } from './testmode-tray';
import { sourcesChecks } from './testmode-plugins-sources';
import { done, mkTemp } from './testmodes';
import { productUserData } from './paths';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const BAD_FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.badschema');
const SETTINGS_FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.settings');
const STEPS = ['Closing its windows', 'Removing its storage', 'Forgetting its layout and tile', 'Removing its files'];

export async function runUiPluginsTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const leaks = installNameGuard();
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  try {
    clearWindowSpots();
    clearUninstallRecords();
    const run = Date.now().toString(36);
    const A = `dev.evecyno.test.pga${run}`, B = `dev.evecyno.test.pgb${run}`, C = `dev.evecyno.test.pgc${run}`, S = `dev.evecyno.test.pgs${run}`, X = `dev.evecyno.test.pgx${run}`;
    const installed = mkTemp('evecyno-installed-');
    const install = (src: string, id: string, name: string): string => {
      const dir = path.join(installed, id);
      fs.cpSync(src, dir, { recursive: true });
      const f = path.join(dir, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      m.id = id; m.name = name;
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
      return dir;
    };
    const dirA = install(FIXTURE, A, 'Pg Alpha'), dirB = install(FIXTURE, B, 'Pg Beta'), dirC = install(FIXTURE, C, 'Pg Gamma'), dirS = install(SETTINGS_FIXTURE, S, 'Pg Settings');
    const UI2 = JSON.parse(fs.readFileSync(path.join(FIXTURE2, 'plugin.json'), 'utf8')).id as string;
    const opened: string[] = [];
    const devRoot = mkTemp('evecyno-devfolder-'); // the folders of the developer slab; devFolderPick stands in for the folder dialog
    let devPicked: string | null = null;
    let pickCalls = 0; // how many times the (stand-in) folder dialog was opened
    let faultsLeft = 0;
    const uninstallFault = (id: string, step: number): void => { if (id === C && step === 2 && faultsLeft > 0) { faultsLeft--; throw Object.assign(new Error('in use'), { code: 'EBUSY' }); } };
    fs.rmSync(path.join(app.getPath('userData'), 'dev-folder.json'), { force: true }); // the developer setting of an earlier run (the profile is kept between runs)
    const h = await start({ hidden: false, dirs: [], installedDir: installed, uninstallFault, prompter: new ScriptedPrompter([{ decision: 'allow' }]), devFolderPick: async () => { pickCalls++; return devPicked; }, characters: () => [{ id: 7101, name: 'Pilot One' }], openExternal: async (url: string) => { opened.push(url); } });
    const host = h.host;
    const userData = app.getPath('userData');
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

    // ---- the plugins ---------------------------------------------------------------------------------------------------------------------------
    const preGrant = async (id: string): Promise<void> => { await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(id)!, {}); };
    check('UI-pg-add', [dirA, dirB, dirC, dirS, FIXTURE2].every(d => host.registry.addPluginDir(d).ok === true));
    for (const id of [A, B, C, S, UI2]) await preGrant(id);
    for (const id of [A, B, C, S]) await host.registry.activate(id);
    check('UI-pg-fixture', await until(10_000, () => [A, B, C, S].every(id => host.isReady(id))) && host.registry.dirOf(UI2) === FIXTURE2);
    // the paths this mode deletes are its own: a temp installed directory and the runner's temp profile
    const pathsTemp = path.resolve(installed).startsWith(path.resolve(os.tmpdir()) + path.sep) && path.resolve(userData) !== path.resolve(productUserData(app.getPath('appData'))) && path.resolve(userData) !== path.resolve(installed)
      && !path.resolve(userData).startsWith(path.resolve(os.homedir(), '.config') + path.sep);
    check('UI-pg-paths-temp', pathsTemp);
    if (!pathsTemp) throw new Error('refusing to delete outside a temp profile'); // nothing below may run against a real profile
    check('UI-pg-order-set', (await call('home.reorder', { ids: [A, B, C, S, UI2] })).ok);

    const cell = (id: string, col: string) => `.spage .tbl > div[data-plugin="${id}"][data-col="${col}"]`;
    const rail = (id: string) => `.rail .ri[data-id="${id}"]`;
    const more = (id: string) => `${cell(id, 'act')} .ib[title="More"]`;
    const trash = (id: string) => `${cell(id, 'act')} .ib[title="Uninstall"]`;
    const menuItems = () => q<string[]>(`[...document.querySelectorAll('.menu .mi')].filter(m => !m.hidden).map(m => m.textContent.trim())`);
    const openMenu = async (id: string): Promise<boolean> => (await click(h, more(id))) && (await until(5_000, () => exists('.menu .mi')));
    const closeMenu = async (): Promise<void> => { await q<boolean>(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`); await until(3_000, async () => !(await exists('.menu'))); };
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const openPage = async (): Promise<boolean> => (await click(h, '.rail .ri.host[title="Settings"]')) && (await until(5_000, () => exists('.snav .si[data-page="plugins"]')))
      && (await click(h, '.snav .si[data-page="plugins"]')) && (await until(5_000, () => exists('.spage .tbl > div[data-plugin]')));
    const dlg = '.scrim .dlg';
    const listRow = async (id: string) => (await call<{ id: string; on: boolean; muted: boolean; uninstall?: { phase: string; step: number } }[]>('plugins.list')).v.find(r => r.id === id);

    // ---- the table ---------------------------------------------------------------------------------------------------------------------
    check('UI-pg-open', await openPage() && (await text1('.snav .si.on')) === 'Plugins' && (await text1('.spage h1')) === 'Plugins' && !(await q<boolean>(`document.querySelector('.snav .si[data-page="plugins"]').hidden`)));
    check('UI-pg-table', J(await texts('.spage .tbl:not(#plugin-sources .tbl) > .th2')) === J(['Plugin', 'Version', 'On', 'Notifications', 'Status', 'Actions'])
      && J(await q<string[]>(`[...document.querySelectorAll('.spage .tbl > div[data-col="name"]')].map(e => e.dataset.plugin)`)) === J([A, B, C, S, UI2])
      && J(await texts('.spage .tbl > div[data-col="name"] .pn2')) === J(['Pg Alpha', 'Pg Beta', 'Pg Gamma', 'Pg Settings', 'Fixture UI two'])
      && (await texts('.spage .tbl > div[data-col="ver"]')).every(v => v === 'v0.0.1')
      && (await q<boolean>(`[...document.querySelectorAll('.spage .tbl > div[data-col="on"] .tog')].slice(0, 4).every(t => t.classList.contains('on'))`))
      && (await text1(`${cell(A, 'notif')} .lbl`)) === 'On' && (await q<boolean>(`document.querySelector(${J(cell(A, 'notif') + ' .tog')}).classList.contains('on')`))
      && !(await exists(`${cell(S, 'notif')} .tog`)) && !(await exists(`${cell(S, 'notif')} .lbl`))
      // Every cell of every plugin has a value. Healthy: Status "Running" (a quiet tag); a plugin that asks for no notifications: Notifications "Not used" (muted, no switch)
      && J(await texts('.spage .tbl > div[data-col="status"] .tag')) === J(['Running', 'Running', 'Running', 'Running', 'Running'])
      && (await q<boolean>(`[...document.querySelectorAll('.spage .tbl > div[data-col="status"] .tag')].every(t => !t.classList.contains('warn') && !t.classList.contains('bad') && !t.classList.contains('ok') && !t.classList.contains('ice'))`))
      && (await text1(`${cell(S, 'notif')} .sub`)) === 'Not used'
      && (await count('.spage .note:not(#plugin-sources .note)')) === 1,
    J(await texts('.spage .tbl:not(#plugin-sources .tbl) > .th2')));
    check('UI-pg-actions', J(await texts(`${cell(A, 'act')} .btn`)) === J(['Permissions', 'Settings']) && (await count(`${cell(A, 'act')} .ib`)) === 2 && (await q<boolean>(`!document.querySelector(${J(trash(A))}).hidden`)));

    // ---- Disable and Enable in the row menu ------------------------------------------------------------------------------------------------------
    check('UI-pg-menu', await openMenu(A) && (await text1('.menu .mh')) === 'Pg Alpha' && J(await menuItems()) === J(['Disable', 'Mute notifications', 'Uninstall']) && (await exists('.menu .mi.dg')));
    await click(h, '.menu .mi:not([hidden])');
    check('UI-pg-disable', await until(8_000, async () => (await text1(`${cell(A, 'status')} .tag`)) === 'Disabled') && !(await exists(rail(A))) && !(await q<boolean>(`document.querySelector(${J(cell(A, 'on') + ' .tog')}).classList.contains('on')`))
      && host.registry.state(A) === 'disabled' && (await openMenu(A)) && (await menuItems())[0] === 'Enable');
    await clickG(h, '.menu .mi:not([hidden])');
    check('UI-pg-enable', await until(10_000, async () => (await text1(`${cell(A, 'status')} .tag`)) === 'Running' && (await exists(rail(A)))) && await until(10_000, () => host.isReady(A)));
    // the On switch does the same
    check('UI-pg-toggle-on', await click(h, `${cell(A, 'on')} .tog`) && await until(8_000, async () => (await text1(`${cell(A, 'status')} .tag`)) === 'Disabled') && await clickG(h, `${cell(A, 'on')} .tog`) && await until(10_000, async () => (await text1(`${cell(A, 'status')} .tag`)) === 'Running' && (await exists(rail(A)))));
    await until(10_000, () => host.isReady(A));

    // ---- Notifications: Muted ---------------------------------------------------------------------------------------------------------------------
    check('UI-pg-mute', await click(h, `${cell(A, 'notif')} .tog`) && await until(5_000, async () => (await text1(`${cell(A, 'notif')} .lbl`)) === 'Muted') && (await listRow(A))?.muted === true
      && !(await q<boolean>(`document.querySelector(${J(cell(A, 'notif') + ' .tog')}).classList.contains('on')`)));
    check('UI-pg-mute-menu', await openMenu(A) && J(await menuItems()) === J(['Disable', 'Unmute notifications', 'Uninstall']));
    await click(h, '.menu .mi[data-act="mute"]');
    check('UI-pg-unmute', await until(5_000, async () => (await text1(`${cell(A, 'notif')} .lbl`)) === 'On') && (await listRow(A))?.muted === false);

    // ---- the trash turns red on hover and on focus -------------------------------------------------------------------------------------------------
    await mouse.move(h, 2, 2);
    const bad = () => q<boolean>(`document.querySelector(${J(trash(A))}).classList.contains('bad')`);
    check('UI-pg-trash-rest', !(await bad()));
    const tc = await centerOf(h, trash(A));
    if (tc) await mouse.move(h, tc.x, tc.y);
    check('UI-pg-trash-hover', !!tc && await until(3_000, bad));
    await mouse.move(h, 2, 2);
    check('UI-pg-trash-unhover', await until(3_000, async () => !(await bad())));
    await q<boolean>(`(document.querySelector(${J(trash(A))}).focus(), true)`);
    check('UI-pg-trash-focus', await until(3_000, bad));
    await q<boolean>(`(document.activeElement.blur(), true)`);
    check('UI-pg-trash-blur', await until(3_000, async () => !(await bad())));

    // ---- the uninstall confirm, Cancel changes nothing -----------------------------------------------------------------------------------
    check('UI-pg-uninstall-confirm', await click(h, trash(A)) && await until(5_000, () => exists(dlg)) && (await text1(`${dlg} h2`)) === 'Uninstall Pg Alpha?' && (await text1(`${dlg} .pbox b`)) === 'Pg Alpha' && (await text1(`${dlg} .pbox .sub`)) === 'v0.0.1'
      && J(await texts(`${dlg} .req b`)) === J(['The plugin', 'Its storage', 'Its saved thumbnail layout', 'Its tile', 'Kept']) && (await texts(`${dlg} .req .d`))[1] === 'Everything it saved, its own settings too.'
      && J(await texts(`${dlg} .dlg-f .btn`)) === J(['Cancel', 'Uninstall']) && (await exists(`${dlg} .btn.bad`)) && !(await exists(`${dlg} .btn.dis`)));
    check('UI-pg-uninstall-cancel', await click(h, `${dlg} .dlg-f .btn`) && await until(3_000, async () => !(await exists(dlg))) && (await exists(cell(A, 'name'))) && host.registry.state(A) !== undefined && fs.existsSync(dirA));
    // Escape closes it too
    await click(h, trash(A));
    await until(5_000, () => exists(dlg));
    await q<boolean>(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
    check('UI-pg-uninstall-escape', await until(3_000, async () => !(await exists(dlg))) && fs.existsSync(dirA));
    // Cancel and Escape act at once, inside the 500 ms in which the Uninstall button is not armed yet
    const openA = `document.querySelector(${J(trash(A))}).click()`, cancelSel = `${dlg} .dlg-f .btn:not(.bad)`;
    const cancelAt = await pressEarly(h, openA, cancelSel, 'b.click();');
    check('UI-pg-uninstall-cancel-at-once', early(cancelAt) && await until(3_000, async () => !(await exists(dlg))) && fs.existsSync(dirA), String(cancelAt));
    const escAt = await pressEarly(h, openA, cancelSel, `b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`);
    check('UI-pg-uninstall-escape-at-once', early(escAt) && await until(3_000, async () => !(await exists(dlg))) && fs.existsSync(dirA), String(escAt));

    // ---- not removable: the fixture plugin in the fixtures directory has no trash and no Uninstall entry -----------------------------------------------
    check('UI-pg-not-removable', await q<boolean>(`document.querySelector(${J(trash(UI2))}).hidden`) && await openMenu(UI2) && !(await menuItems()).includes('Uninstall') && !(await exists('.menu .mi.dg:not([hidden])'))
      && (await q<boolean>(`[...document.querySelectorAll('.menu .ms')].every(m => m.hidden)`)), J(await menuItems()));
    await closeMenu();
    check('UI-pg-not-removable-host', (await call('plugins.uninstall', { id: UI2 })).code === 'not_permitted' && host.registry.state(UI2) !== undefined);

    // ---- Permissions opens Privacy at that plugin ----------------------------------------------------------------------------------------------------
    check('UI-pg-permissions', await click(h, `${cell(S, 'act')} .btn`) && await until(5_000, async () => (await route()) === `settings:privacy/${S}`) && await until(5_000, () => exists('.spage .slab[data-plugin]')) && (await text1('.snav .si.on')) === 'Privacy');
    check('UI-pg-back-to-plugins', await click(h, '.snav .si[data-page="plugins"]') && await until(5_000, () => exists('.spage .tbl > div[data-plugin]')) && (await route()) === 'settings:plugins');
    check('UI-pg-settings-button', await click(h, `${cell(S, 'act')} .btn:nth-of-type(2)`) && await until(5_000, async () => (await route()) === `settings:plugins/${S}`));
    await click(h, '.snav .si[data-page="plugins"]');
    await until(5_000, () => exists('.spage .tbl > div[data-plugin]'));

    // ---- the narrow window ----------------------------------------------------------------------------------------------------------------
    const cols = () => q<string>(`getComputedStyle(document.querySelector('.spage .tbl')).gridTemplateColumns`);
    const wideCols = (await cols()).split(' ').length;
    check('UI-pg-narrow', await sizeTo(960, 600, 'narrow') && await until(5_000, async () => (await text1('.stabs span.on')) === 'Plugins') && await until(5_000, () => exists('.spage.n1 .tbl > div[data-plugin]'))
      && (await cols()).split(' ')[0] === '130px' && (await cols()).split(' ').length === 6 && wideCols === 6 && (await count('.spage .tbl:not(#plugin-sources .tbl) > .th2')) === 6 && (await count('.spage .note')) === 0, await cols());
    check('UI-pg-narrow-menu', await openMenu(S) && J(await menuItems()) === J(['Disable', 'Uninstall']) && (await q<boolean>(`(() => { const m = document.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && m.bottom <= innerHeight; })()`)));
    await closeMenu();
    await sizeTo(1280, 760, 'g3');
    await until(5_000, () => exists('.spage .tbl > div[data-plugin]'));

    // ---- UI-pg-update-rows: the update tag and button, and the revoked row, from made-up host rows ---------------------------------------------
    {
      const real = (await call<Record<string, unknown>[]>('plugins.list')).v;
      const by = (id: string) => real.find(r => r.id === id)!;
      const rows = [
        { ...by(A), canNotify: true, muted: false, update: { version: '1.2.0', review: false } },
        { ...by(S), update: { version: '1.0.0', review: true } },
        { ...by(B), on: true, tag: null, revoked: true, removable: true, canNotify: true, muted: false, update: { version: '1.2.1', review: false } },
        { ...by(C), on: false, tag: null, revoked: true, removable: true },
        { ...by(UI2), on: true, tag: null, revoked: true, removable: false, update: { version: '1.0.1', review: false } },
      ];
      const handlers = (h.server as unknown as { handlers: Map<string, (p: unknown, w: number, s: number, meta: { gesture: boolean }) => unknown> }).handlers;
      const tries: { id: string; gesture: boolean }[] = [];
      const upd = handlers.get('market.update');
      handlers.set('market.update', (p, w, s2, meta) => { tries.push({ id: String((p as { id?: unknown })?.id), gesture: meta.gesture }); return { id: String((p as { id?: unknown })?.id), phase: 'updated', version: '9.9.9' }; }); // answered here: the real handler would send its own plugin list back and undo the made-up rows
      const gq = <T>(js: string): Promise<T> => { const w = h.mainWindow.hostView()?.webContents; return w ? w.executeJavaScript(js, true) as Promise<T> : Promise.reject(new Error('no host page')); };
      const setMarket = (gate: string): void => h.server.emit('market.changed', {
        visible: gate !== 'none', gate, checksOn: true, categories: [], cards: [],
        state: gate === 'none' ? { phase: 'idle', held: null } : { phase: 'ok', held: { generated: '2026-10-01T00:00:00Z', expires: '2026-12-01T00:00:00Z', verifiedAt: 1 }, checkedAt: 1 },
      } as never, 'main');
      const push = async (): Promise<void> => { h.server.emit('plugins.changed', rows as never, 'main'); await sleep(300); };
      const btns = (id: string) => texts(`${cell(id, 'act')} .btn`);
      const cols = () => q<string>(`getComputedStyle(document.querySelector('.spage .tbl')).gridTemplateColumns`);
      const rowShape = async () => J({
        A: [await text1(`${cell(A, 'status')} .tag`), await btns(A)], S: [await text1(`${cell(S, 'status')} .tag`), await btns(S)],
        B: [await text1(`${cell(B, 'status')} .tag`), await btns(B)], C: [await text1(`${cell(C, 'status')} .tag`), await btns(C)], UI2: [await text1(`${cell(UI2, 'status')} .tag`), await btns(UI2)],
      });

      // no verified list yet: the Update buttons are drawn off, with the reason (fail closed)
      await push();
      check('UI-pg-update-closed-default', await until(5_000, () => q<boolean>(`[...document.querySelectorAll(${J(cell(A, 'act') + ' .btn')})].some(b => b.textContent.trim() === 'Update' && b.classList.contains('dis') && b.getAttribute('aria-disabled') === 'true' && b.title.startsWith('Updating is off: '))`)));
      setMarket('open');
      await sleep(300);
      check('UI-pg-update-rows', await until(5_000, async () => (await rowShape()) === J({ A: ['Update 1.2.0', ['Permissions', 'Settings', 'Update']], S: ['Update 1.0.0 · needs review', ['Permissions', 'Settings', 'Review']],
        B: ['Revoked', ['Update to 1.2.1', 'Remove']], C: ['Revoked', ['Remove']], UI2: ['Revoked', ['Update to 1.0.1']] })), await rowShape());
      check('UI-pg-update-forms', await q<boolean>(`(() => { const one = s => document.querySelector(s);
        return one(${J(cell(A, 'status') + ' .tag')}).classList.contains('ice') && one(${J(cell(S, 'status') + ' .tag')}).classList.contains('warn')
          && !one(${J(cell(A, 'act') + ' .btn.dis')}) && [...document.querySelectorAll(${J(cell(A, 'act') + ' .btn')})].find(b => b.textContent.trim() === 'Update').classList.contains('g'); })()`));
      // The Status tag says why an update waits for the user. Precedence: looks alike > changed > needs review; the version is cut at its first hyphen (the 130 px column),
      // the full text is the tag's title. The identity comes from the host's update rows (`market.updates`), the version and the review flag from the plugin row.
      {
        const rows2 = [
          { ...by(A), canNotify: true, muted: false, update: { version: '1.2.0', review: true } },
          { ...by(S), update: { version: '1.0.0-beta.2', review: true } },
          { ...by(C), on: true, tag: null, revoked: false, update: { version: '2.0.0-rc.1', review: true } },
        ];
        const urow = (id: string, to: string, identity?: unknown) => ({ id, type: 'plugin', name: id, colorClass: 'c-intel', from: '1.0.0', to, review: true, skipped: false, phase: 'available', ...(identity ? { identity } : {}) });
        const send = async (urows: unknown[]): Promise<void> => {
          h.server.emit('plugins.changed', rows2 as never, 'main');
          h.server.emit('market.updates.changed', { index: { phase: 'idle', held: null }, auto: true, rows: urows, upToDate: 0 } as never, 'main');
          await sleep(400);
        };
        const tagOf = (id: string) => q<{ t: string; cls: string; title: string }>(`(() => { const e = document.querySelector(${J(cell(id, 'status') + ' .tag')}); return { t: e.textContent.trim(), cls: e.className, title: e.title }; })()`);
        // A: another author and a manual copy together with the review: changed. S: a look-alike author on a manual copy: looks alike, over "changed" (the manual copy and another author) and "needs review". C: no identity row: needs review.
        await send([urow(A, '1.2.0', { manual: true, author: { from: 'Vael Industries', to: 'Vael Trading' } }), urow(S, '1.0.0-beta.2', { manual: true, author: { from: 'Vael Industries', to: 'Vael Industr\u0456es', lookalike: true } })]);
        check('UI-r5-pg-tag-changed', await until(5_000, async () => J(await tagOf(A)) === J({ t: 'Update 1.2.0 · changed', cls: 'tag warn tagw', title: '' })), J(await tagOf(A)));
        check('UI-r5-pg-tag-alike', J(await tagOf(S)) === J({ t: 'Update 1.0.0 · looks alike', cls: 'tag bad tagw', title: 'Update 1.0.0-beta.2 · looks alike' }), J(await tagOf(S)));
        check('UI-r5-pg-tag-review-cut', J(await tagOf(C)) === J({ t: 'Update 2.0.0 · needs review', cls: 'tag warn tagw', title: 'Update 2.0.0-rc.1 · needs review' }), J(await tagOf(C)));
        // the identity leaves with the row: the same rows read "needs review" again
        await send([]);
        check('UI-r5-pg-tag-back', await until(5_000, async () => (await tagOf(A)).t === 'Update 1.2.0 · needs review' && (await tagOf(S)).t === 'Update 1.0.0 · needs review'), J([await tagOf(A), await tagOf(S)]));
        await push();
        await sleep(300);
      }
      // a click is the only way an Update starts (gesture), and it carries the plugin's id
      const t0 = tries.length;
      check('UI-pg-update-click', tries.length === t0 && await gq<boolean>(`(() => { [...document.querySelectorAll(${J(cell(A, 'act') + ' .btn')})].find(b => b.textContent.trim() === 'Update').click(); return true; })()`) && await until(5_000, () => Promise.resolve(tries.length === t0 + 1)) && tries[t0].id === A && tries[t0].gesture, J(tries.slice(t0)));

      await sleep(500); // the page asks for its list again after an Update: the made-up rows are put back after that
      await push();
      // A held key's repeat (Enter or Space) on a row's Update or Update to presses nothing; the first press does (the positive control)
      {
        const keyBtn = (id: string, label: RegExp, key: string, repeat: boolean) => gq<boolean>(`(() => { const b = [...document.querySelectorAll(${J(cell(id, 'act') + ' .btn')})].find(x => ${label}.test(x.textContent.trim())); if (!b) return false;
          b.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(key)}, repeat: ${repeat}, bubbles: true, cancelable: true })); return true; })()`);
        const t2 = tries.length;
        check('UI-r5-pg-update-repeat', await keyBtn(A, /^Update$/, 'Enter', true) && await keyBtn(A, /^Update$/, ' ', true) && await keyBtn(B, /^Update to /, 'Enter', true) && await keyBtn(B, /^Update to /, ' ', true) && (await sleep(300), tries.length === t2), J(tries.slice(t2)));
        check('UI-r5-pg-update-key', await keyBtn(A, /^Update$/, 'Enter', false) && await keyBtn(B, /^Update to /, ' ', false) && await until(3_000, () => Promise.resolve(tries.length === t2 + 2)) && tries[t2].id === A && tries[t2 + 1].id === B && tries[t2].gesture && tries[t2 + 1].gesture, J(tries.slice(t2)));
        await sleep(500);
        await push();
      }
      // The revoked row never looks enabled (switch off whatever the user's switch says), is not dimmed like a disabled one, and keeps its Notifications cell
      check('UI-pg-revoked-row', await q<boolean>(`(() => { const one = s => document.querySelector(s);
        return !one(${J(cell(B, 'on') + ' .tog')}).classList.contains('on') && !one(${J(cell(C, 'on') + ' .tog')}).classList.contains('on') && !one(${J(cell(UI2, 'on') + ' .tog')}).classList.contains('on')
          && one(${J(cell(A, 'on') + ' .tog')}).classList.contains('on') && one(${J(cell(B, 'status') + ' .tag')}).classList.contains('bad'); })()`));
      await click(h, more(B));
      await until(5_000, () => exists('.menu .mi'));
      const revHead = await text1('.menu .mh');
      const revMenu = await menuItems();
      await closeMenu();
      check('UI-pg-revoked-menu', !revMenu.includes('Disable') && !revMenu.includes('Enable') && !revMenu.some(t => /Mute/.test(t)) && revMenu.includes('Uninstall'), J([revHead, revMenu, await text1(`${cell(B, 'status')} .tag`)]));
      // The revoked row's Notifications switch is drawn but does nothing: a press sends no notify.mute (the running row's does, below)
      const mutes: string[] = [];
      const realMute = handlers.get('notify.mute');
      handlers.set('notify.mute', p => { mutes.push(String((p as { pluginId?: unknown })?.pluginId)); return undefined; }); // answered here: the made-up rows stay
      const notifTog = (id: string) => `${cell(id, 'notif')} .tog`;
      // The revoked row draws the Notifications switch off and half dim, with no "On" label (the running row's has one)
      check('UI-r5-pg-revoked-notif-form', await q<boolean>(`(() => { const c = document.querySelector(${J(cell(B, 'notif'))}), t = c.querySelector('.tog'); return !!t && !t.classList.contains('on') && t.style.opacity === '0.5' && !c.querySelector('.lbl') && t.getAttribute('aria-checked') === 'false'
        && !!document.querySelector(${J(cell(A, 'notif') + ' .lbl')}); })()`));
      check('UI-pg-revoked-notif-inert', await q<boolean>(`document.querySelector(${J(notifTog(B))})?.getAttribute('aria-disabled') === 'true'`)
        && await gq<boolean>(`(() => { const t = document.querySelector(${J(notifTog(B))}); t.click(); t.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); return true; })()`)
        && (await sleep(300), mutes.length === 0), J(mutes));
      check('UI-pg-running-notif-live', await q<boolean>(`document.querySelector(${J(notifTog(A))})?.getAttribute('aria-disabled') === null`)
        && await gq<boolean>(`(() => { document.querySelector(${J(notifTog(A))}).click(); return true; })()`) && await until(3_000, () => Promise.resolve(mutes.length === 1 && mutes[0] === A)), J(mutes));
      if (realMute) handlers.set('notify.mute', realMute);
      await sleep(500); // the page asks for its list again after the press: the made-up rows are put back after that
      await push();
      // Remove opens the uninstall question for a removable plugin; a bundled one has no Remove
      check('UI-pg-revoked-remove', await q<boolean>(`(() => { const b = [...document.querySelectorAll(${J(cell(B, 'act') + ' .btn')})].find(x => x.textContent.trim() === 'Remove'); if (!b) return false; b.click(); return true; })()`) && await until(5_000, () => exists(dlg)) && (await text1(`${dlg} h2`)) === 'Uninstall Pg Beta?');
      await click(h, `${dlg} .dlg-f .btn`); // Cancel
      check('UI-pg-revoked-remove-cancel', await until(3_000, async () => !(await exists(dlg))) && fs.existsSync(dirB));
      // the gate closing turns the Update buttons off with the reason; a press does nothing
      setMarket('stale');
      const t1 = tries.length;
      check('UI-pg-update-off', await until(5_000, () => q<boolean>(`[...document.querySelectorAll('.spage .tbl .btn')].filter(b => /^(Update|Review)/.test(b.textContent.trim())).every(b => b.classList.contains('dis') && b.title === 'Updating is off: the plugin list is out of date')`))
        && await gq<boolean>(`(() => { [...document.querySelectorAll(${J(cell(A, 'act') + ' .btn')})].find(b => b.textContent.trim() === 'Update').click(); return true; })()`) && (await sleep(300), tries.length === t1), J(tries.slice(t1)));
      setMarket('open');
      await sleep(300);
      // The narrow window keeps the same six columns, the Status column 130 px wide, and nothing in a cell spills over its neighbour
      check('UI-pg-update-narrow', await sizeTo(960, 600, 'narrow') && await until(5_000, () => exists('.spage.n1 .tbl > div[data-plugin]')) && (await cols()).split(' ').slice(0, 5).join(' ') === '130px 56px 44px 100px 130px'
        && await q<boolean>(`[...document.querySelectorAll('.spage .tbl > div[data-col="status"], .spage .tbl > div[data-col="act"]')].every(c => c.scrollWidth <= c.clientWidth + 1)`), await cols() + ' ' + await q<string>(`[...document.querySelectorAll('.spage .tbl > div[data-col="status"], .spage .tbl > div[data-col="act"]')].filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.dataset.plugin.split('.').pop() + ':' + c.dataset.col + ':' + c.scrollWidth + '/' + c.clientWidth).join()`));
      await sizeTo(1280, 760, 'g3');
      // back to what the host says
      h.server.emit('plugins.changed', (await call<never>('plugins.list')).v, 'main');
      await sleep(300);
      check('UI-pg-update-restored', await until(5_000, async () => (await text1(`${cell(A, 'status')} .tag`)) === 'Running' && (await btns(A)).join() === 'Permissions,Settings' && (await btns(B)).join() === 'Permissions,Settings'));
      handlers.set('market.update', upd as never);
      if (!upd) handlers.delete('market.update');
    }

    // ---- the popped-out plugin: its placeholder, and the window closes ------------------------------------------------------------------------------------
    const po = await call('plugin.popout', { id: B });
    await until(10_000, () => h.popouts.isOpen(B));
    h.popouts.window(B)?.setBounds({ x: 200, y: 160, width: 640, height: 480 }); // a spot is saved when the window moves
    check('UI-pg-popped-open', po.ok && await until(10_000, () => h.popouts.isOpen(B)) && await until(5_000, () => h.windowState.popout(B) !== undefined) && await until(5_000, () => q<boolean>(`!!document.querySelector(${J(cell(B, 'name'))})`)), `${J(po)} ${h.popouts.isOpen(B)} ${J(h.windowState.popout(B))} ${await exists(cell(B, 'name'))} ${await q<string>('document.querySelector(".main").dataset.route')}`);
    check('UI-pg-uninstall-popped', await click(h, trash(B)) && await until(5_000, () => exists(dlg)) && (await text1(`${dlg} h2`)) === 'Uninstall Pg Beta?' && (await text1(`${dlg} .note span`)) === 'Pg Beta is open in its own window. Uninstalling closes it.'
      && (await text1(`${dlg} .pbox .sub`)) === 'v0.0.1' && (await exists(`${dlg} .sum`)) && J(await texts(`${dlg} .dlg-f .btn`)) === J(['Cancel', 'Uninstall']));
    await sleep(CONFIRM_ARMED_MS); // Uninstall is armed 500 ms after the question shows
    await click(h, `${dlg} .dlg-f .btn.bad`);
    check('UI-pg-uninstall-popped-run', await until(15_000, async () => !(await exists(cell(B, 'name'))) && !(await exists(dlg))) && !h.popouts.isOpen(B) && !fs.existsSync(dirB) && !fs.existsSync(path.join(userData, 'plugins', B)));
    h.windowState.flush();
    check('UI-pg-uninstall-popped-closed', h.windowState.popout(B) === undefined && !Object.hasOwn((JSON.parse(fs.readFileSync(path.join(userData, 'windows.json'), 'utf8')).popouts ?? {}) as object, B) && host.registry.manifestOf(B) === undefined && !(await exists(rail(B))));

    // ---- a failing step and Retry (the test-build seam throws EBUSY once at step 2, as a file in use does on Windows) ----------------------------------
    const dataC = path.join(userData, 'plugins', C);
    fs.mkdirSync(dataC, { recursive: true });
    fs.writeFileSync(path.join(dataC, 'f.txt'), 'x');
    faultsLeft = 1;
    check('UI-pg-uninstall-fail', await click(h, trash(C)) && await until(5_000, () => exists(dlg)) && (await sleep(CONFIRM_ARMED_MS), await click(h, `${dlg} .dlg-f .btn.bad`))
      && await until(15_000, () => exists(`${dlg} .err`)) && (await text1(`${dlg} .err span`)) === 'Uninstall failed: its storage could not be removed (a file is in use). Pg Gamma is still installed and stopped.'
      && J(await texts(`${dlg} .dlg-f .btn`)) === J(['Cancel', 'Retry']) && (await exists(`${dlg} .btn.g`)) && (await text1(`${dlg} h2`)) === 'Uninstall Pg Gamma?' && fs.existsSync(dirC), await text1(`${dlg} .err span`));
    const railGone = await until(3_000, async () => !(await exists(rail(C)))); // the rail trails home.changed by its 50 ms debounce
    check('UI-pg-uninstall-fail-state', faultsLeft === 0 && host.registry.manifestOf(C) === undefined && railGone && (await listRow(C))?.uninstall?.phase === 'failed' && (await listRow(C))?.uninstall?.step === 2,
      J({ f: faultsLeft, m: host.registry.manifestOf(C) !== undefined, rail: !railGone, u: (await listRow(C))?.uninstall }));
    await click(h, `${dlg} .dlg-f .btn`); // Cancel
    check('UI-pg-uninstall-fail-tombstone', await until(3_000, async () => !(await exists(dlg))) && (await exists(cell(C, 'name'))) && (await text1(`${cell(C, 'status')} .tag`)) === 'Uninstall failed' && (await text1(`${cell(C, 'name')} .pn2`)) === 'Pg Gamma'
      && (await text1(`${cell(C, 'ver')}`)) === 'v0.0.1' && !(await exists(`${cell(C, 'act')} .btn`)));
    // Retry (it goes on deleting) is armed like Uninstall: a press within 500 ms of the dialog does nothing, after it Retry runs
    const retryEarly = await pressEarly(h, `document.querySelector(${J(trash(C))}).click()`, `${dlg} .dlg-f .btn.g`);
    await sleep(150);
    check('UI-pg-uninstall-fail-reopens', retryEarly !== -1 && (await exists(`${dlg} .err`)) && (await text1(`${dlg} h2`)) === 'Uninstall Pg Gamma?');
    check('UI-pg-retry-armed-early', early(retryEarly) && (await exists(`${dlg} .err`)) && !(await exists(`${dlg} .stl`)) && (await listRow(C))?.uninstall?.phase === 'failed' && fs.existsSync(dirC), String(retryEarly));
    await sleep(CONFIRM_ARMED_MS);
    // After the arming a held key's repeat still does nothing, and Enter (no click) runs Retry (common.ts's e.repeat rule)
    const enterOn = (sel: string, repeat: boolean) => q<boolean>(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: ${repeat}, bubbles: true, cancelable: true })); return true; })()`);
    const repeatSent = await enterOn(`${dlg} .dlg-f .btn.g`, true);
    await sleep(300);
    check('UI-pg-retry-armed-repeat', repeatSent && (await exists(`${dlg} .err`)) && !(await exists(`${dlg} .stl`)) && (await listRow(C))?.uninstall?.phase === 'failed' && fs.existsSync(dirC));
    check('UI-pg-retry-armed-enter', await enterOn(`${dlg} .dlg-f .btn.g`, false)); // Retry, by Enter
    check('UI-pg-uninstall-retry', await until(15_000, async () => !(await exists(dlg)) && !(await exists(cell(C, 'name')))) && !fs.existsSync(dirC) && !fs.existsSync(dataC) && (await listRow(C)) === undefined);

    // ---- the run: the pending dialog, then done (A: every trace goes) -----------------------------------------------------------------------------------
    fs.mkdirSync(path.join(userData, 'plugins', A), { recursive: true });
    fs.writeFileSync(path.join(userData, 'plugins', A, 'data.txt'), 'x');
    const realRemove = host.registry.remove.bind(host.registry);
    let release: () => void = () => {};
    const gate = new Promise<void>(r => { release = r; });
    host.registry.remove = async (id: string) => { if (id === A) await gate; return realRemove(id); };
    // A click, Enter or Space on Uninstall within 500 ms of the question does nothing (a fast double click); after it the run starts
    const armEarly = await pressEarly(h, `document.querySelector(${J(trash(A))}).click()`, `${dlg} .dlg-f .btn.bad`);
    await sleep(150);
    check('UI-pg-uninstall-armed-early', early(armEarly) && (await text1(`${dlg} h2`)) === 'Uninstall Pg Alpha?' && !(await exists(`${dlg} .stl`)) && host.registry.state(A) !== undefined && fs.existsSync(dirA) && (await listRow(A))?.uninstall === undefined, String(armEarly));
    await sleep(CONFIRM_ARMED_MS);
    check('UI-pg-run-start', await click(h, `${dlg} .dlg-f .btn.bad`) && await until(8_000, () => exists(`${dlg} .stl.ice`)));
    check('UI-pg-uninstall-run', (await text1(`${dlg} h2`)) === 'Uninstalling Pg Alpha…' && (await text1(`${dlg} .stl.ice`)) === `${STEPS[0]}, 1 of 4` && (await exists(`${dlg} .dlg-f .btn.n.dis`)) && (await text1(`${dlg} .dlg-f .btn.bad`)) === 'Uninstalling…'
      && (await text1(`${dlg} .pbox b`)) === 'Pg Alpha', await text1(`${dlg} .stl.ice`));
    // Cancel is dead while it runs, and so is Escape
    await click(h, `${dlg} .dlg-f .btn.n`);
    await q<boolean>(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
    check('UI-pg-run-cancel-dead', await exists(dlg) && (await exists(cell(A, 'name'))));
    h.server.emit('uninstall.state', { id: A, phase: 'running', step: 2, label: STEPS[1] }, 'main');
    check('UI-pg-run-step-2', await until(3_000, async () => (await text1(`${dlg} .stl.ice`)) === `${STEPS[1]}, 2 of 4`));
    release();
    check('UI-pg-run-done', await until(20_000, async () => !(await exists(dlg)) && !(await exists(cell(A, 'name')))) && !fs.existsSync(dirA) && !fs.existsSync(path.join(userData, 'plugins', A)) && host.registry.manifestOf(A) === undefined);
    const goneUi = await until(3_000, async () => !(await exists(rail(A))) && !(await exists(`.tile[data-id="${A}"]`))); // both trail home.changed by its 50 ms debounce
    check('UI-pg-run-gone-everywhere', goneUi && !(await call<{ id: string }[]>('home.list')).v.some(i => i.id === A) && (await listRow(A)) === undefined,
      J({ ui: goneUi, rail: await exists(rail(A)), tile: await exists(`.tile[data-id="${A}"]`), row: (await listRow(A)) !== undefined }));
    host.registry.remove = realRemove;
    check('UI-pg-siblings-kept', fs.existsSync(installed) && fs.existsSync(dirS) && fs.existsSync(FIXTURE2) && host.registry.manifestOf(S) !== undefined);

    // ---- the menus on Home and in the plugin's view (UI-menus-live) -------------------------------------------------------------------------------------
    check('UI-menus-home', await click(h, '.rail .ri.host[title="Home"]') && await until(5_000, () => exists(`.tile[data-id="${S}"]`)));
    const ctx = (id: string) => q<boolean>(`(document.querySelector('.tile[data-id="${id}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 })), true)`);
    check('UI-menus-tile', await ctx(S) && await until(5_000, () => exists('.menu .mi')) && J(await menuItems()) === J(['Open in its own window', 'Plugin settings', 'Permissions', 'Disable', 'Uninstall']), J(await menuItems()));
    await click(h, '.menu .mi[data-act="settings"]');
    check('UI-menus-tile-settings', await until(5_000, async () => (await route()) === `settings:plugins/${S}`));
    check('UI-pf-from-menus-tile', await until(5_000, () => exists('.spage .sph .pname')) && (await text1('.spage .sph .pname')) === 'Pg Settings' && (await count('.spage .fld')) === 6);
    await click(h, '.rail .ri.host[title="Home"]');
    await until(5_000, () => exists(`.tile[data-id="${S}"]`));
    await ctx(S);
    await until(5_000, () => exists('.menu .mi'));
    await click(h, '.menu .mi[data-act="permissions"]');
    check('UI-menus-tile-permissions', await until(5_000, async () => (await route()) === `settings:privacy/${S}`));
    await click(h, '.rail .ri.host[title="Home"]');
    await until(5_000, () => exists(`.tile[data-id="${S}"]`));
    await ctx(S);
    await until(5_000, () => exists('.menu .mi'));
    await click(h, '.menu .mi[data-act="uninstall"]');
    check('UI-menus-tile-uninstall', await until(5_000, async () => (await route()) === 'settings:plugins') && await until(5_000, () => exists(dlg)) && (await text1(`${dlg} h2`)) === 'Uninstall Pg Settings?' && fs.existsSync(dirS));
    await click(h, `${dlg} .dlg-f .btn`);
    await until(3_000, async () => !(await exists(dlg)));
    check('UI-pg-cancel-focus', await q<boolean>(`document.activeElement !== document.body && !!document.activeElement.closest('.snav, .spage')`)); // a dialog asked from a tile menu has no opener: the focus is not lost to <body>
    // a fixture plugin has neither entry
    await click(h, '.rail .ri.host[title="Home"]');
    await until(5_000, () => exists(`.tile[data-id="${UI2}"]`));
    await q<boolean>(`(document.querySelector('.tile[data-id="${UI2}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 })), true)`);
    check('UI-menus-tile-fixture', await until(5_000, () => exists('.menu .mi')) && !(await menuItems()).includes('Uninstall') && (await menuItems()).includes('Plugin settings'), J(await menuItems()));
    await closeMenu();
    // the header menu of the open view
    check('UI-menus-header-open', await click(h, rail(S)) && await until(10_000, () => exists('.fh .ib[title="Menu"]')) && await click(h, '.fh .ib[title="Menu"]') && await until(5_000, () => exists('.menu .mi')));
    check('UI-menus-header', J(await menuItems()) === J(['Plugin settings', 'Permissions', 'Reload', 'Disable']), J(await menuItems()));
    await click(h, '.menu .mi[data-act="settings"]');
    check('UI-menus-header-settings', await until(5_000, async () => (await route()) === `settings:plugins/${S}`));
    check('UI-pf-from-menus-header', await until(5_000, () => exists('.spage .sph .pname')) && (await text1('.spage .sph .pname')) === 'Pg Settings' && (await count('.spage .fld')) === 6);
    await click(h, rail(S));
    await until(10_000, () => exists('.fh .ib[title="Menu"]'));
    await click(h, '.fh .ib[title="Menu"]');
    await until(5_000, () => exists('.menu .mi'));
    await click(h, '.menu .mi[data-act="permissions"]');
    check('UI-menus-header-permissions', await until(5_000, async () => (await route()) === `settings:privacy/${S}`));

    // ---- the notification panel's link ---------------------------------------------------------------------------------------------------------------
    await click(h, '.rail .ri.host[title="Home"]');
    check('UI-menus-panel-link', await click(h, '.top .ib[title="Notifications"]') && await until(5_000, () => exists('.npanel')) && (await q<boolean>(`(() => { const b = [...document.querySelectorAll('.npanel .btn')].find(x => x.textContent.includes('Mute a plugin in Settings')); return !!b && !b.hidden; })()`)));
    check('UI-menus-panel-keyboard', await q<boolean>(`[...document.querySelectorAll('.npanel .btn')].every(b => b.tabIndex === 0 && b.getAttribute('role') === 'button')`));
    await q<boolean>(`([...document.querySelectorAll('.npanel .btn')].find(x => x.textContent.includes('Mute a plugin in Settings')).click(), true)`);
    check('UI-menus-panel-opens-plugins', await until(5_000, async () => (await route()) === 'settings:plugins') && await until(5_000, () => exists('.spage .tbl > div[data-plugin]')) && (await text1('.snav .si.on')) === 'Plugins' && !(await exists('.npanel')));


    // ---- the plugin's settings form  ---------------------------------------------------------------------------------------------
    const settingsBtn = (id: string) => `${cell(id, 'act')} .btn[aria-label^="Settings of"]`;
    const openForm = async (id: string): Promise<boolean> => (await click(h, settingsBtn(id))) && (await until(5_000, async () => (await route()) === `settings:plugins/${id}`)) && (await until(5_000, () => exists('.spage .sph .pname, .spage .hp-t')));
    const backToTable = async (): Promise<boolean> => (await click(h, '.spage .sph .btn, .spage .hp-b .btn:not(.g)')) && (await until(5_000, async () => (await route()) === 'settings:plugins')) && (await until(5_000, () => exists('.spage .tbl > div[data-plugin]')));
    const fld = (i: number) => `.spage .slab .fld:nth-child(${i})`;
    const type = (sel: string, v: string) => q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); e.value = ${J(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const inputs = () => q<string[]>(`[...document.querySelectorAll('.spage .fld input')].map(e => e.value)`);
    const foot = async () => ({ note: await text1('.spage .ffoot .note2'), bad: await q<string>(`document.querySelector('.spage .ffoot .note2')?.style.color ?? ''`), dis: await q<string[]>(`[...document.querySelectorAll('.spage .ffoot .btn, .spage .sph .btn.sm')].filter(b => !/Plugins/.test(b.textContent)).map(b => b.textContent.trim() + (b.classList.contains('dis') ? ':dis' : ''))`) });
    const evKeys = () => host.evalIn(S, 'window.__events.map(e => e.data.key)') as Promise<string[]>;
    const wait = (f: () => Promise<boolean>) => until(5_000, f);

    check('UI-pf-open', await openForm(S) && (await text1('.snav .si.on')) === 'Plugins' && (await text1('.spage .sph .pname')) === 'Pg Settings' && (await text1('.spage .sph .psub')) === 'v0.0.1 · drawn by EVE-Cyno from the plugin schema'
      && (await exists('.spage .sph .pn2')) && (await count('.spage .fld')) === 6 && (await text1('.spage .eb')) === 'Settings · Plugins' && !(await exists('.spage h1')));
    check('UI-pf-fields', J(await texts('.spage .fld .fl b')) === J(['Display name', 'Range', 'Alerts', 'Filter', 'Region', 'Nickname']) && J(await texts('.spage .fld .dflt')) === J(['Default: Scout', 'Default: 5 jumps', 'Default: off', 'Default: Hostiles only', 'Default: Alpha'])
      && J(await texts('.spage .fld .hlp')) === J(['Shown on the tile.', 'How far to look.', 'Notify on hostiles.']) && (await text1('.spage .fld .num')) === '1 to 10' && (await text1('.spage .fld .u')) === 'jumps'
      && (await count('.spage .fld .row[role="radiogroup"] .rad')) === 3 && (await count('.spage .fld .sel')) === 1, J(await texts('.spage .fld .dflt')));
    check('UI-pf-pristine', J(await inputs()) === J(['Scout', '5', '']) && (await text1(`${fld(3)} .lbl`)) === 'Off' && (await text1(`${fld(5)} .sel`)) === 'Alpha' && (await q<boolean>(`document.querySelectorAll('.spage .fld .rad')[0].classList.contains('on')`))
      && J((await foot()).dis) === J(['Revert:dis', 'Save:dis']) && (await foot()).note === 'No changes' && !(await exists('.spage .fld.ed, .spage .fld.bad, .spage .sum')), J(await foot()));
    // an edit, then two errors on top of it
    await click(h, `${fld(3)} .tog`);
    check('UI-pf-edit', await wait(async () => (await count('.spage .fld.ed')) === 1) && (await text1(`${fld(3)} .lbl`)) === 'On' && (await foot()).note === '1 change' && J((await foot()).dis) === J(['Revert', 'Save']), J(await foot()));
    await type(`${fld(1)} input`, '');
    await type(`${fld(2)} input`, '14');
    check('UI-pf-error', await wait(async () => (await count('.spage .fld.bad')) === 2) && J(await texts('.spage .fld .err')) === J(['Required.', 'Must be between 1 and 10.']) && (await text1('.spage .sum.bad')) === 'Check2 fields need attention'
      && J((await foot()).dis) === J(['Revert', 'Save:dis']) && (await foot()).note === '2 fields need attention' && (await foot()).bad === 'var(--c-bad)' && (await count('.spage .fld.ed')) === 1, J(await foot()));
    await type(`${fld(2)} input`, '7');
    check('UI-pf-error-one', await wait(async () => (await count('.spage .fld.bad')) === 1) && (await text1('.spage .sum.bad')) === 'Check1 field needs attention' && (await text1('.spage .fld .err')) === 'Required.');
    await type(`${fld(1)} input`, 'x'.repeat(41));
    check('UI-pf-error-long', await wait(async () => (await text1('.spage .fld .err')) === 'At most 40 characters.'));
    await type(`${fld(2)} input`, 'abc');
    check('UI-pf-error-nan', await wait(async () => J(await texts('.spage .fld .err')) === J(['At most 40 characters.', 'Must be a number.'])));
    await click(h, '.spage .ffoot .btn:not(.g)');
    check('UI-pf-revert', await wait(async () => (await foot()).note === 'No changes') && J(await inputs()) === J(['Scout', '5', '']) && (await text1(`${fld(3)} .lbl`)) === 'Off' && !(await exists('.spage .fld.ed, .spage .fld.bad, .spage .sum')) && J((await foot()).dis) === J(['Revert:dis', 'Save:dis']));
    check('UI-pf-nothing-stored-by-edits', J((await call<{ fields: { value: unknown }[] }>('plugin.settingsForm', { id: S })).v.fields.map(x => x.value)) === J(['Scout', 5, false, 'hostile', 'a', null]));

    // the select opens a menu and picks a value
    check('UI-pf-select', await click(h, `${fld(5)} .sel`) && await until(5_000, () => exists('.menu .mi')) && J(await menuItems()) === J(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']) && (await text1('.menu .mh')) === 'Region', J(await menuItems()));
    await click(h, '.menu .mi:nth-child(4)'); // .mh is the first child: Charlie
    check('UI-pf-select-pick', await wait(async () => (await text1(`${fld(5)} .sel`)) === 'Charlie') && !(await exists('.menu')) && (await count('.spage .fld.ed')) === 1);
    // Play: the plugin hears the unsaved form, and nothing is saved
    check('UI-pf-play-row', await exists(`${fld(5)} .row .sel`) && (await text1(`${fld(5)} .row .btn.sm`)) === 'Play', await text1(`${fld(5)} .row .btn.sm`));
    await click(h, `${fld(5)} .row .btn.sm`);
    const previews = () => host.evalIn(S, 'window.__previews') as Promise<{ key: string; values: Record<string, unknown> }[]>;
    check('UI-pf-play-heard', await until(5_000, async () => { const p = await previews(); return p.length === 1 && p[0].key === 'region' && p[0].values.region === 'c' && p[0].values.name === 'Scout'; }), J(await previews()));
    check('UI-pf-play-saves-nothing', (await foot()).note === '1 change' && (await count('.spage .fld.ed')) === 1 && (await evKeys()).length === 0
      && J((await call<{ fields: { value: unknown }[] }>('plugin.settingsForm', { id: S })).v.fields.map(x => x.value)) === J(['Scout', 5, false, 'hostile', 'a', null]), J(await foot()));
    // the radios: a click and the arrow keys
    await click(h, `${fld(4)} .row > :nth-child(3)`);
    check('UI-pf-radio', await wait(async () => (await q<boolean>(`document.querySelectorAll('.spage .fld .rad')[2].classList.contains('on')`))) && (await count('.spage .fld.ed')) === 2);
    await q<boolean>(`(document.querySelectorAll('.spage .fld .row > [role="radio"]')[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })), true)`);
    check('UI-pf-radio-arrow', await wait(async () => (await q<boolean>(`document.querySelectorAll('.spage .fld .rad')[1].classList.contains('on')`))));
    // save: the edited keys only, the plugin hears settings.changed per key, the page shows Saved
    await type(`${fld(1)} input`, 'Rover');
    await type(`${fld(2)} input`, '8');
    await click(h, `${fld(3)} .tog`);
    check('UI-pf-edit-many', await wait(async () => (await foot()).note === '5 changes') && J((await foot()).dis) === J(['Revert', 'Save']));
    await click(h, '.spage .ffoot .btn.g');
    check('UI-pf-save', await wait(async () => exists('.spage .ffoot .tag.ok')) && (await text1('.spage .ffoot .tag.ok')) === 'Saved' && (await text1('.spage .ffoot .note2')) === 'Pg Settings uses the new settings now.'
      && J((await foot()).dis) === J(['Revert:dis', 'Save:dis']) && !(await exists('.spage .fld.ed')), J(await foot()));
    check('UI-pf-save-event', await until(5_000, async () => (await evKeys()).length === 5) && J([...(await evKeys())].sort()) === J(['alerts', 'filter', 'name', 'range', 'region']), J(await evKeys()));
    // the values survive a reload of the page
    check('UI-pf-save-survives', await backToTable() && await openForm(S) && J(await inputs()) === J(['Rover', '8', '']) && (await text1(`${fld(3)} .lbl`)) === 'On' && (await text1(`${fld(5)} .sel`)) === 'Charlie' && (await q<boolean>(`document.querySelectorAll('.spage .fld .rad')[1].classList.contains('on')`))
      && (await foot()).note === 'No changes');
    // a single edit sends one key
    await type(`${fld(1)} input`, 'Rover2');
    await click(h, '.spage .ffoot .btn.g');
    check('UI-pf-save-only-edited', await wait(async () => exists('.spage .ffoot .tag.ok')) && J((await evKeys()).slice(5)) === J(['name']), J(await evKeys()));
    // Restore defaults fills the defaults in as edits
    await click(h, '.spage .ffoot .lnk');
    check('UI-pf-defaults', await wait(async () => (await foot()).note === '5 changes') && J(await inputs()) === J(['Scout', '5', '']) && (await text1(`${fld(3)} .lbl`)) === 'Off' && (await text1(`${fld(5)} .sel`)) === 'Alpha' && (await count('.spage .fld.ed')) === 5
      && J((await call<{ fields: { value: unknown }[] }>('plugin.settingsForm', { id: S })).v.fields.map(x => x.value)) === J(['Rover2', 8, true, 'neutral', 'c', null]), J(await foot()));
    await click(h, '.spage .ffoot .btn:not(.g)');
    check('UI-pf-defaults-revert', await wait(async () => (await foot()).note === 'No changes') && J(await inputs()) === J(['Rover2', '8', '']));
    // an optional text emptied and saved is removed: the field reads empty again, the plugin hears one change for the key, nothing stays stored
    await type(`${fld(6)} input`, 'Bob');
    await click(h, '.spage .ffoot .btn.g');
    check('UI-pf-save-nick', await wait(async () => exists('.spage .ffoot .tag.ok')) && (await call<{ fields: { value: unknown }[] }>('plugin.settingsForm', { id: S })).v.fields[5].value === 'Bob' && J((await evKeys()).slice(6)) === J(['nickname']));
    await type(`${fld(6)} input`, '');
    check('UI-pf-clear-edit', await wait(async () => (await foot()).note === '1 change') && !(await exists('.spage .fld.bad')));
    await click(h, '.spage .ffoot .btn.g');
    check('UI-pf-save-clear', await wait(async () => exists('.spage .ffoot .tag.ok')) && (await inputs())[2] === '' && (await call<{ fields: { value: unknown }[] }>('plugin.settingsForm', { id: S })).v.fields[5].value === undefined
      && J((await evKeys()).slice(6)) === J(['nickname', 'nickname']) && !Object.hasOwn(host.contributions.getSettings(S), 'nickname'), J(await evKeys()));
    // the host's own message under the field (the host refuses a value the page accepted), the edit kept, nothing stored
    const realSet = host.contributions.setSettings.bind(host.contributions);
    host.contributions.setSettings = async () => ({ errors: { range: 'Host says no.' } });
    await type(`${fld(2)} input`, '9');
    await click(h, '.spage .ffoot .btn.g');
    check('UI-pf-host-message', await wait(async () => (await text1('.spage .fld.bad .err')) === 'Host says no.') && (await foot()).note === '1 field needs attention' && J((await foot()).dis) === J(['Revert', 'Save:dis']), J(await foot()));
    host.contributions.setSettings = realSet;
    check('UI-pf-host-message-stored', (await call<{ fields: { value: unknown }[] }>('plugin.settingsForm', { id: S })).v.fields[1].value === 8);
    await click(h, '.spage .ffoot .btn:not(.g)');
    await wait(async () => (await foot()).note === 'No changes');
    // a refusal by the host: the host's own message under the field (the host checks again; the page's rule is bypassed here by a value the page accepts)
    check('UI-pf-host-refuses', (await call<{ errors: Record<string, string> }>('plugin.saveSettings', { id: S, values: { range: 99 } })).v.errors.range === 'Must be between 1 and 10.');

    // the narrow window: the form has Revert and Save in the header
    check('UI-pf-narrow', await sizeTo(960, 600, 'narrow') && await until(5_000, () => exists('.spage.n1 .sph .btn.sm.g')) && (await count('.spage.n1 .sph .btn.sm')) === 3 && !(await exists('.spage .ffoot .btn.g'))
      && J((await foot()).dis) === J(['Revert:dis', 'Save:dis']) && (await text1('.spage .sph .psub')) === 'v0.0.1' && (await count('.spage .fld')) === 6, J(await foot()));
    await click(h, `${fld(3)} .tog`);
    check('UI-pf-narrow-edit', await wait(async () => (await foot()).note === '1 change') && J((await foot()).dis) === J(['Revert', 'Save']));
    check('UI-pf-narrow-keeps-edits', await sizeTo(1280, 760, 'g3') && await wait(async () => (await count('.spage .fld.ed')) === 1) && (await foot()).note === '1 change' && (await text1(`${fld(3)} .lbl`)) === 'Off');
    await click(h, `${fld(3)} .tog`);
    check('UI-pf-narrow-kept-back', await wait(async () => (await foot()).note === 'No changes') && (await count('.spage .fld.ed')) === 0);
    await click(h, `${fld(3)} .tog`);
    check('UI-pf-wide-keeps-edits', await sizeTo(960, 600, 'narrow') && await until(5_000, () => exists('.spage.n1 .sph .btn.sm.g')) && await wait(async () => (await foot()).note === '1 change') && (await count('.spage .fld.ed')) === 1);
    // a focused field keeps the focus across a layout switch (it must not fall back to Back, where a Space would leave the page)
    const focusedField = await q<string>(`(document.querySelector('.spage .fld input').focus(), document.activeElement.dataset.focus ?? '')`);
    check('UI-pf-switch-keeps-focus', focusedField.startsWith('fld-') && await sizeTo(1280, 760, 'g3') && await wait(async () => (await foot()).note === '1 change')
      && await wait(() => q<boolean>(`document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.focus === ${JSON.stringify(focusedField)} && !!document.activeElement.closest('.spage')`)),
      await q<string>(`document.activeElement.tagName + ':' + (document.activeElement.dataset.focus ?? '')`));
    await sizeTo(1280, 760, 'g3');
    await click(h, '.spage .ffoot .btn:not(.g)');
    await wait(async () => (await foot()).note === 'No changes');

    // the cursor over the whole form
    check('UI-cursor-form', await until(5_000, () => exists('.spage .fld .sel')) && await (async () => { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .tog', '.spage .sel', '.spage .rad', '.spage .lnk', '.spage .btn.dis'])); return cursorOk(r, true); })());
    check('UI-pf-text-cursor', await q<boolean>(`getComputedStyle(document.querySelector('.spage .fld input')).cursor === 'text' && getComputedStyle(document.querySelector('.spage .fld .inp')).cursor === 'text'`));
    check('UI-pf-back', await backToTable());

    // no settings, and a schema that cannot be drawn
    check('UI-pf-none', await openForm(UI2) && (await text1('.spage .slab .note span')) === 'This plugin has no settings.' && !(await exists('.spage .fld')) && (await exists('.spage .sph .pname')));
    await backToTable();
    const dirX = install(BAD_FIXTURE, X, 'Pg Broken');
    check('UI-pf-undrawable-add', host.registry.addPluginDir(dirX).ok === true && (await (async () => { await preGrant(X); await host.registry.activate(X); return until(10_000, () => host.isReady(X)); })()));
    const homeIds = (await call<{ id: string }[]>('home.list')).v.map(i => i.id);
    if (!homeIds.includes(X)) await call('home.reorder', { ids: [...homeIds, X] });
    await click(h, '.rail .ri.host[title="Home"]');
    check('UI-pf-undrawable-open', await openPage() && await until(5_000, () => exists(settingsBtn(X))) && await openForm(X));
    check('UI-pf-undrawable', (await text1('.spage .hp.bad .hp-t')) === 'Settings could not be shown' && (await text1('.spage .hp.bad p')).includes('Pg Broken') && !(await exists('.spage .fld')), await text1('.spage .hp.bad p'));
    check('UI-pf-report', await click(h, '.spage .hp-b .btn.g') && await until(5_000, async () => opened.length === 1) && opened[0].startsWith('https://discord.gg/'), opened.join());
    opened.length = 0;
    check('UI-pf-undrawable-back', await backToTable());

    // an `x-multiline` string is a monospace box of 10 rows; 5000 characters (over the single-line cap) save, 70000 do not
    {
      const M = `dev.evecyno.test.pgm${run}`;
      const dirM = install(SETTINGS_FIXTURE, M, 'Pg Multiline');
      const fM = path.join(dirM, 'plugin.json'), mM = JSON.parse(fs.readFileSync(fM, 'utf8')) as { contributes: { settings: { properties: Record<string, unknown> } } };
      mM.contributes.settings.properties = { net: { type: 'string', title: 'Network', description: 'One per line.', 'x-multiline': true, maxLength: 65536, default: '' } };
      fs.writeFileSync(fM, JSON.stringify(mM, null, 2));
      check('UI-pf-multiline-add', host.registry.addPluginDir(dirM).ok === true && (await (async () => { await preGrant(M); await host.registry.activate(M); return until(10_000, () => host.isReady(M)); })()));
      const ids = (await call<{ id: string }[]>('home.list')).v.map(i => i.id);
      if (!ids.includes(M)) await call('home.reorder', { ids: [...ids, M] });
      await click(h, '.rail .ri.host[title="Home"]');
      check('UI-pf-multiline-open', await openPage() && await until(5_000, () => exists(settingsBtn(M))) && await openForm(M));
      const area = '.spage .slab .fld textarea';
      check('UI-pf-multiline-box', await exists(area) && !(await exists('.spage .slab .fld input'))
        && await q<boolean>(`(() => { const a = document.querySelector(${J(area)}); const cs = getComputedStyle(a); return a.rows === 10 && /mono|Consolas|Menlo/i.test(cs.fontFamily) && a.getAttribute('aria-label') === 'Network'; })()`));
      await type(area, 'A -> B\n' + 'x'.repeat(4993));
      check('UI-pf-multiline-5000', await wait(async () => (await foot()).note === '1 change') && !(await exists('.spage .fld.bad')), J(await foot()));
      await click(h, '.spage .ffoot .btn.g');
      check('UI-pf-multiline-saved', await wait(async () => exists('.spage .ffoot .tag.ok')) && (await call<{ fields: { value: unknown }[] }>('plugin.settingsForm', { id: M })).v.fields[0].value === 'A -> B\n' + 'x'.repeat(4993));
      await type(area, 'y'.repeat(70000));
      check('UI-pf-multiline-over', await wait(async () => (await text1('.spage .fld .err')) === 'At most 65536 characters.') && J((await foot()).dis) === J(['Revert', 'Save:dis']) && await q<boolean>(`document.querySelector(${J(area)}).getAttribute('aria-invalid') === 'true'`), J(await foot()));
      check('UI-pf-multiline-back', await click(h, '.spage .ffoot .btn:not(.g)') && await backToTable());
    }

    // ---- the developer slab: selected by the design's data-state, never by a repo-only class or id ------------
    const slab = '.spage [data-state^="pg-dev-slab"]';
    const slabState = () => q<string>(`document.querySelector(${J(slab)})?.dataset.state ?? ''`);
    const dev = async (m: string) => (await call<{ on: boolean }>(m)).v;
    const devSwitch = `${slab} > .hr:first-child .tog`, devPick = `${slab} > .hr:nth-child(2) .btn:not(.g)`, devReload = `${slab} > .hr:nth-child(2) .btn.g`;
    const pressed = async (sel: string, calls = 1): Promise<boolean> => { // a press the page must handle: the dialog opens `calls` more times (none is dropped), whatever the page is doing
      const n = pickCalls + calls;
      return (await clickG(h, sel)) && (await wait(async () => pickCalls >= n)); // a real click carries a user gesture; dev.pickFolder refuses without one
    };
    const devLine = () => text1(`${slab} > .hr:last-child span:last-child`);
    const folderTagOf = (id: string) => exists(`${cell(id, 'status')} [data-state="pg-dev-tag"]`);
    const waitSlab = (state: string) => wait(async () => (await slabState()) === state);
    check('UI-dev-off-default', (await slabState()) === 'pg-dev-slab-off' && (await text1(`${slab} b`)) === 'Load a plugin from a folder'
      && (await text1(`${slab} .sub`)) === 'For plugin authors. Off by default. The plugin gets the same checks and permission prompts as any other.'
      && (await count(`${slab} > .hr`)) === 1 && !(await exists('.spage [data-state="pg-dev-tag"]')) && !(await q<boolean>(`document.querySelector(${J(devSwitch)}).classList.contains('on')`))
      && (await q<boolean>(`document.querySelector('[data-src-slab]').nextElementSibling.querySelector('[data-state^="pg-dev-slab"]') !== null`)));
    // a folder named by its id, a copy of fixture hello under a free id
    const mkFolder = (id: string, dirName = id): string => {
      const dir = path.join(devRoot, dirName);
      fs.cpSync(FIXTURE, dir, { recursive: true });
      const f = path.join(dir, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      m.id = id; m.name = 'Pg Folder';
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
      return dir;
    };
    const FOLDER_ID = `dev.evecyno.test.pgf${run}`;
    const folderDir = mkFolder(FOLDER_ID);
    const shadowDir = mkFolder(S); // the id of an installed plugin (A is uninstalled by now) (the manifest id decides, not the folder name)
    const brokenDir = mkFolder(`dev.evecyno.test.pgw${run}`, `broken-json${run}`); // a folder whose plugin.json is not JSON: not loadable (a differing directory name no longer is the reason)
    fs.writeFileSync(path.join(brokenDir, 'plugin.json'), '{ this is not json');
    const anyNameDir = mkFolder(`dev.evecyno.test.pgn${run}`, `not-the-id${run}`); // the name differs from the manifest id: loads all the same
    const ANY_ID = `dev.evecyno.test.pgn${run}`;
    const plainFile = path.join(devRoot, 'notes.txt');
    fs.writeFileSync(plainFile, 'x');
    check('UI-dev-switch-on', await clickG(h, devSwitch) && await waitSlab('pg-dev-slab-on') && (await count(`${slab} > .hr`)) === 2 && (await text1(`${slab} > .hr:nth-child(2) .inp`)) === ''
      && (await q<boolean>(`document.querySelector(${J(devSwitch)}).getAttribute('aria-checked') === 'true'`)) && (await dev('dev.state')).on === true,
      J([await slabState(), await count(`${slab} > .hr`), await text1(`${slab} > .hr:nth-child(2) .inp`) === '']));
    devPicked = folderDir;
    check('UI-dev-pick', await pressed(devPick) && await wait(async () => folderTagOf(FOLDER_ID)) && (await text1(`${cell(FOLDER_ID, 'status')} [data-state="pg-dev-tag"]`)) === 'From folder'
      && (await text1(`${cell(FOLDER_ID, 'name')} .pn2`)) === 'Pg Folder' && (await q<boolean>(`document.querySelectorAll('.spage [data-state="pg-dev-tag"]').length === 1`))
      && (await slabState()) === 'pg-dev-slab-on' && (await text1(`${slab} .mono`)) === 'Pg Folder 0.0.1' && (await text1(`${slab} .tag.ok`)) === 'Loaded' && (await text1(`${slab} > .hr:nth-child(2) .inp`)) === folderDir);
    const origin = () => host.evalIn(FOLDER_ID, 'performance.timeOrigin') as Promise<number>;
    await until(10_000, async () => { try { return host.isReady(FOLDER_ID) && (await origin()) > 0; } catch { return false; } });
    const t0 = await origin();
    fs.utimesSync(path.join(folderDir, 'index.html'), new Date(), new Date(Date.now() + 5));
    fs.appendFileSync(path.join(folderDir, 'index.html'), '\n');
    check('UI-dev-reload', await until(10_000, async () => { try { return (await origin()) !== t0; } catch { return false; } }));
    // the Reload button reads the folder again too
    const t1 = await origin();
    check('UI-dev-reload-button', await clickG(h, devReload) && await until(10_000, async () => { try { return (await origin()) !== t1; } catch { return false; } }));
    // problems: one design line each, under the folder line
    devPicked = plainFile;
    check('UI-dev-not-a-folder', await pressed(devPick) && await waitSlab('pg-dev-slab-problem') && (await devLine()) === 'This is not a folder' && (await text1(`${slab} .tag.bad`)) === 'Problem' && (await folderTagOf(FOLDER_ID)));
    devPicked = brokenDir;
    check('UI-dev-not-loadable', await pressed(devPick) && await wait(async () => (await devLine()) === 'plugin.json cannot be loaded') && (await slabState()) === 'pg-dev-slab-problem' && !(await folderTagOf(FOLDER_ID)));
    devPicked = shadowDir;
    check('UI-dev-shadow', await pressed(devPick) && await wait(async () => (await devLine()) === 'Another plugin already uses this id') && (await slabState()) === 'pg-dev-slab-problem'
      && !(await exists('.spage [data-state="pg-dev-tag"]')) && (await listRow(S)) !== undefined && host.registry.dirOf(S) === dirS);
    devPicked = folderDir;
    check('UI-dev-fixed', await pressed(devPick) && await waitSlab('pg-dev-slab-on') && await wait(async () => folderTagOf(FOLDER_ID)), J([await slabState(), await devLine(), await folderTagOf(FOLDER_ID), await exists(cell(FOLDER_ID, 'name'))]));
    devPicked = anyNameDir;
    check('UI-dev-any-folder-name', await pressed(devPick) && await waitSlab('pg-dev-slab-on') && await wait(async () => folderTagOf(ANY_ID)) && !(await folderTagOf(FOLDER_ID)) && host.registry.dirOf(ANY_ID) !== undefined,
      J([await slabState(), await devLine(), await folderTagOf(ANY_ID)]));
    devPicked = folderDir;
    check('UI-dev-any-name-back', await pressed(devPick) && await waitSlab('pg-dev-slab-on') && await wait(async () => folderTagOf(FOLDER_ID)) && !(await folderTagOf(ANY_ID)));
    // two quick presses of Choose folder: both reach the host, in order (the second one is not dropped while the first is answered)
    const before = pickCalls;
    devPicked = plainFile;
    check('UI-dev-double-press', await pageG<boolean>(h, `(() => { const b = document.querySelector(${J(devPick)}); b.click(); b.click(); return true; })()`) && await wait(async () => pickCalls === before + 2)
      && await waitSlab('pg-dev-slab-problem') && (await devLine()) === 'This is not a folder', String(pickCalls - before));
    devPicked = folderDir;
    check('UI-dev-double-press-settled', await pressed(devPick) && await waitSlab('pg-dev-slab-on') && await wait(async () => folderTagOf(FOLDER_ID)),
      J([await slabState(), (await listRow(FOLDER_ID)) !== undefined, (await call<{ id: string }[]>('home.list')).v.some(x => x.id === FOLDER_ID), host.registry.dirOf(FOLDER_ID) !== undefined, host.isReady(FOLDER_ID), host.registry.state(FOLDER_ID), await count('.spage .tbl > div[data-col="name"]'), (await call<{ id: string }[]>('plugins.list')).v.length, await q<string>(`document.querySelector('.main')?.dataset.route ?? ''`)]));
    check('UI-dev-off-unloads', await click(h, devSwitch) && await waitSlab('pg-dev-slab-off') && await wait(async () => !(await exists(cell(FOLDER_ID, 'name')))) && (await listRow(FOLDER_ID)) === undefined
      && !(await exists('.spage [data-state="pg-dev-tag"]')) && (await dev('dev.state')).on === false && host.registry.dirOf(FOLDER_ID) === undefined);

    // ---- the Plugin sources slab, its dialogs and the source on each row (testmode-plugins-sources.ts) ------------------------------------------------------------------
    await sourcesChecks({ h, check });

    // ---- the cursor and the console ------------------------------------------------------------------------------------------------------------------
    check('UI-cursor', await until(5_000, () => exists('.spage .tbl .tog')) && await (async () => { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .tbl .tog', '.spage .tbl .btn', '.spage .tbl .ib'])); return cursorOk(r); })());
    check('UI-no-name-in-console', leaks().length === 0 && opened.length === 0, leaks().join(' | '));
    await sleep(0);

    fs.rmSync(path.join(userData, 'dev-folder.json'), { force: true }); // the folder of this run is deleted with its temp directory
    clearTimeout(timer);
    done(failed.length === 0, failed.join(', '));
  } catch (e) {
    clearTimeout(timer);
    console.log('FAIL UI-plugins-run:', String((e as Error)?.stack ?? e).slice(0, 400));
    done(false, 'crashed');
  }
}
