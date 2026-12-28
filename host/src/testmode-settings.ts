// --test=ui-settings (test builds only): Settings  driven through the main window's page.
// The product starts on the test seams: a scripted vault (FakeCynod), the real permission prompter, the browser is the stub `openExternal`.
// Eight fake pilots (nameguard knows them) in two groups and one ungrouped; nothing here prints a name or an id.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { FakeCynod } from './hostapi/fakecynod';
import esiScopes from './schemas/esi-scopes.json';
import { installNameGuard } from './nameguard';
import { m4LineChecks, optionalLineChecks, scriptBeginAdd } from './testmode-characters';
import type { EsiGet } from './presence';
import type { StartProduct } from './testmode-tray';
import { allowAll, copyPlugin, done } from './testmodes';
import { ScriptedPrompter, emptyGranted, ensureGrant } from './grants';
import { jsonReply, startFakeAi } from './fakeai';
import { writeFakeClaude } from './fakeclaude';
import { AI_TEST_TEXT as T } from './ai/types';
import { permLines, permTags } from './permtext';
import { capNotice } from './hostui/settings-ai';
import type { AiSettingsView } from '../shared/hostui';
import { CID, CONFIRM_ARMED_MS, LOCATION_SCOPE, PILOT_NUMBERS, booted, clearWindowSpots, clickG as click, pageG, clickArmedG as clickArmed, cursorJs, cursorOk, early, loaded, page, pressEarly, reporter, until } from './testmode-ui';
import type { CursorReport } from './testmode-ui';
// Every click of this page carries a user activation, as a real click does: the AI saves (key, trusted host, data key, Claude Code consent) need one (`meta.gesture`).

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const NAV_ORDER = ['Characters', 'AI', 'Hotkeys and thumbnails', 'Notifications', 'Privacy', 'Plugins', 'Appearance', 'Updates', 'About']; // Section order

export async function runUiSettingsTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const report = reporter(failed);
  const check = (name: string, ok: boolean, extra = ''): void => report(name, ok, extra.replace(/Pilot [A-Z][a-z]+|90{6}\d\d/g, '#'));
  const leaks = installNameGuard();
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  try {
    fs.rmSync(path.join(app.getPath('userData'), 'vault-settings.json'), { force: true }); // the default bundle (an earlier run may have left all-read)
    const std = esiScopes.standard as string[];
    const stamp = { addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' };
    const mk = (n: number, o: { scopes?: string[]; needsReauth?: boolean } = {}) =>
      ({ id: CID(n), name: `Pilot ${PILOT_NUMBERS[n - 1]}`, scopes: o.scopes ?? std, ...(o.needsReauth ? { needsReauth: true } : {}), ...stamp });
    // 1 to 5 Main (5 lacks the location scope), 6 and 7 Miners (7 has a dead sign-in), 8 in no group
    const ALL = [mk(1), mk(2), mk(3), mk(4), mk(5, { scopes: std.filter(s => s !== LOCATION_SCOPE) }), mk(6), mk(7, { needsReauth: true }), mk(8)];
    const NAME = (n: number): string => `Pilot ${PILOT_NUMBERS[n - 1]}`;
    const fake = new FakeCynod();
    fake.vaultFull = [...ALL];
    scriptBeginAdd(fake);
    fake.handlers['vault.remove'] = p => { const id = (p as { characterId: number }).characterId; fake.vaultFull = fake.vaultFull!.filter(c => c.id !== id); return true; };
    // The keychain behind Settings > AI (SET-ai-*): a map of secrets, a lock (every secret call answers keychain_unavailable) and a gate that holds a write.
    const secrets = new Map<string, string>();
    const kc: { locked: boolean; hold: Promise<void> | null; getError: string } = { locked: false, hold: null, getError: '' };
    const lockedErr = () => Object.assign(new Error('locked'), { code: 'keychain_unavailable' });
    fake.handlers['vault.secretGet'] = p => { if (kc.locked) throw lockedErr(); if (kc.getError) throw Object.assign(new Error('unreadable'), { code: kc.getError }); const { ns, id } = p as { ns: string; id: string }; const v = secrets.get(`${ns}:${id}`); return v === undefined ? null : { value: v }; };
    fake.handlers['vault.secretSet'] = async p => { if (kc.hold) await kc.hold; if (kc.locked) throw lockedErr(); const { ns, id, value } = p as { ns: string; id: string; value: string }; secrets.set(`${ns}:${id}`, value); return true; };
    fake.handlers['vault.secretDelete'] = p => { if (kc.locked) throw lockedErr(); const { ns, id } = p as { ns: string; id: string }; secrets.delete(`${ns}:${id}`); return true; };
    const esiGet: EsiGet = async () => ({ status: 404, body: null });
    const opened: string[] = [];
    clearWindowSpots();
    fs.rmSync(path.join(app.getPath('userData'), 'ai'), { recursive: true, force: true }); // the profile outlives a run: the AI settings and usage of an earlier run are not this one's
    const h = await start({ hidden: false, dirs: [], prompter: allowAll(), esiGet, vaultCall: (m, p) => fake.call(m, p), openExternal: async u => { opened.push(u); }, characters: () => [] });
    const wc = () => h.mainWindow.hostView()!.webContents;
    const J = JSON.stringify;
    const q = <T>(js: string) => page<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const rectOf = (sel: string) => q<{ x: number; y: number; w: number; h: number } | null>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    const slabHeads = () => texts('.spage .slab[data-group] > div:first-child h4');
    const ESI = '.spage > .slab:not([data-group])';
    const rowSel = (n: number) => `.spage .hr[data-id="${CID(n)}"]`;
    const btnIn = (scope: string, label: string) => q<boolean>(`(() => { const b = [...document.querySelectorAll(${J(scope + ' .btn')})].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const key = (sel: string, k: string) => q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.focus(); e.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(k)}, bubbles: true, cancelable: true })); return true; })()`);
    const setField = (v: string) => q<boolean>(`(() => { const i = document.querySelector('input[data-repo-only]'); if (!i) return false; i.value = ${J(v)}; return true; })()`);
    const dlgUp = () => exists('.scrim.below > .dlg');
    const dlgGone = () => until(5_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main'));
    const dlgBtn = (label: string) => q<boolean>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const groupOf = (n: number): string | null => h.groups.list().find(g => g.characterIds.includes(CID(n)))?.name ?? null;
    const sizeTo = async (w: number, mode: string): Promise<boolean> => {
      h.main()!.setBounds({ x: 100, y: 100, width: w, height: 760 });
      return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
    };
    const fieldGone = () => until(6_000, async () => !(await exists('input[data-repo-only]')));
    const settle = async (f: () => boolean | Promise<boolean>): Promise<boolean> => until(6_000, f);

    check('UI-load', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)));
    for (const g of h.groups.list()) h.groups.remove(g.id);
    const main = h.groups.create('Main'), miners = h.groups.create('Miners');
    h.groups.setMembers(main.id, [1, 2, 3, 4, 5].map(CID));
    h.groups.setMembers(miners.id, [6, 7].map(CID));
    check('UI-size-wide', await sizeTo(1280, 'g3'));
    check('UI-vault-ready', await until(10_000, () => Promise.resolve(h.charactersModel.view().characters.length === 8)));

    // ---- UI-set-shell: the top bar's button and the rail item open Settings with the shown sections ---------------------------------
    check('UI-set-live', !(await q<boolean>(`document.querySelector('.top .ib[title="Settings"]').hidden`)) && !(await q<boolean>(`document.querySelector('.rail .ri.host[title="Settings"]').hidden`)));
    check('UI-set-open-ib', await click(h, '.top .ib[title="Settings"]') && await settle(async () => (await route()) === 'settings:characters') && await exists('.snav'));
    check('UI-set-shell', J(await texts('.snav .si:not([hidden])')) === J(NAV_ORDER) && (await count('.snav .si')) === 9 && (await count('.snav .si[hidden]')) === 0
      && J(await texts('.snav .si.on')) === J(['Characters']) && (await exists('.top .ib[title="Settings"].on')) && (await exists('.rail .ri.host[title="Settings"].on')), J(await texts('.snav .si:not([hidden])')));
    check('UI-set-nav-order', J(await texts('.snav .si')) === J(NAV_ORDER), J(await texts('.snav .si')));
    // a route to a section that does not exist falls back to the first one (every section is shown since the AI page)
    check('UI-set-route-form', J(await q(`import('./js/settings.js').then(m => [m.splitPage('plugins/a.b'), m.splitPage('privacy'), m.sectionOf('about/x').id, m.sectionOf('ai/a.b').id, m.sectionOf('zzz/a.b').id])`))
      === J([{ id: 'plugins', arg: 'a.b' }, { id: 'privacy' }, 'about', 'ai', 'characters']));
    // a valid route echoes its argument, a fallback drops it; choosing the open section while a route argument is set goes back to the plain page
    check('UI-set-route-arg', J(await q(`import('./js/settings.js').then(m => { const div = document.createElement('div'); const nav = [];
      const acts = { narrow: () => false, reauth() {}, add() {}, navigate: p => nav.push(p) };
      const a = m.mountSettings(div, acts, 'about/x'), b = m.mountSettings(document.createElement('div'), acts, 'zzz/x');
      const echoed = [a.page(), b.page()];
      div.querySelector('.si[data-page="about"]').click();
      const c = m.mountSettings(div, acts, 'about'); div.querySelector('.si[data-page="about"]').click();
      a.destroy(); b.destroy(); c.destroy(); return [echoed, nav]; })`)) === J([['about/x', 'characters'], ['about']]));
    check('UI-set-head', (await text1('.spage h1')) === 'Characters' && (await text1('.spage > p')) === 'ESI access, groups, re-authorise, remove.' && (await text1('.spage .eb')) === 'Settings');
    check('UI-set-rail-leaves', await click(h, '.rail .ri.host[title="Home"]') && await settle(async () => (await route()) === 'home') && !(await exists('.snav')) && !(await exists('.rail .ri.host[title="Settings"].on')));
    check('UI-set-open-rail', await click(h, '.rail .ri.host[title="Settings"]') && await settle(async () => (await route()) === 'settings:characters') && await exists('.snav'));

    // ---- UI-set-narrow ------------------------------------------------------------------------------------------------------------------
    check('UI-set-narrow-size', await sizeTo(960, 'narrow'));
    check('UI-set-narrow', await settle(async () => J(await texts('.stabs span:not([hidden])')) === J(NAV_ORDER.map(t => (t === 'Hotkeys and thumbnails' ? 'Hotkeys' : t)))) && !(await exists('.snav')) && (await exists('.spage.n1'))
      && J(await texts('.stabs span.on')) === J(['Characters']) && (await count('.stabs span')) === 9 && (await count('.stabs span[hidden]')) === 0 && (await text1('.spage h1')) === 'Characters', J(await texts('.stabs span')));
    check('UI-set-narrow-order', J(await texts('.stabs span')) === J(NAV_ORDER.map(t => (t === 'Hotkeys and thumbnails' ? 'Hotkeys' : t))), J(await texts('.stabs span')));
    check('UI-set-narrow-groups', J(await slabHeads()) === J(['Main · 5', 'Miners · 2', 'No group · 1']));
    check('UI-set-narrow-back', await sizeTo(1280, 'g3') && await settle(async () => (await exists('.snav')) && !(await exists('.stabs'))));

    // ---- UI-set-groups ------------------------------------------------------------------------------------------------------------------
    check('UI-set-groups', J(await slabHeads()) === J(['Main · 5', 'Miners · 2', 'No group · 1']), J(await slabHeads()));
    const rowFacts = (n: number) => q<{ grab: boolean; av: string; name: string; sub: string; btns: string[]; remove: boolean; online: boolean }>(`(() => { const r = document.querySelector(${J(rowSel(n))}); if (!r) return null;
      return { grab: !!r.querySelector('.grab'), av: r.querySelector('.av')?.firstChild?.textContent ?? '', name: r.querySelector('.gr b')?.textContent ?? '', sub: r.querySelector('.sub')?.textContent.trim() ?? '',
        btns: [...r.querySelectorAll('.btn')].map(b => b.textContent.trim()), remove: !!r.querySelector('.ib[title="Remove"]'), online: r.querySelector('.av').classList.contains('on') }; })()`);
    const f1 = await rowFacts(1);
    check('UI-set-row', !!f1 && f1.grab && f1.av === 'PO' && f1.name === NAME(1) && f1.sub === `${std.length} permissions` && J(f1.btns) === J([]) && f1.remove, J(f1));
    const f7 = await rowFacts(7);
    check('UI-set-row-reauth-now', !!f7 && f7.sub === 'Re-authorisation needed' && J(f7.btns) === J(['Re-authorise now']) && f7.remove && f7.grab, J(f7));
    const f5 = await rowFacts(5);
    check('UI-set-row-missing', !!f5 && f5.sub === `${std.length - 1} permissions` && J(f5.btns) === J(['Re-authorise']), J(f5));
    check('UI-set-members', J(await texts('.spage .slab[data-group] > .hr .gr b')) === J([1, 2, 3, 4, 5, 6, 7, 8].map(NAME)));
    check('UI-set-footer', J(await texts('.spage > div:last-child .btn')) === J(['Add characters', 'New group']) && (await text1('.spage > div:last-child .note2')) === 'Drag a row to move it to another group.');
    check('UI-set-add', await btnIn('.spage > div:last-child', 'Add characters') && await until(8_000, () => exists('.scrim.below > .dlg')) && (await text1('.scrim .dlg h2')) === 'Sign in');
    await q(`(() => { [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === 'Cancel')?.click(); return true; })()`);
    check('UI-set-add-closed', await dlgGone());

    // ---- UI-set-new-group ----------------------------------------------------------------------------------------------------------------
    check('UI-set-new-group-open', await btnIn('.spage > div:last-child', 'New group') && await exists('input[data-repo-only]') && J(await texts('.spage > div:last-child .btn')) === J(['Add characters', 'Create group', 'Cancel']));
    check('UI-set-new-group-empty-refused', await key('input[data-repo-only]', 'Enter') && (await text1('.spage .tag.warn[role="alert"]')) === 'Enter a name.' && h.groups.list().length === 2);
    check('UI-set-new-group-long-refused', await setField('x'.repeat(41)) && await key('input[data-repo-only]', 'Enter') && (await text1('.spage .tag.warn[role="alert"]')) === 'At most 40 characters.' && h.groups.list().length === 2);
    check('UI-set-new-group-enter', await setField('Haulers') && await key('input[data-repo-only]', 'Enter') && await settle(() => Promise.resolve(h.groups.list().some(g => g.name === 'Haulers')))
      && await settle(async () => J(await slabHeads()) === J(['Main · 5', 'Miners · 2', 'Haulers · 0', 'No group · 1'])) && !(await exists('input[data-repo-only]')), J(await slabHeads()));
    check('UI-set-empty-group', (await text1('.slab[data-group] .note2')) === 'No characters yet. Drag a row here.');
    check('UI-set-new-group-escape', await btnIn('.spage > div:last-child', 'New group') && await key('input[data-repo-only]', 'Escape') && !(await exists('input[data-repo-only]')) && h.groups.list().length === 3);

    // ---- UI-set-rename -------------------------------------------------------------------------------------------------------------------
    const headBtn = (slabIdx: number, label: string) => q<boolean>(`(() => { const s = document.querySelectorAll('.spage .slab[data-group]')[${slabIdx}]; const b = [...s.querySelectorAll(':scope > div:first-child .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    check('UI-set-rename-open', await headBtn(0, 'Rename') && (await q<string>(`document.querySelector('input[data-repo-only]')?.value ?? ''`)) === 'Main' && (await exists('.slab[data-group] .inp.f')));
    check('UI-set-rename-41-refused', await setField('y'.repeat(41)) && await key('input[data-repo-only]', 'Enter') && (await text1('.spage .tag.warn[role="alert"]')) === 'At most 40 characters.' && h.groups.list()[0].name === 'Main');
    check('UI-set-rename-empty-refused', await setField('   ') && await key('input[data-repo-only]', 'Enter') && (await text1('.spage .tag.warn[role="alert"]')) === 'Enter a name.' && h.groups.list()[0].name === 'Main');
    check('UI-set-rename-escape', await key('input[data-repo-only]', 'Escape') && !(await exists('input[data-repo-only]')) && h.groups.list()[0].name === 'Main');
    check('UI-set-rename-save', await headBtn(0, 'Rename') && await setField('Main fleet') && await key('input[data-repo-only]', 'Enter') && await settle(() => Promise.resolve(h.groups.list()[0].name === 'Main fleet'))
      && await settle(async () => (await slabHeads())[0] === 'Main fleet · 5') && !(await exists('input[data-repo-only]')), J(await slabHeads()));
    check('UI-set-rename-40-ok', await headBtn(0, 'Rename') && await setField('z'.repeat(40)) && await key('input[data-repo-only]', 'Enter') && await settle(() => Promise.resolve(h.groups.list()[0].name === 'z'.repeat(40))) && await fieldGone());
    check('UI-set-rename-back', await headBtn(0, 'Rename') && await setField('Main') && await key('input[data-repo-only]', 'Enter') && await settle(() => Promise.resolve(h.groups.list()[0].name === 'Main')) && await fieldGone() && await settle(async () => (await slabHeads())[0] === 'Main · 5'));

    // ---- UI-set-move-menu: the row menu ---------------------------------------------------------------------------------------------------
    const menuItems = () => texts('.menu .mi');
    check('UI-set-move-menu-open', await q<boolean>(`(() => { const r = document.querySelector(${J(rowSel(1))}); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 })); return true; })()`)
      && await until(5_000, () => exists('.menu .mi')), J(await menuItems()));
    check('UI-set-move-menu-items', J(await menuItems()) === J(['Move to Miners', 'Move to Haulers', 'Move to No group', 'Re-authorise', 'Remove']) && (await text1('.menu .mh')) === NAME(1), J(await menuItems()));
    check('UI-set-move-menu-move', await q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim() === 'Move to Miners'); if (!m) return false; m.click(); return true; })()`)
      && await settle(() => Promise.resolve(groupOf(1) === 'Miners')) && await settle(async () => J(await slabHeads()) === J(['Main · 4', 'Miners · 3', 'Haulers · 0', 'No group · 1'])) && !(await exists('.menu')), J(await slabHeads()));
    // the keyboard path: Enter on the focused row, arrow keys and Enter on the menu
    check('UI-set-move-menu-keyboard', await key(rowSel(1), 'Enter') && await until(5_000, () => exists('.menu .mi')) && J(await menuItems()) === J(['Move to Main', 'Move to Haulers', 'Move to No group', 'Re-authorise', 'Remove']), J(await menuItems()));
    check('UI-set-move-menu-keyboard-move', await q<boolean>(`(() => { const m = document.querySelector('.menu'); m.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`)
      && await settle(() => Promise.resolve(groupOf(1) === 'Main')), String(groupOf(1)));
    check('UI-set-move-menu-no-group', await q<boolean>(`(() => { document.querySelector(${J(rowSel(2))}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 })); return true; })()`)
      && await until(5_000, () => exists('.menu .mi')) && await q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim() === 'Move to No group'); if (!m) return false; m.click(); return true; })()`)
      && await settle(() => Promise.resolve(groupOf(2) === null)) && await settle(async () => (await slabHeads())[3] === 'No group · 2'), J(await slabHeads()));
    check('UI-set-move-menu-back', await q<boolean>(`(() => { document.querySelector(${J(rowSel(2))}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 })); return true; })()`)
      && await until(5_000, () => exists('.menu .mi')) && await q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim() === 'Move to Main'); if (!m) return false; m.click(); return true; })()`)
      && await settle(() => Promise.resolve(groupOf(2) === 'Main')));

    // ---- UI-set-move-drag: the grip of a row onto another slab ---------------------------------------------------------------------------
    {
      const grab = await rectOf(`${rowSel(3)} .grab`);
      const target = await rectOf('.spage .slab[data-group="' + miners.id + '"]');
      const ok0 = !!grab && !!target;
      const at = (r: { x: number; y: number; w: number; h: number }, dy = 0) => ({ x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2 + dy) });
      let ghostLabel = '', lifted = false, drop = false;
      if (ok0) {
        const a = at(grab!), b = at(target!, 20);
        wc().sendInputEvent({ type: 'mouseMove', x: a.x, y: a.y });
        wc().sendInputEvent({ type: 'mouseDown', x: a.x, y: a.y, button: 'left', clickCount: 1 });
        for (let i = 1; i <= 6; i++) { wc().sendInputEvent({ type: 'mouseMove', x: Math.round(a.x + (b.x - a.x) * i / 6), y: Math.round(a.y + (b.y - a.y) * i / 6) }); await sleep(30); }
        await until(2_000, () => exists('.ghost .lbl'));
        ghostLabel = await text1('.ghost .lbl');
        lifted = await exists(`${rowSel(3)}.lift`);
        drop = await exists('.spage .slab .drop');
        wc().sendInputEvent({ type: 'mouseUp', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      }
      check('UI-set-move-drag-ghost', ok0 && ghostLabel === 'Move to Miners' && lifted && drop, `${ghostLabel} ${lifted} ${drop}`);
      check('UI-set-move-drag', await settle(() => Promise.resolve(groupOf(3) === 'Miners')) && await settle(async () => !(await exists('.ghost')) && !(await exists('.drop')) && !(await exists('.hr.lift'))), String(groupOf(3)));
      // a drop on its own slab moves nothing, Escape cancels
      const g2 = await rectOf(`${rowSel(4)} .grab`), own = await rectOf('.spage .slab[data-group="' + main.id + '"]');
      if (g2 && own) {
        const a = at(g2), b = at(own, 30), other = await rectOf('.spage .slab[data-group="' + miners.id + '"]');
        wc().sendInputEvent({ type: 'mouseMove', x: a.x, y: a.y });
        wc().sendInputEvent({ type: 'mouseDown', x: a.x, y: a.y, button: 'left', clickCount: 1 });
        wc().sendInputEvent({ type: 'mouseMove', x: b.x, y: b.y }); await sleep(60);
        wc().sendInputEvent({ type: 'mouseUp', x: b.x, y: b.y, button: 'left', clickCount: 1 }); await sleep(200);
        check('UI-set-move-drag-own-slab', groupOf(4) === 'Main' && !(await exists('.ghost')));
        const c = at(other!);
        wc().sendInputEvent({ type: 'mouseMove', x: a.x, y: a.y });
        wc().sendInputEvent({ type: 'mouseDown', x: a.x, y: a.y, button: 'left', clickCount: 1 });
        wc().sendInputEvent({ type: 'mouseMove', x: c.x, y: c.y }); await sleep(60);
        wc().sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc().sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); await sleep(100);
        wc().sendInputEvent({ type: 'mouseUp', x: c.x, y: c.y, button: 'left', clickCount: 1 }); await sleep(200);
        check('UI-set-move-drag-escape', groupOf(4) === 'Main' && !(await exists('.ghost')) && !(await exists('.hr.lift')), String(groupOf(4)));
      } else check('UI-set-move-drag-own-slab', false, 'no rects');
    }

    // ---- UI-set-remove -------------------------------------------------------------------------------------------------------------------
    const removeCalls = (): number => fake.calls.filter(c => c.method === 'vault.remove').length;
    check('UI-set-remove-ask', await click(h, `${rowSel(8)} .ib[title="Remove"]`) && await until(5_000, dlgUp) && (await text1('.scrim .dlg h2')) === `Remove ${NAME(8)}?` && (await text1('.scrim .dlg-h')).startsWith('Remove character')
      && (await text1('.scrim .dlg .lead')) === 'Its sign-in is deleted from this computer; plugins lose access to it.' && J(await texts('.scrim .dlg-f .btn')) === J(['Cancel', 'Remove']) && h.layer.isRaised('main'));
    check('UI-set-remove-cancel', await dlgBtn('Cancel') && await dlgGone() && removeCalls() === 0 && h.charactersModel.view().characters.length === 8);
    check('UI-set-remove-escape', await click(h, `${rowSel(8)} .ib[title="Remove"]`) && await until(5_000, dlgUp) && await q<boolean>(`(() => { document.querySelector('.scrim .dlg').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`) && await dlgGone() && removeCalls() === 0);
    // Cancel works at once; Remove is armed 500 ms after the dialog shows (a click, Enter or Space before that does nothing), then it removes
    const openRm8 = `document.querySelector(${J(`${rowSel(8)} .ib[title="Remove"]`)}).click()`;
    const rmCancelAt = await pressEarly(h, openRm8, '.scrim .dlg-f .btn:not(.g)', 'b.click();');
    check('UI-set-remove-cancel-at-once', early(rmCancelAt) && await dlgGone() && removeCalls() === 0, String(rmCancelAt));
    const rmEscAt = await pressEarly(h, openRm8, '.scrim .dlg-f .btn:not(.g)', `b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`);
    check('UI-set-remove-escape-at-once', early(rmEscAt) && await dlgGone() && removeCalls() === 0, String(rmEscAt)); // Escape and focus, as on the other pages
    const rmEarly = await pressEarly(h, openRm8, '.scrim .dlg-f .btn.g');
    await sleep(150);
    check('UI-set-remove-armed-early', early(rmEarly) && (await dlgUp()) && (await text1('.scrim .dlg h2')) === `Remove ${NAME(8)}?` && removeCalls() === 0 && h.charactersModel.view().characters.length === 8, String(rmEarly));
    await sleep(CONFIRM_ARMED_MS);
    check('UI-set-remove-confirm', await dlgBtn('Remove') && await dlgGone()
      && await settle(() => Promise.resolve(removeCalls() === 1)) && await settle(() => Promise.resolve(h.charactersModel.view().characters.length === 7)) && await settle(async () => !(await exists(rowSel(8)))) , String(removeCalls()));
    check('UI-set-no-group-slab-empty', await settle(async () => (await slabHeads())[3] === 'No group · 0') && (await q<boolean>(`!!document.querySelector('.slab[data-group="ungrouped"] .note2[style*="dashed"]')`)), J(await slabHeads()));
    // a failed remove says so in the footer, and the next successful action clears the line
    {
      const okRemove = fake.handlers['vault.remove'];
      fake.handlers['vault.remove'] = () => { throw new Error('locked'); };
      const n0 = h.charactersModel.view().characters.length;
      const failed = await click(h, `${rowSel(1)} .ib[title="Remove"]`) && await until(5_000, dlgUp) && (await sleep(CONFIRM_ARMED_MS), await dlgBtn('Remove')) && await dlgGone();
      check('UI-set-remove-fails-says-so', failed && await settle(async () => (await text1('.spage [role="alert"]')) === 'The character could not be removed.') && h.charactersModel.view().characters.length === n0, await text1('.spage [role="alert"]'));
      fake.handlers['vault.remove'] = okRemove;
    }
    // Motion at Full: a confirm that is already answered fades for 120 ms, and a synthetic click on its fading Remove (which an inert node still gets from a
    // script) must not run confirm() a second time. The handler fails, so no row goes; the call count is the proof, the guard in common.ts pressArmed the thing under test.
    {
      const okRemove = fake.handlers['vault.remove'];
      fake.handlers['vault.remove'] = () => { throw new Error('locked'); };
      try {
        h.appearance.setTestDefault(null);
        await q(`window.evecyno.call('appearance.set', { motion: 'full' }).then(() => true, () => false)`);
        await until(2_000, () => q<boolean>(`document.documentElement.getAttribute('data-motion') === 'full'`));
        const n0 = removeCalls();
        const up = await click(h, `${rowSel(1)} .ib[title="Remove"]`) && await until(5_000, dlgUp);
        await sleep(CONFIRM_ARMED_MS);
        // Same task: the legitimate press (closeDialog starts the fade), then two presses on the fading dialog's Remove.
        const fading = await q<{ pressed: boolean; leaving: boolean; extra: number }>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === 'Remove'); b.click(); const leaving = !!document.querySelector('.scrim.mo-leave'); b.click(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return { pressed: true, leaving, extra: 2 }; })()`);
        await sleep(400);
        check('UI-mo-m5-settings-confirm-full', up && fading.leaving && removeCalls() - n0 === 1 && await dlgGone(), J([up, fading, removeCalls() - n0]));
      } finally {
        await q(`window.evecyno.call('appearance.set', { motion: null }).then(() => true, () => false)`);
        h.appearance.setTestDefault('off');
        fake.handlers['vault.remove'] = okRemove;
      }
    }

    // ---- UI-set-reauth-now: the dead sign-in's "Re-authorise now" opens the dialog for that character -----------------------------------------
    {
      const w0 = fake.waits().length;
      check('UI-set-reauth-now', await click(h, `${rowSel(7)} .btn`) && await until(8_000, () => Promise.resolve(fake.waits().length === w0 + 1 && h.rounds.currentView()?.kind === 'reauth' && h.rounds.currentView()?.expect === NAME(7)))
        && await until(5_000, () => exists('.scrim.below > .dlg')) && (await text1('.scrim .dlg h2')) === `Pick ${NAME(7)}` && (await text1('.scrim .dlg-h')).startsWith('Re-authorise characters'), await text1('.scrim .dlg h2'));
      await h.rounds.cancel();
      await until(8_000, () => Promise.resolve(h.rounds.currentView() === null));
      await q(`(() => { [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => ['Done', 'Cancel'].includes(x.textContent.trim()))?.click(); return true; })()`);
      check('UI-set-reauth-closed', await dlgGone());
      const w1 = fake.waits().length;
      check('UI-set-reauth-plain', await click(h, `${rowSel(5)} .btn`) && await until(8_000, () => Promise.resolve(fake.waits().length === w1 + 1 && h.rounds.currentView()?.expect === NAME(5))));
      await h.rounds.cancel();
      await until(8_000, () => Promise.resolve(h.rounds.currentView() === null));
      await q(`(() => { [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => ['Done', 'Cancel'].includes(x.textContent.trim()))?.click(); return true; })()`);
      await dlgGone();
    }

    // ---- UI-set-scope-detail: "N scopes" of a character that lacks some opens what is missing ---------------------------------------------------
    check('UI-set-scope-detail', await click(h, `${rowSel(5)} .sub[role="button"]`) && await until(5_000, () => exists('.menu.pop2')) && (await text1('.menu.pop2 .mh')) === `${NAME(5)} · ${std.length - 1} of ${std.length} permissions`
      && (await text1('.menu.pop2 .pr .lbl')) === 'Missing' && (await text1('.menu.pop2 .pr > span:not(.lbl)')).length > 0 && (await text1('.menu.pop2 .btn')) === 'Re-authorise to add it', await text1('.menu.pop2 .mh'));
    await q(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
    check('UI-set-scope-detail-closed', await until(3_000, async () => !(await exists('.menu.pop2'))));

    // ---- UI-set-bundle: ESI access (round 3 item 1) ------------------------------------------------------------------------------------------
    const fixAll = (): void => { fake.vaultFull = fake.vaultFull!.map(c => ({ ...c, scopes: std, needsReauth: false })); };
    fixAll();
    await h.vault.init();
    await h.vault.ensureScopes();
    const esiOn = (): Promise<boolean[]> => q<boolean[]>(`[...document.querySelectorAll('.spage > .slab:not([data-group]) .opt')].map(o => o.classList.contains('on'))`);
    // three options since since 2026-11-07: the third spans both columns
    check('UI-set-esi', await settle(async () => (await count('.spage > .slab:not([data-group]) .opt')) === 3) && J(await texts('.spage > .slab:not([data-group]) .opt b')) === J(['Only what EVE-Cyno and your plugins need', 'All read-only access now', 'Everything, including in-game actions']) && J(await texts('.spage > .slab:not([data-group]) h4')) === J(['ESI access'])
      && (await text1('.spage > .slab:not([data-group]) .note2')) === 'Changing this asks characters to sign in again.' && J(await esiOn()) === J([true, false, false]) && h.vault.bundle() === 'standard'
      && (await text1('.spage > .slab:not([data-group]) .opt:nth-child(1) .d')) === "Fewer permissions on each character's token. When a later plugin needs more, each character it uses signs in again: one browser round per character."
      && (await text1('.spage > .slab:not([data-group]) .opt:nth-child(2) .d')) === 'One sign-in per character, and later plugins that only read never ask again. The token can read more (wallet, assets, contacts, mail, ...); it stays in your keychain on this computer.'
      && (await text1('.spage > .slab:not([data-group]) .opt:nth-child(3) .d')) === 'All read-only access, and it also lets EVE-Cyno act in the game: set a waypoint, open a window, save a fit (the fit permission can also delete saved fits). The fewest sign-ins later. Every plugin still needs your permission for it, and each waypoint needs your click.'
      && (await q<string>(`document.querySelector('.spage > .slab:not([data-group]) .opt:nth-child(3)').style.gridColumn.replace(/\\s/g, '')`)) === '1/-1');
    const stdAfter = h.vault.queue().filter(i => i.state === 'pending').length;
    check('UI-set-bundle-all', await click(h, '.spage > .slab:not([data-group]) .opt:nth-child(2)') && await settle(() => Promise.resolve(h.vault.bundle() === 'allRead')) && await settle(() => Promise.resolve(h.vault.queue().filter(i => i.state === 'pending').length > stdAfter)));
    const pend = h.vault.queue().filter(i => i.state === 'pending').length;
    check('UI-set-bundle-note', await settle(async () => (await text1('.spage > .slab:not([data-group]) .note span')).startsWith('Changing this asks characters to sign in again.')) && (await text1('.spage > .slab:not([data-group]) .note b')) === `${pend} characters need re-authorisation`
      && (await text1('.spage > .slab:not([data-group]) .note .btn')) === `Re-authorise ${pend}` && pend >= 2 && (await q<boolean>(`document.querySelector('.spage > .slab:not([data-group]) h4 ~ .note2').hidden`)) && J(await esiOn()) === J([false, true, false]), String(pend));
    check('UI-set-bundle-rows', (await count('.spage .hr .tag.warn')) === h.charactersModel.view().characters.filter(c => c.needsReauth).length && (await count('.spage .hr .btn.g')) === 0, `${await count('.spage .hr .tag.warn')} ${pend}`);
    {
      const w0 = fake.waits().length;
      check('UI-set-bundle-queue-button', await click(h, '.spage > .slab:not([data-group]) .note .btn') && await sleepUntil(() => fake.waits().length === w0 + 1 && h.rounds.currentView()?.kind === 'reauth') && await until(5_000, () => exists('.scrim.below > .dlg')));
      await h.rounds.cancel();
      await until(8_000, () => Promise.resolve(h.rounds.currentView() === null));
      await q(`(() => { [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => ['Done', 'Cancel'].includes(x.textContent.trim()))?.click(); return true; })()`);
      await dlgGone();
    }
    const backNote = 'Back to the default. No character loses a permission: those that signed in with a wider set keep it, and nothing needs re-authorisation.';
    check('UI-set-bundle-back', await click(h, '.spage > .slab:not([data-group]) .opt:nth-child(1)') && await settle(() => Promise.resolve(h.vault.bundle() === 'standard')) && await settle(async () => (await text1('.spage > .slab:not([data-group]) .note span')) === backNote)
      && (await count('.spage > .slab:not([data-group]) .note .btn')) === 0, await text1('.spage > .slab:not([data-group]) .note span'));
    // Switching to the third option queues every character that misses one of its scopes (the write scopes), and the note counts exactly
    // those (switchQueueCount, the number the host predicts before the switch); every queued row shows the tag
    {
      const want = h.vault.switchQueueCount('everything');
      const pendingNow = (): number => h.vault.queue().filter(i => i.state === 'pending' || i.state === 'skipped').length;
      check('UI-set-bundle-everything', await click(h, '.spage > .slab:not([data-group]) .opt:nth-child(3)') && await settle(() => Promise.resolve(h.vault.bundle() === 'everything'))
        && await settle(() => Promise.resolve(pendingNow() === want)) && want >= 2 && want === h.vault.characters().length, `${want} ${pendingNow()}`);
      check('UI-set-bundle-everything-note', await settle(async () => (await text1('.spage > .slab:not([data-group]) .note b')) === `${want} characters need re-authorisation`)
        && (await text1('.spage > .slab:not([data-group]) .note .btn')) === `Re-authorise ${want}` && J(await esiOn()) === J([false, false, true])
        && (await count('.spage .hr .tag.warn')) === h.charactersModel.view().characters.filter(c => c.needsReauth).length && (await count('.spage .hr .tag.warn')) === want && (await count('.spage .hr .btn.g')) === 0,
        `${await text1('.spage > .slab:not([data-group]) .note b')} ${await count('.spage .hr .tag.warn')}`);
      check('UI-set-bundle-everything-back', await click(h, '.spage > .slab:not([data-group]) .opt:nth-child(1)') && await settle(() => Promise.resolve(h.vault.bundle() === 'standard'))
        && await settle(async () => (await text1('.spage > .slab:not([data-group]) .note span')) === backNote) && await settle(() => Promise.resolve(pendingNow() === 0)), String(pendingNow()));
    }

    // a failed bundle save (a directory sits at vault-settings.json) says so even while characters are queued; a later save clears it
    {
      const settingsFile = path.join(app.getPath('userData'), 'vault-settings.json');
      fs.rmSync(settingsFile, { force: true });
      fs.mkdirSync(settingsFile);
      const note = '.spage > .slab:not([data-group]) h4 ~ .note2';
      const shown = (): Promise<string> => q<string>(`(() => { const n = document.querySelector(${J(note)}); return n && !n.hidden ? n.textContent.trim() : ''; })()`);
      check('UI-set-bundle-save-fails-says-so', await click(h, '.spage > .slab:not([data-group]) .opt:nth-child(2)') && await settle(() => Promise.resolve(h.vault.bundle() === 'allRead' && h.vault.queue().some(i => i.state === 'pending')))
        && await settle(async () => (await shown()) === 'The setting could not be saved.') && (await sleep(800), (await shown()) === 'The setting could not be saved.'), await shown()); // still there after the queue's own repaint
      fs.rmSync(settingsFile, { recursive: true, force: true });
      check('UI-set-bundle-save-fails-cleared', await click(h, '.spage > .slab:not([data-group]) .opt:nth-child(1)') && await settle(() => Promise.resolve(h.vault.bundle() === 'standard'))
        && await settle(async () => (await shown()) !== 'The setting could not be saved.'), await shown());
    }

    // ---- UI-set-group-delete -------------------------------------------------------------------------------------------------------------
    {
      const idx = (name: string): Promise<number> => q<number>(`[...document.querySelectorAll('.spage .slab[data-group] > div:first-child h4')].findIndex(h => h.textContent.startsWith(${J(name)}))`);
      const miners3 = h.groups.list().find(g => g.name === 'Miners')!.characterIds.length;
      const mi = await idx('Miners');
      check('UI-set-group-delete-ask', await headBtn(mi, 'Delete') && await until(5_000, dlgUp) && (await text1('.scrim .dlg-h')).startsWith('Delete group') && (await text1('.scrim .dlg h2')) === 'Delete Miners?'
        && (await text1('.scrim .dlg .lead')) === `Its ${miners3} characters are not removed. They move to No group.` && (await count('.scrim .dlg .stack .av')) === miners3 && J(await texts('.scrim .dlg-f .btn')) === J(['Cancel', 'Delete group']), await text1('.scrim .dlg .lead'));
      check('UI-set-group-delete-cancel', await dlgBtn('Cancel') && await dlgGone() && h.groups.list().some(g => g.name === 'Miners'));
      const before = h.groups.list().find(g => g.name === 'Miners')!.characterIds.slice();
      // Delete group is armed 500 ms after the dialog shows: a click, Enter or Space before that does nothing; after it the group goes
      const openDel = `[...document.querySelectorAll('.spage .slab[data-group]')[${await idx('Miners')}].querySelectorAll(':scope > div:first-child .btn')].find(x => x.textContent.trim() === 'Delete').click()`;
      const delEarly = await pressEarly(h, openDel, '.scrim .dlg-f .btn.g');
      await sleep(150);
      check('UI-set-group-delete-armed-early', early(delEarly) && (await dlgUp()) && (await text1('.scrim .dlg h2')) === 'Delete Miners?' && h.groups.list().some(g => g.name === 'Miners'), String(delEarly));
      await sleep(CONFIRM_ARMED_MS);
      check('UI-set-group-delete', await dlgBtn('Delete group') && await dlgGone() && await settle(() => Promise.resolve(!h.groups.list().some(g => g.name === 'Miners')))
        && await settle(async () => (await slabHeads()).includes(`No group · ${1 + before.length}`) || (await slabHeads()).some(s => s.startsWith('No group'))) && before.every(id => groupOf(id - 90_000_000) === null)
        && h.charactersModel.view().characters.length === 7, J(await slabHeads()));
      const ni = await idx('Haulers');
      check('UI-set-group-delete-empty-at-once', ni >= 0 && await headBtn(ni, 'Delete') && await settle(() => Promise.resolve(!h.groups.list().some(g => g.name === 'Haulers'))) && !(await exists('.scrim')));
    }

    // ---- UI-set-vault-panel: as UI-ov-vault-unavailable ------------------------------------------------------------------------------------------
    h.vault.setState({ available: false, reason: 'keychain_unavailable' });
    check('UI-set-vault-locked', await settle(async () => (await exists('.spage .hp')) && !(await exists('.spage .opt'))) && (await text1('.spage .hp .hp-t')) === 'Your keychain is locked' && J(await texts('.spage .hp .btn')) === J(['Retry'])
      && (await text1('.spage > p')) === 'Groups, re-authorise, remove.');
    h.vault.setState({ available: false, reason: 'vault_corrupt' });
    check('UI-set-vault-corrupt', await settle(async () => (await exists('.spage .hp.bad'))) && (await text1('.spage .hp .hp-t')) === 'Your character list could not be read' && J(await texts('.spage .hp .btn')) === J(['Retry', 'Set it aside and start empty']));
    h.vault.setState({ available: true });
    check('UI-set-vault-back', await settle(async () => !(await exists('.spage .hp')) && (await exists('.spage .opt'))) && (await text1('.spage > p')) === 'ESI access, groups, re-authorise, remove.');
    check('UI-set-vault-retry-button', await (async () => {
      h.vault.setState({ available: false, reason: 'keychain_unavailable' });
      if (!(await settle(() => exists('.spage .hp .btn')))) return false;
      fake.vaultStatus = { available: true };
      const r0 = fake.calls.filter(c => c.method === 'vault.retry').length;
      await click(h, '.spage .hp .btn');
      return settle(() => Promise.resolve(fake.calls.filter(c => c.method === 'vault.retry').length === r0 + 1));
    })());
    h.vault.setState({ available: true });
    await settle(async () => !(await exists('.spage .hp')));

    // ---- UI-about ---------------------------------------------------------------------------------------------------------------------------
    check('UI-about-open', await click(h, '.snav .si[data-page="about"]') && await settle(async () => (await route()) === 'settings:about') && J(await texts('.snav .si.on')) === J(['About']) && (await text1('.spage h1')) === 'About' && (await text1('.spage > p')) === 'Version, legal and community.');
    check('UI-about-version', await settle(async () => (await text1('.spage .lbl')) === `Desktop · version ${app.getVersion()}`), await text1('.spage .lbl'));
    check('UI-about-discord', (await text1('.spage .num')) === 'https://discord.gg/XZzkH38dt9' && await btnIn('.spage', 'Join the Discord') && await settle(() => Promise.resolve(opened.filter(u => u.startsWith('https://discord.gg')).join() === 'https://discord.gg/XZzkH38dt9')));
    check('UI-about-24', (await texts('.spage .g2c > .slab:first-child .hr .gr')).includes('Sign-in always happens in your browser, on the EVE login page. EVE-Cyno never asks for your password.'));
    check('UI-about-legal-hidden', J(await q<boolean[]>(`[...document.querySelectorAll('.spage .slab:nth-child(2) .hr .btn')].map(b => b.hidden)`)) === J([true, true, true]) && (await text1('.spage .legal')).includes('Fenris Creations'));
    { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .btn.g'])); check('UI-cursor-about', cursorOk(r), J(r)); }
    check('UI-about-narrow', await sizeTo(960, 'narrow') && await settle(async () => J(await texts('.stabs span.on')) === J(['About'])) && (await text1('.spage h1')) === 'About' && (await exists('.spage.n1')));
    check('UI-about-narrow-tab', await click(h, '.stabs span[data-page="characters"]') && await settle(async () => (await route()) === 'settings:characters') && J(await texts('.stabs span.on')) === J(['Characters']));
    await sizeTo(1280, 'g3');
    await settle(async () => await exists('.snav'));
    check('UI-set-back-to-characters', J(await texts('.snav .si.on')) === J(['Characters']) && (await text1('.spage h1')) === 'Characters');
    { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .opt', '.spage .btn'])); check('UI-cursor-characters', cursorOk(r), J(r)); }

    // ---- SET-ai: Settings > AI ---------------------------------------------------------------------
    // A fake provider on 127.0.0.1 (fakeai.ts), the scripted keychain above and two fixture plugins that declare AI. Both keys are sentinels: the page must
    // never hold one. Nothing here prints a key, an address or a provider name.
    {
      // A `<template data-t="ai-…">` of the page matches a hook selector too (its content does not): these four skip the template elements themselves.
      const live = (sel: string) => `[...document.querySelectorAll(${J(sel)})].filter(e => e.localName !== 'template')`;
      const exists = (sel: string) => q<boolean>(`${live(sel)}.length > 0`);
      const count = (sel: string) => q<number>(`${live(sel)}.length`);
      const texts = (sel: string) => q<string[]>(`${live(sel)}.map(e => e.textContent.trim())`);
      const text1 = (sel: string) => q<string>(`${live(sel)}[0]?.textContent.trim() ?? ''`);
      const SENT = 'sk-test-SENTINEL-ui-settings-0123456789', SENT2 = 'sk-test-SENTINEL-second-9876543210', DKEY = 'pa-SENTINEL-datakey-0123456789';
      const BLURB = 'Plugins can use AI only through a provider you add here, and only when you allow it. Keys stay in your system keychain.';
      const KEY_ERR = 'The key could not be saved. The OS keychain is locked or not available. Unlock it and try again.';
      const AIX = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ai');
      const run = Date.now().toString(36);
      const A = `dev.evecyno.test.seta${run}`, B = `dev.evecyno.test.setb${run}`;
      const aiPlugin = (id: string, name: string, change: Record<string, unknown> = {}): boolean => {
        const dir = copyPlugin(AIX, id);
        const f = path.join(dir, 'plugin.json');
        const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
        fs.writeFileSync(f, JSON.stringify({ ...m, name, ...change }, null, 2));
        return h.host.registry.addPluginDir(dir).ok === true;
      };
      const fakeAi = await startFakeAi();
      const ollamaScript = (gapMs = 0): void => { // one model list: two models, each described (`gapMs`: the list waits that long)
        fakeAi.script('GET', '/api/tags', { ...jsonReply({ models: [{ name: 'llama3' }, { name: 'qwen3' }] }), gapMs });
        for (let i = 0; i < 2; i++) fakeAi.script('POST', '/api/show', jsonReply({ model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192 }, capabilities: ['tools'] }));
      };
      const fill = (sel: string, v: string) => q<boolean>(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      const enter = (sel: string) => q<boolean>(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      const pick = (menuHook: string, label: string) => q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu[data-t="${menuHook}"] .mi')].find(x => x.textContent.trim() === ${J(label)}); if (!m) return false; m.click(); return true; })()`);
      const aiGet = () => q<AiSettingsView>(`window.evecyno.call('ai.get', {})`);
      const rows = () => count('[data-t="ai-provider-row"]');
      const ROW = '[data-t="ai-provider-row"], [data-t="ai-provider-row-narrow"]';
      const rowBtn = (name: string, hook: string) => q<boolean>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === ${J(name)}); const b = r?.querySelector('[data-t="${hook}"]'); if (!b) return false; b.click(); return true; })()`);
      const rowText = (name: string, hook: string) => q<string>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === ${J(name)}); return r?.querySelector('[data-t="${hook}"]')?.textContent.trim() ?? ''; })()`);
      const rowSub = (name: string) => q<string>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === ${J(name)}); return r?.querySelector('.gr > .sub')?.textContent.trim() ?? ''; })()`);
      const rowHas = (name: string, sel: string) => q<boolean>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === ${J(name)}); return !!r?.querySelector(${J(sel)}); })()`);
      const pc = (id: string, hook: string) => `[data-plugin="${id}"][data-t="${hook}"], [data-plugin="${id}"] [data-t="${hook}"]`; // a plugin's cell, or a control in it
      const inner = (sel: string) => q<string>(`(document.querySelector(${J(sel)})?.innerText ?? '').replace(/\\n/g, ' | ').trim()`);
      const noKeyInPage = () => q<boolean>(`!document.documentElement.outerHTML.includes('SENTINEL') && [...document.querySelectorAll('input')].every(i => !i.value.includes('SENTINEL'))`);
      const openForm = async (name: string): Promise<boolean> => (await rowBtn(name, 'ai-edit')) && await settle(() => exists('.spage[data-t="ai-form"]')) && (await text1('.spage .pname')) === name;
      const toList = (): Promise<boolean> => settle(() => exists('.spage[data-t="ai-page"]'));
      const providerNames = async (): Promise<string[]> => (await aiGet()).providers.map(p => p.name);

      check('SET-ai-plugins-added', aiPlugin(A, 'Set Alpha') && aiPlugin(B, 'Set Beta', { contributes: { services: [{ id: 'evecyno.aichat', version: '1.0.0', methods: { ask: { params: { type: 'object' }, result: { type: 'object' } } } }] } })); // B provides AI Chat's interface: its row has the Turns field
      // Every `data-t` the page ever carries from here on (templates are inert, their content is not in the document): SET-ai-hooks-drawn compares it with the design's.
      await q(`(() => { const seen = (window.__aiHooks = new Set()); const add = n => { if (n.nodeType !== 1 || n.localName === 'template') return; const t = n.getAttribute('data-t'); if (t) seen.add(t); for (const c of n.querySelectorAll('[data-t]')) if (!c.closest('template')) seen.add(c.getAttribute('data-t')); };
        add(document.documentElement);
        new MutationObserver(ms => { for (const m of ms) { if (m.type === 'attributes') add(m.target); for (const n of m.addedNodes) add(n); } }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-t'] }); return true; })()`);
      for (const id of [A, B]) await ensureGrant(h.host.grants, new ScriptedPrompter([{ decision: 'allow' }]), h.host.registry.manifestOf(id)!, {});

      // ---- SET-ai-visible: the tab is listed, the page opens with no provider (design "no provider") ----
      check('SET-ai-visible', (await texts('.snav .si'))[1] === 'AI' && !(await q<boolean>(`document.querySelector('.snav .si[data-page="ai"]').hidden`))
        && await click(h, '.snav .si[data-page="ai"]') && await settle(async () => (await route()) === 'settings:ai' && (await exists('[data-t="ai-empty"]')))
        && (await text1('.spage h1')) === 'AI' && (await text1('.spage > p')) === BLURB && (await text1('.snav .si.on')) === 'AI' && (await exists('.spage[data-t="ai-page"]'))
        && (await text1('[data-t="ai-empty"] h4')) === 'Providers · none yet' && (await count('[data-t="ai-empty"] .opt')) === 3
        && J(await texts('[data-t="ai-empty"] .opt b')) === J(['Anthropic', 'OpenAI-compatible', 'Ollama'])
        && J(await texts('[data-t="ai-empty"] .opt .btn')) === J(['Add Anthropic', 'Add OpenAI-compatible', 'Add Ollama'])
        && (await text1('[data-t="ai-empty"] > .note')) === 'A key is saved in your system keychain. It is never shown again, and plugins never see it.'
        && (await count('[data-t="ai-plugin-waiting"]')) === 2 && J(await texts('[data-t="ai-plugin-waiting"] .tag')) === J(['Waiting for a provider', 'Waiting for a provider'])
        && J((await texts('[data-t="ai-plugins"] .pn2')).sort()) === J(['Set Alpha', 'Set Beta']) && (await text1('[data-t="ai-datakey"] h4')) === 'EVE data key · no key'
        && (await exists('[data-t="ai-datakey-none"] input')) && !(await exists('[data-t="ai-prices"]')),
        J(await texts('.spage h4')));

      // ---- SET-ai-add-ollama: a provider at the fake server; Test connection says the design's words ----
      check('SET-ai-add-ollama-form', await click(h, '[data-t="ai-add-ollama"] .btn') && await settle(() => exists('.spage[data-t="ai-form"]'))
        && (await text1('.spage .pname')) === 'New Ollama provider' && (await text1('.spage .psub')) === 'not saved yet'
        && (await exists('[data-t="ai-name"] input')) && (await exists('[data-t="ai-url"] input')) && (await exists('[data-t="ai-key"] input[type="password"]'))
        && (await q<boolean>(`document.querySelector('[data-t="ai-models-fetch"]').classList.contains('off')`)) && !(await exists('[data-t="ai-trust"]')) && !(await exists('[data-t="ai-remove"]'))
        && J(await texts('.spage .ffoot .btn')) === J(['Save', 'Cancel']));
      check('SET-ai-add-ollama-save', await fill('[data-t="ai-name"] input', 'Local box') && await fill('[data-t="ai-url"] input', fakeAi.base) && await click(h, '[data-t="ai-save"]')
        && await toList() && await settle(async () => (await rows()) === 1), `${await rows()} ${await text1('.spage h4')}`);
      const added = (await aiGet()).providers[0];
      check('SET-ai-add-ollama-row', !!added && added.kind === 'ollama' && added.name === 'Local box' && !added.hasKey && (await aiGet()).defaultProvider === added.id
        && (await text1('[data-t="ai-providers"] h4')) === 'Providers · 1 of 16 · the dot marks the default'
        && (await rowSub('Local box')) === `Ollama · ${fakeAi.base.replace('http://', '')}`
        && (await rowText('Local box', 'ai-key-state')) === 'No key' && (await rowHas('Local box', '.rad.on[title="Default provider"]')) && (await rowText('Local box', 'ai-test')) === 'Test connection'
        && !(await exists('[data-t="ai-empty"]')) && (await exists('[data-t="ai-prices"]')) && (await exists('[data-t="ai-plugin-toggle"]')), J(added));
      ollamaScript();
      check('SET-ai-add-ollama-test', await rowBtn('Local box', 'ai-test') && await settle(async () => (await rowText('Local box', 'ai-test-ok')) === 'Connected. 2 models found.')
        && (await rowHas('Local box', '.stl.ok')) && fakeAi.requests.some(r => r.method === 'GET' && r.path === '/api/tags'), await rowText('Local box', 'ai-test-ok'));

      // ---- SET-ai-fetch: Edit, Fetch list fills the model table; Cancel saves nothing ----
      ollamaScript();
      check('SET-ai-fetch', await openForm('Local box') && (await text1('.spage .psub')) === 'Ollama · saved'
        && await click(h, '[data-t="ai-models-fetch"]') && await settle(async () => (await count('[data-t="ai-model-row"]')) === 2)
        && J(await texts('[data-t="ai-model-id"]')) === J(['llama3', 'qwen3']) && (await q<string>(`document.querySelector('[data-t="ai-model-tools"]').getAttribute('aria-label')`)) === 'Tools for llama3'
        && (await q<string>(`document.querySelector('[data-t="ai-model-tools"]').getAttribute('role')`)) === 'switch' && (await q<string>(`document.querySelector('[data-t="ai-model-ctx"] input').getAttribute('aria-label')`)) === 'Max context in tokens for llama3'
        && (await q<string>(`document.querySelector('[data-t="ai-model-ctx"] input').value`)) === '8,192', J(await texts('.spage .fld .dflt')));
      check('SET-ai-form-cancel', await click(h, '[data-t="ai-cancel"]') && await toList() && (await rows()) === 1 && (await aiGet()).providers[0].models.length === 0);

      // ---- SET-ai-row-a11y: the default dot is a radio named "Use {name} as default"; Edit is named "Edit {name}" ----
      check('SET-ai-row-a11y', await q<boolean>(`(() => { const r = [...document.querySelectorAll('[data-t="ai-provider-row"]')].find(x => x.querySelector('.gr b')?.textContent === 'Local box'); const d = r.querySelector('[data-t="ai-default"]'); const e = r.querySelector('[data-t="ai-edit"]');
        return d.getAttribute('role') === 'radio' && d.getAttribute('aria-checked') === 'true' && d.getAttribute('aria-label') === 'Use Local box as default' && e.getAttribute('aria-label') === 'Edit Local box'; })()`));

      // ---- SET-ai-model-hand: a model added by hand keeps its line and its remove button after Save and when the form opens again (the host stores the flag); a fetch keeps it ----
      check('SET-ai-model-hand', await openForm('Local box') && await click(h, '[data-t="ai-model-add"]') && await settle(() => exists('[data-t="ai-model-new"]'))
        && await fill('[data-t="ai-model-new-id"] input', 'my-finetune-v2') && await click(h, '[data-t="ai-model-new"] .btn.p')
        && await settle(() => exists('[data-t="ai-model-hand"]')) && (await text1('[data-t="ai-model-hand"]')) === 'Added by hand'
        && (await q<string>(`document.querySelector('[data-t="ai-model-remove"]').getAttribute('aria-label')`)) === 'Remove my-finetune-v2'
        && await click(h, '[data-t="ai-save"]') && await toList()
        && (await aiGet()).providers[0].models.some(m => m.id === 'my-finetune-v2' && m.hand === true)
        && await openForm('Local box') && (await text1('[data-t="ai-model-hand"]')) === 'Added by hand' && (await exists('[data-t="ai-model-remove"]')), J((await aiGet()).providers[0].models));
      ollamaScript();
      check('SET-ai-model-hand-fetch', await click(h, '[data-t="ai-models-fetch"]') && await settle(async () => (await count('[data-t="ai-model-row"]')) === 3)
        && J(await texts('[data-t="ai-model-id"]')) === J(['llama3', 'qwen3', 'my-finetune-v2']) && (await count('[data-t="ai-model-hand"]')) === 1 && (await count('[data-t="ai-model-remove"]')) === 1);
      check('SET-ai-model-hand-remove', await click(h, '[data-t="ai-model-remove"]') && await settle(async () => (await count('[data-t="ai-model-row"]')) === 2)
        && await click(h, '[data-t="ai-cancel"]') && await toList() && (await aiGet()).providers[0].models.some(m => m.id === 'my-finetune-v2'));

      // ---- SET-ai-model-filter / -cut / -menu: a provider with more than 30 models gets the filter box; a cut list says so; the Default model menu scrolls ----
      const many = [...Array.from({ length: 38 }, (_, i) => ({ id: `model-${i}`, tools: true, maxContext: 8192, hand: false })), { id: 'Qwen/Qwen3-32B', tools: true, maxContext: 40960, hand: false }, { id: 'Qwen/Qwen3-235B-A22B', tools: true, maxContext: 262144, hand: false }, { id: 'qwen-my-finetune', tools: true, maxContext: null, hand: true }];
      await q(`window.evecyno.call('ai.provider.save', { entry: { kind: 'openai-compatible', name: 'Many', baseUrl: ${J(fakeAi.base + '/v1')}, models: ${J(many)}, defaultModel: 'model-0', trusted: false } })`);
      check('SET-ai-model-filter', await settle(async () => (await providerNames()).includes('Many')) && await openForm('Many') && (await text1('.spage .fld:has([data-t="ai-models-fetch"]) .dflt')) === '41 found · showing 5'
        && (await q<string>(`document.querySelector('[data-t="ai-model-filter"] input').getAttribute('aria-label')`)) === 'Filter models' && !(await exists('[data-t="ai-model-filter-count"]'))
        && (await count('[data-t="ai-model-row"]')) === 5
        && await fill('[data-t="ai-model-filter"] input', 'QWEN') && await settle(async () => (await text1('[data-t="ai-model-filter-count"]')) === 'Showing 3 of 41 models')
        && J(await texts('[data-t="ai-model-id"]')) === J(['Qwen/Qwen3-32B', 'Qwen/Qwen3-235B-A22B', 'qwen-my-finetune']) && (await text1('.spage .fld:has([data-t="ai-models-fetch"]) .dflt')) === '41 found · filter typed'
        && (await text1('[data-t="ai-model-hand"]')) === 'Added by hand'
        && await fill('[data-t="ai-model-filter"] input', '') && await settle(async () => !(await exists('[data-t="ai-model-filter-count"]'))) && (await count('[data-t="ai-model-row"]')) === 5, J(await texts('[data-t="ai-model-id"]')));
      { // the filter box under a list fetch: the list is asked again while a filter is typed
        const FILTER = '[data-t="ai-model-filter"] input';
        fakeAi.script('GET', '/v1/models', { ...jsonReply({ data: many.map(m => ({ id: m.id })) }), gapMs: 700 });
        const ran = await q<boolean>(`(() => { document.querySelector('[data-t="ai-models-fetch"]').click(); const i = document.querySelector(${J(FILTER)}); i.focus(); return document.activeElement === i; })()`) && await fill(FILTER, 'QWEN')
          && await q<boolean>(`(document.querySelector(${J(FILTER)}).setSelectionRange(1, 1), true)`) && await settle(async () => !(await exists('[data-t="ai-models-fetch"].off'))) && (await sleep(200), true);
        const now = await q<string>(`(() => { const i = document.querySelector(${J(FILTER)}); return i.value + '|' + (document.activeElement === i ? i.selectionStart : 'no focus'); })()`);
        check('SET-ai-form-typed-filter', ran && now === 'QWEN|1' && (await count('[data-t="ai-model-row"]')) === 3, now);
        await fill(FILTER, '');
      }
      check('SET-ai-model-menu', await click(h, '[data-t="ai-default-model"]') && await settle(() => exists('.menu[data-t="ai-model-menu"]')) && (await text1('.menu[data-t="ai-model-menu"] .mh')) === 'Default model'
        && (await count('.menu[data-t="ai-model-menu"] .mi')) === 41 && (await text1('.menu[data-t="ai-model-menu"] .mi:has(svg)')) === 'model-0' && (await count('.menu[data-t="ai-model-menu"] .mi svg')) === 1
        && await q<boolean>(`(() => { const l = document.querySelector('.menu[data-t="ai-model-menu"] > div:not(.mh)'); return l.classList.contains('scroll') && getComputedStyle(l).maxHeight === '208px' && l.scrollHeight > l.clientHeight && !document.querySelector('.menu[data-t="ai-model-menu"] .sbar'); })()`)
        && await pick('ai-model-menu', 'Qwen/Qwen3-32B') && await settle(async () => (await text1('[data-t="ai-default-model"]')) === 'Qwen/Qwen3-32B') && !(await exists('.menu[data-t="ai-model-menu"]')));
      fakeAi.script('GET', '/v1/models', jsonReply({ data: Array.from({ length: 600 }, (_, i) => ({ id: `big-${i}` })) }));
      check('SET-ai-models-cut', await click(h, '[data-t="ai-models-fetch"]') && await settle(() => exists('[data-t="ai-models-cut"]'))
        && (await text1('[data-t="ai-models-cut"]')) === 'The provider listed more than 512 models, so the list is cut. Add the one you need by hand.' && (await text1('.spage .fld:has([data-t="ai-models-fetch"]) .dflt')).startsWith('513 found')
        && await click(h, '[data-t="ai-cancel"]') && await toList());
      for (const p of (await aiGet()).providers) if (p.name === 'Many') await q(`window.evecyno.call('ai.provider.remove', { id: ${J(p.id)} })`);
      await settle(async () => !(await providerNames()).includes('Many'));

      // ---- SET-ai-key-field-empty: a key goes to the keychain; the page and its inputs never hold it ----
      check('SET-ai-add-menu', await click(h, '[data-t="ai-add"]') && await settle(() => exists('.menu[data-t="ai-add-menu"]')) && J(await texts('.menu[data-t="ai-add-menu"] .mi')) === J(['Anthropic', 'OpenAI-compatible', 'Ollama'])
        && (await text1('.menu[data-t="ai-add-menu"] .mh')) === 'Add provider' && await pick('ai-add-menu', 'OpenAI-compatible') && await settle(() => exists('.spage[data-t="ai-form"]'))
        && (await text1('.spage .pname')) === 'New OpenAI-compatible provider' && !(await exists('.menu[data-t="ai-add-menu"]')));
      check('SET-ai-add-keyed', await fill('[data-t="ai-name"] input', 'Keyed box') && await fill('[data-t="ai-url"] input', `${fakeAi.base}/v1`) && await fill('[data-t="ai-key"] input', SENT)
        && await click(h, '[data-t="ai-save"]') && await toList() && await settle(async () => (await rowText('Keyed box', 'ai-key-state')) === 'Key saved'), J(await providerNames()));
      check('SET-ai-key-field-empty', [...secrets.values()].includes(SENT) && await noKeyInPage()
        && await openForm('Keyed box') && await settle(() => exists('[data-t="ai-key-saved"]')) && (await text1('[data-t="ai-key-saved"]')) === 'Key saved' && await noKeyInPage()
        && !(await exists('[data-t="ai-key"] input'))
        && await click(h, '[data-t="ai-key-replace"]') && await settle(() => exists('[data-t="ai-key"] input')) && (await q<string>(`document.querySelector('[data-t="ai-key"] input').value`)) === '' && await noKeyInPage()
        && (await q<string>(`document.querySelector('[data-t="ai-key"] input').getAttribute('aria-label')`)) === 'Key for Keyed box'
        && (await q<string>(`document.querySelector('[data-t="ai-key"] input').type`)) === 'password');

      // ---- SET-ai-key-pending: a replacement key is being written (the row says No key meanwhile, Test connection is off) ----
      let release: () => void = () => {};
      kc.hold = new Promise<void>(r => { release = r; });
      check('SET-ai-key-pending', await fill('[data-t="ai-key"] input', SENT2) && await click(h, '[data-t="ai-key-save"]') && await settle(() => exists('[data-t="ai-key-pending"]'))
        && (await text1('[data-t="ai-key-pending"]')) === 'Saving key…' && await noKeyInPage()
        && await click(h, '[data-t="ai-form-back"]') && await toList() && await settle(() => q<boolean>(`!!document.querySelector('[data-t="ai-provider-row"] [data-t="ai-key-pending"]')`))
        && (await rowText('Keyed box', 'ai-key-state')) === 'No key' && (await rowHas('Keyed box', '[data-t="ai-test"].off')) && (await rowText('Keyed box', 'ai-key-pending')) === 'Saving key…');
      kc.hold = null;
      release();
      check('SET-ai-key-pending-done', await settle(async () => !(await exists('[data-t="ai-key-pending"]')) && (await rowText('Keyed box', 'ai-key-state')) === 'Key saved')
        && [...secrets.values()].includes(SENT2) && ![...secrets.values()].includes(SENT) && await noKeyInPage());

      // ---- SET-ai-key-required: a keyed provider's address origin changed and no key typed: the key field is drawn needed, nothing is saved; a change of path only saves ----
      const keyedUrl = (): Promise<string | undefined> => aiGet().then(v => v.providers.find(p => p.name === 'Keyed box')?.baseUrl);
      const oldUrl = await keyedUrl();
      check('SET-ai-key-required', await openForm('Keyed box') && await fill('[data-t="ai-url"] input', 'http://127.0.0.1:1/v1') && await click(h, '[data-t="ai-save"]')
        && await settle(() => exists('[data-t="ai-err-key-required"]'))
        && (await text1('[data-t="ai-err-key-required"]')) === 'You changed the address, so enter the key again. The saved key is only sent to the address it was saved for.'
        && (await text1('.fld.bad .fl b')) === 'Key' && (await text1('.fld.bad .fl .dflt')) === 'needed: the address changed'
        && (await exists('.fld.bad [data-t="ai-key"] input')) && !(await exists('[data-t="ai-key-saved"]')) && (await q<string>(`document.querySelector('[data-t="ai-key"] input').value`)) === ''
        && (await text1('.fld.bad .hlp')) === 'Save stays enabled. Until the key is typed, the saved provider keeps its old address and its key.'
        && (await keyedUrl()) === oldUrl && [...secrets.values()].includes(SENT2) && await noKeyInPage(), `${oldUrl} ${await keyedUrl()}`);
      check('SET-ai-key-required-path', await fill('[data-t="ai-url"] input', `${fakeAi.base}/v2`) && await click(h, '[data-t="ai-save"]') && await toList()
        && (await keyedUrl()) === `${fakeAi.base}/v2` && (await rowText('Keyed box', 'ai-key-state')) === 'Key saved' && [...secrets.values()].includes(SENT2), await keyedUrl());

      // ---- SET-ai-key-bad: the host refuses the key itself (spaces, over 1024 characters): the key field is drawn not valid with the reason, for Replace key alone and for a new provider; nothing is written ----
      const KEY_BAD = 'The key must be 1 to 1024 visible characters without spaces.';
      const namesBefore = J(await providerNames());
      check('SET-ai-key-bad-replace', await openForm('Keyed box') && await click(h, '[data-t="ai-key-replace"]') && await fill('[data-t="ai-key"] input', 'a key with spaces') && await click(h, '[data-t="ai-key-save"]')
        && await settle(() => exists('[data-t="ai-err-key-bad"]')) && (await text1('[data-t="ai-err-key-bad"]')) === KEY_BAD
        && (await text1('.fld.bad .fl b')) === 'Replace key, not valid' && (await text1('.fld.bad .fl .dflt')) === 'the host refused it; the old key stays'
        && (await exists('.fld.bad [data-t="ai-key-save"]')) && (await exists('.fld.bad [data-t="ai-key-cancel"]')) && !(await exists('[data-t="ai-key-error"]')) && !(await exists('[data-t="ai-err-params"]'))
        && (await q<string>(`document.querySelector('[data-t="ai-key"] input').value`)) === '' && [...secrets.values()].includes(SENT2) && await noKeyInPage()
        && (await aiGet()).providers.find(p => p.name === 'Keyed box')?.hasKey === true);
      check('SET-ai-key-bad-replace-long', await fill('[data-t="ai-key"] input', 'k'.repeat(1025)) && await click(h, '[data-t="ai-key-save"]') && await settle(() => exists('[data-t="ai-err-key-bad"]'))
        && (await text1('[data-t="ai-err-key-bad"]')) === KEY_BAD && !(await exists('[data-t="ai-key-error"]')) && [...secrets.values()].includes(SENT2));
      check('SET-ai-key-bad-cancel', await click(h, '[data-t="ai-key-cancel"]') && await settle(() => exists('[data-t="ai-key-saved"]')) && !(await exists('[data-t="ai-err-key-bad"]')) && !(await exists('.fld.bad')));
      check('SET-ai-key-bad-new', await click(h, '[data-t="ai-form-back"]') && await toList() && await click(h, '[data-t="ai-add"]') && await settle(() => exists('.menu[data-t="ai-add-menu"]')) && await pick('ai-add-menu', 'OpenAI-compatible')
        && await settle(() => exists('.spage[data-t="ai-form"]')) && await fill('[data-t="ai-name"] input', 'Bad key box') && await fill('[data-t="ai-url"] input', `${fakeAi.base}/v1`)
        && await fill('[data-t="ai-key"] input', 'two words') && await click(h, '[data-t="ai-save"]') && await settle(() => exists('[data-t="ai-err-key-bad"]'))
        && (await text1('[data-t="ai-err-key-bad"]')) === KEY_BAD && (await text1('.fld.bad .fl b')) === 'Key, not valid' && (await text1('.fld.bad .fl .dflt')) === 'the host refused it'
        && (await exists('.fld.bad [data-t="ai-key"] input')) && !(await exists('[data-t="ai-key-error"]')) && !(await exists('[data-t="ai-err-params"]')) && J(await providerNames()) === namesBefore && await noKeyInPage(), J(await providerNames()));
      check('SET-ai-key-bad-new-fixed', await fill('[data-t="ai-key"] input', 'sk-test-good-key-1234567890') && await click(h, '[data-t="ai-save"]') && await toList()
        && await settle(async () => (await rowText('Bad key box', 'ai-key-state')) === 'Key saved') && [...secrets.values()].includes('sk-test-good-key-1234567890'));
      check('SET-ai-key-bad-cleanup', await openForm('Bad key box') && await click(h, '[data-t="ai-remove"]') && await settle(() => exists('[data-t="ai-remove-confirm"]')) && await clickArmed(h, '[data-t="ai-remove-confirm"] .btn.bad')
        && await toList() && J(await providerNames()) === namesBefore);

      // ---- SET-ai-key-error / SET-ai-remove-keychain-error: a locked keychain ----
      kc.locked = true;
      check('SET-ai-key-error', await openForm('Keyed box') && await click(h, '[data-t="ai-key-replace"]') && await fill('[data-t="ai-key"] input', 'sk-test-SENTINEL-third-1111111111') && await click(h, '[data-t="ai-key-save"]')
        && await settle(() => exists('[data-t="ai-key-error"]')) && (await text1('[data-t="ai-key-error"]')) === KEY_ERR && [...secrets.values()].includes(SENT2) && await noKeyInPage()
        && (await aiGet()).providers.find(p => p.name === 'Keyed box')?.hasKey === true);
      check('SET-ai-remove-keychain-error', await click(h, '[data-t="ai-remove"]') && await settle(() => exists('[data-t="ai-remove-confirm"]'))
        && (await text1('[data-t="ai-remove-confirm"] .gr')) === 'Remove Keyed box and delete its saved key? Plugins set to use it go back to the default provider.'
        && J(await texts('[data-t="ai-remove-confirm"] .btn')) === J(['Remove provider', 'Keep'])
        && await clickArmed(h, '[data-t="ai-remove-confirm"] .btn.bad') && await settle(() => exists('[data-t="ai-key-delete-error"]'))
        && (await text1('[data-t="ai-key-delete-error"]')) === 'The key could not be deleted. The OS keychain is locked or not available. Unlock it and try again.'
        && (await exists('[data-t="ai-remove-confirm"]')) && (await providerNames()).includes('Keyed box'));
      kc.locked = false;
      check('SET-ai-remove', await click(h, '[data-t="ai-remove-confirm"] .btn.bad') && await toList() && await settle(async () => (await rows()) === 1) && !(await providerNames()).includes('Keyed box')
        && ![...secrets.keys()].some(k => k.startsWith('ai:openai')), J(await providerNames()));

      // ---- SET-ai-trust: a keyless address outside the network needs "I trust this host" ----
      check('SET-ai-trust', await click(h, '[data-t="ai-add"]') && await settle(() => exists('.menu[data-t="ai-add-menu"]')) && await pick('ai-add-menu', 'OpenAI-compatible') && await settle(() => exists('.spage[data-t="ai-form"]'))
        && await fill('[data-t="ai-name"] input', 'Far box') && await fill('[data-t="ai-url"] input', 'https://203.0.113.9/v1') && await click(h, '[data-t="ai-save"]')
        && await settle(() => exists('[data-t="ai-err-trust"]')) && (await text1('[data-t="ai-err-trust"]')) === 'Tick “I trust this host” to save a provider at this address.'
        && (await text1('[data-t="ai-trust-warning"]')) === 'This address is not on this computer or your local network. What plugins send to this provider leaves your network, and whoever runs it can read it. Trust it only if you run it or know who does.'
        && (await q<string>(`document.querySelector('[data-t="ai-trust"] .chk').getAttribute('aria-checked')`)) === 'false' && (await q<string>(`document.querySelector('[data-t="ai-trust"] .chk').getAttribute('aria-label')`)) === 'I trust this host'
        && (await q<string>(`document.querySelector('[data-t="ai-trust"] .chk').getAttribute('role')`)) === 'checkbox' && (await text1('[data-t="ai-trust"]')) === 'I trust this host'
        && (await exists('.spage .fld.bad [data-t="ai-url"]')) && await click(h, '[data-t="ai-save"]') && (await sleep(300), true)
        && (await exists('.spage[data-t="ai-form"]')) && (await exists('[data-t="ai-err-trust"]')) && J(await providerNames()) === J(['Local box'])
        && await click(h, '[data-t="ai-trust"] .chk') && (await q<string>(`document.querySelector('[data-t="ai-trust"] .chk').getAttribute('aria-checked')`)) === 'true'
        && await click(h, '[data-t="ai-save"]') && await toList() && await settle(async () => (await rows()) === 2)
        && (await aiGet()).providers.find(p => p.name === 'Far box')?.trusted === true, J(await providerNames()));
      check('SET-ai-trust-http', await click(h, '[data-t="ai-add"]') && await settle(() => exists('.menu[data-t="ai-add-menu"]')) && await pick('ai-add-menu', 'OpenAI-compatible') && await settle(() => exists('.spage[data-t="ai-form"]'))
        && await fill('[data-t="ai-name"] input', 'Far http') && await fill('[data-t="ai-url"] input', 'http://203.0.113.9/v1') && await click(h, '[data-t="ai-save"]')
        && await settle(() => exists('[data-t="ai-trust-warning"]')) && (await text1('[data-t="ai-trust-warning"]')).endsWith('This address uses plain http, so anyone on the network path can also read and change what is sent.')
        && await click(h, '[data-t="ai-cancel"]') && await toList() && (await rows()) === 2);
      check('SET-ai-remove-keyless', await openForm('Far box') && (await exists('[data-t="ai-trust"] .chk.on'))
        && await click(h, '[data-t="ai-remove"]') && await settle(() => exists('[data-t="ai-remove-confirm"]'))
        && (await text1('[data-t="ai-remove-confirm"] .gr')) === 'Remove Far box? Plugins set to use it go back to the default provider.'
        && await clickArmed(h, '[data-t="ai-remove-confirm"] .btn.bad') && await toList() && await settle(async () => (await rows()) === 1));

      // ---- SET-ai-key-trust: a key-only Save and Remove key send the trust as it is saved, not the unsaved box of the form; only after the host answered needs_trust is the box read ----
      const TRUST_KEY = 'sk-test-SENTINEL-trustfar-0001111111', TRUST_KEY2 = 'sk-test-SENTINEL-trustfar-0002222222';
      const trustFar = async (): Promise<{ trusted: boolean; hasKey: boolean } | undefined> => (await aiGet()).providers.find(p => p.name === 'Trust far');
      check('SET-ai-key-trust-add', await click(h, '[data-t="ai-add"]') && await settle(() => exists('.menu[data-t="ai-add-menu"]')) && await pick('ai-add-menu', 'OpenAI-compatible') && await settle(() => exists('.spage[data-t="ai-form"]'))
        && await fill('[data-t="ai-name"] input', 'Trust far') && await fill('[data-t="ai-url"] input', 'https://203.0.113.9/v1') && await fill('[data-t="ai-key"] input', TRUST_KEY)
        && await click(h, '[data-t="ai-save"]') && await toList() && await settle(async () => (await trustFar())?.hasKey === true) && (await trustFar())?.trusted === false && !(await exists('[data-t="ai-trust"]')));
      // Remove key without trust: a keyless address outside the network is refused (needs_trust); nothing changes, the box appears.
      check('SET-ai-key-trust-needs', await openForm('Trust far') && await click(h, '[data-t="ai-key-remove"]') && await settle(() => exists('[data-t="ai-key-confirm-remove"]'))
        && await clickArmed(h, '[data-t="ai-key-confirm-remove"] .btn.bad') && await settle(() => exists('[data-t="ai-trust"]')) && (await exists('[data-t="ai-err-trust"]'))
        && (await trustFar())?.hasKey === true && (await trustFar())?.trusted === false && [...secrets.values()].includes(TRUST_KEY));
      // The box is ticked but not saved: ticking changes nothing stored; the key-only Save that follows sends it (the host asked for it).
      check('SET-ai-key-trust-ticked', await click(h, '[data-t="ai-trust"] .chk') && (await trustFar())?.trusted === false
        && await click(h, '[data-t="ai-key-replace"]') && await settle(() => exists('[data-t="ai-key"] input')) && await fill('[data-t="ai-key"] input', TRUST_KEY2) && await click(h, '[data-t="ai-key-save"]')
        && await settle(async () => (await trustFar())?.trusted === true) && [...secrets.values()].includes(TRUST_KEY2) && ![...secrets.values()].includes(TRUST_KEY) && await noKeyInPage());
      // Opened again (the host has not asked now): the saved trust is what a key-only Save sends, whatever the box shows.
      check('SET-ai-key-trust-saved', await click(h, '[data-t="ai-form-back"]') && await toList() && await openForm('Trust far') && (await exists('[data-t="ai-trust"] .chk.on'))
        && await click(h, '[data-t="ai-trust"] .chk') && await q<boolean>(`!document.querySelector('[data-t="ai-trust"] .chk').classList.contains('on')`)
        && await click(h, '[data-t="ai-key-replace"]') && await settle(() => exists('[data-t="ai-key"] input')) && await fill('[data-t="ai-key"] input', TRUST_KEY) && await click(h, '[data-t="ai-key-save"]')
        && await settle(async () => [...secrets.values()].includes(TRUST_KEY)) && (await trustFar())?.trusted === true && (await trustFar())?.hasKey === true);
      await click(h, '[data-t="ai-form-back"]');
      await toList();
      for (const p of (await aiGet()).providers) if (p.name === 'Trust far') await q(`window.evecyno.call('ai.provider.remove', { id: ${J(p.id)} })`);
      await settle(async () => (await trustFar()) === undefined);

      // ---- SET-ai-cap: a cap in tokens shows the tokens used and the estimated cost ----
      h.aiUsage.record(A, 'p', 'm', { input: 300_000, output: 112_000, estimated: false }, 1.5);
      check('SET-ai-plugin-row', await settle(async () => (await inner(pc(A, 'ai-month'))) === '1 request | about $1.50') && (await inner(pc(A, 'ai-week'))) === '1 request | about $1.50'
        && (await text1(pc(A, 'ai-cap-set'))) === 'Set a cap' && (await inner(pc(B, 'ai-month'))) === '0 requests | -' && (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-row'))}).dataset.state`)) === 'allowed'
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-toggle'))}).getAttribute('aria-checked')`)) === 'true' && (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-toggle'))}).getAttribute('aria-label')`)) === 'AI for Set Alpha'
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-provider'))}).getAttribute('aria-label')`)) === 'Provider for Set Alpha' && (await inner(pc(A, 'ai-plugin-provider'))) === 'Default (Local box)',
        await inner(pc(A, 'ai-month')));
      check('SET-ai-cap', await click(h, pc(A, 'ai-cap-set')) && await settle(() => exists(`${pc(A, 'ai-cap')} input`)) && await fill(`${pc(A, 'ai-cap')} input`, '1000000') && await enter(`${pc(A, 'ai-cap')} input`)
        && await settle(async () => (await text1(pc(A, 'ai-cap-used'))) === '41 % · 412 k of 1 M tokens · about $1.50')
        && (await aiGet()).plugins.find(p => p.pluginId === A)?.policy.capTokens === 1_000_000 && (await q<string>(`document.querySelector(${J(pc(A, 'ai-cap') + ' input')}).value`)) === '1,000,000'
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-cap') + ' input')}).getAttribute('aria-label')`)) === 'Monthly cap in tokens for Set Alpha'
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-cap-meter') + ' i')}).style.width`)) === '41%', await text1(pc(A, 'ai-cap-used')));
      // ---- SET-ai-cap-idle: the page redraws (a test's answer) while the cap field has the focus and nothing was typed: it redraws once per change, not without end ----
      // A redraw that queues the next one from a microtask blocks the page for good, timers included, so the counts are kept inside the counted calls: past REDRAW_LIMIT the
      // queued task is dropped, and a redraw past twice that throws. `redraws`: how often the page got new content. `removal`: does Chromium fire blur for a focused element that is removed.
      const REDRAW_LIMIT = 20;
      const watchRedraws = () => q<{ focus: boolean; removal: number }>(`(() => {
        const task = window.queueMicrotask, append = Element.prototype.append, pg = document.querySelector('.spage[data-t="ai-page"]');
        const w = window.__redraws = { redraws: 0, tasks: 0, end() { window.queueMicrotask = task; Element.prototype.append = append; delete window.__redraws; return { redraws: w.redraws, tasks: w.tasks }; } };
        const i = document.createElement('input'); let removal = 0; i.addEventListener('blur', () => { removal++; }); document.body.append(i); i.focus(); i.remove();
        window.queueMicrotask = f => { if (++w.tasks <= ${REDRAW_LIMIT}) task.call(window, f); };
        Element.prototype.append = function (...n) { if (this === pg && ++w.redraws > ${2 * REDRAW_LIMIT}) throw new Error('redraws without end'); return append.apply(this, n); };
        return { focus: document.hasFocus(), removal }; })()`);
      const redraws = () => q<{ redraws: number; tasks: number }>(`window.__redraws.end()`);
      const slowTest = async (): Promise<boolean> => { // Test connection, the provider answering after 700 ms
        ollamaScript(700);
        return await rowBtn('Local box', 'ai-test') && await settle(() => rowHas('Local box', '[data-t="ai-test-busy"]'));
      };
      const focusOn = (sel: string) => q<boolean>(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.focus(); return document.activeElement === i; })()`);
      const tested = (): Promise<boolean> => settle(async () => (await rowText('Local box', 'ai-test-ok')) === 'Connected. 2 models found.');
      h.main()?.focus();
      h.mainWindow.hostView()?.webContents.focus();
      const capIn = `${pc(A, 'ai-cap')} input`.replace(/, /, ' input, ');
      const turnsIn = `input[data-focus="turns-${B}"]`;
      const policy = async (id: string) => (await aiGet()).plugins.find(p => p.pluginId === id);
      const field = (sel: string) => q<string>(`(() => { const i = document.querySelector(${J(sel)}); return !i ? 'none' : i.value + '|' + (document.activeElement === i ? i.selectionStart : 'no focus'); })()`);
      const leave = (sel: string) => q<boolean>(`(() => { const i = document.querySelector(${J(sel)}); if (document.activeElement !== i) return false; window.__left = i; i.blur(); return true; })()`);
      /** Test connection answers while `sel` has the focus and holds `typed` (undefined: nothing typed), with the caret after its first digit. */
      const redrawnUnder = async (sel: string, typed?: string) => {
        const w = await watchRedraws();
        const ran = await slowTest() && await focusOn(sel) && (typed === undefined || await fill(sel, typed)) && await q<boolean>(`(document.querySelector(${J(sel)}).setSelectionRange(1, 1), true)`) && await tested() && (await sleep(300), true);
        const n = await redraws();
        return { ok: w.focus && w.removal === 1 && ran && n.redraws >= 2 && n.redraws <= 4 && n.tasks < 10, note: J({ ...w, ran, ...n, field: await field(sel) }) };
      };
      {
        const r = await redrawnUnder(capIn);
        check('SET-ai-cap-idle', r.ok && (await field(capIn)) === '1,000,000|1', r.note);
      }
      // The same with half a number typed: that is not a value to save yet, and not one to throw away.
      {
        const r = await redrawnUnder(capIn, '25');
        check('SET-ai-cap-typing', r.ok && (await field(capIn)) === '25|1' && (await policy(A))?.policy.capTokens === 1_000_000, r.note + String((await policy(A))?.policy.capTokens));
        check('SET-ai-cap-typed-on', await focusOn(capIn) && await fill(capIn, '2500000') && await leave(capIn) && await settle(async () => (await policy(A))?.policy.capTokens === 2_500_000 && (await field(capIn)) === '2,500,000|no focus'), await field(capIn));
      }
      // Leaving the field as it was changes nothing: the page is not redrawn, and the field still takes an edit after it.
      check('SET-ai-cap-left', await focusOn(capIn) && await leave(capIn) && (await sleep(200), await q<boolean>(`document.querySelector(${J(capIn)}) === window.__left`))
        && await focusOn(capIn) && await fill(capIn, '1000000') && await leave(capIn) && await settle(async () => (await policy(A))?.policy.capTokens === 1_000_000 && (await field(capIn)) === '1,000,000|no focus'), await field(capIn));
      // The Turns field is the same kind of field.
      {
        const idle = await redrawnUnder(turnsIn);
        check('SET-ai-turns-idle', idle.ok && (await field(turnsIn)) === '12|1' && (await policy(B))?.askTurns === 12, idle.note);
        const r = await redrawnUnder(turnsIn, '2');
        check('SET-ai-turns-typing', r.ok && (await field(turnsIn)) === '2|1' && (await policy(B))?.askTurns === 12, r.note + String((await policy(B))?.askTurns));
        check('SET-ai-turns-typed-on', await focusOn(turnsIn) && await fill(turnsIn, '21') && await leave(turnsIn) && await settle(async () => (await policy(B))?.askTurns === 21 && (await field(turnsIn)) === '21|no focus'), await field(turnsIn));
        // A save the host refuses puts the stored number back, also where the field kept the focus (Enter).
        const handlers = (h.server as unknown as { handlers: Map<string, unknown> }).handlers, real = handlers.get('ai.plugin.set');
        handlers.set('ai.plugin.set', () => { throw new Error('refused'); });
        const sent = await focusOn(turnsIn) && await fill(turnsIn, '9') && await enter(turnsIn) && await settle(async () => (await field(turnsIn)).startsWith('21|') && await exists(`[data-plugin="${B}"] [data-t="ai-plugin-turns-error"]`));
        handlers.set('ai.plugin.set', real);
        check('SET-ai-turns-failed', sent && (await policy(B))?.askTurns === 21, await field(turnsIn));
        await fill(turnsIn, '12');
        await enter(turnsIn);
        await settle(async () => (await policy(B))?.askTurns === 12);
        await q(`document.activeElement.blur()`);
      }
      // ---- SET-ai-turns-second / -cap-second: a second value set while the first is on its way: the last one is stored ----
      /** The host answers `method` only after `ms`; `end` puts the real handler back and gives the params it got meanwhile. */
      const slowCall = <T>(method: string, ms: number) => {
        const { handlers } = h.server as unknown as { handlers: Map<string, (...a: unknown[]) => unknown> };
        const real = handlers.get(method)!, got: T[] = [];
        handlers.set(method, async (...a) => { got.push(a[0] as T); await sleep(ms); return real(...a); });
        return { got, end: (): T[] => { handlers.set(method, real); return got; } };
      };
      type Sent = { pluginId: string; policy: { capTokens: number | null; askTurns?: number } };
      const jsClick = (sel: string) => q<boolean>(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.click(); return true; })()`); // no pointer: the focus stays where it is
      const type = async (sel: string, v: string): Promise<boolean> => await focusOn(sel) && await fill(sel, v) && await enter(sel) && (await sleep(60), true);
      {
        const slow = slowCall<Sent>('ai.plugin.set', 400);
        const ran = await type(turnsIn, '15') && await type(turnsIn, '18') && await settle(async () => (await policy(B))?.askTurns === 18) && (await sleep(700), true);
        const sent = slow.end().map(x => x.policy.askTurns);
        check('SET-ai-turns-second', ran && J(sent) === J([15, 18]) && (await policy(B))?.askTurns === 18 && (await field(turnsIn)).startsWith('18|') && !(await exists(`[data-plugin="${B}"] [data-t="ai-plugin-turns-error"]`)), J(sent) + await field(turnsIn));
      }
      // The first save fails while the second is on its way: its answer is old news, the field keeps the second number and shows no error.
      {
        const { handlers } = h.server as unknown as { handlers: Map<string, (...x: unknown[]) => unknown> }, real = handlers.get('ai.plugin.set')!;
        let n = 0;
        handlers.set('ai.plugin.set', async (...x) => { if (n++ === 0) { await sleep(400); throw new Error('refused'); } await sleep(1_500); return real(...x); });
        const errorLine = () => exists(`[data-plugin="${B}"] [data-t="ai-plugin-turns-error"]`);
        const ran = await type(turnsIn, '16') && await type(turnsIn, '17') && (await sleep(700), true);
        const between = `${await field(turnsIn)} ${await errorLine()}`, stored = (await policy(B))?.askTurns;
        const end = await settle(async () => (await policy(B))?.askTurns === 17) && (await sleep(300), true);
        handlers.set('ai.plugin.set', real);
        check('SET-ai-turns-first-failed', ran && n === 2 && between.startsWith('17|') && between.endsWith(' false') && stored === 18 && end && (await field(turnsIn)).startsWith('17|') && !(await errorLine()), J({ n, between, stored, field: await field(turnsIn) }));
      }
      // The page is drawn again between the two, and the second value is the stored one: it is sent all the same, because the first one is on its way.
      {
        if ((await policy(B))?.askTurns !== 18) { await type(turnsIn, '18'); await settle(async () => (await policy(B))?.askTurns === 18); }
        const slow = slowCall<Sent>('ai.plugin.set', 700);
        const ran = await type(turnsIn, '15') && await jsClick('[data-t="ai-price-add"]') && await settle(() => exists('[data-t="ai-price-new"]'));
        const shown = await field(turnsIn);
        const again = ran && await type(turnsIn, '18');
        await sleep(2_000);
        const sent = slow.end().map(x => x.policy.askTurns);
        check('SET-ai-turns-second-redrawn', again && shown === '15|no focus' && J(sent) === J([15, 18]) && (await policy(B))?.askTurns === 18 && (await field(turnsIn)).startsWith('18|'), J({ shown, sent, field: await field(turnsIn) }));
        await jsClick('[data-t="ai-price-new"] .btn:not(.p)');
        await type(turnsIn, '12');
        await settle(async () => (await policy(B))?.askTurns === 12);
        await q(`document.activeElement.blur()`);
      }
      // A refused number keeps its text and its refusal through a redraw; a good number typed over it is only typed text: the redraw sends nothing.
      {
        const slow = slowCall<Sent>('ai.plugin.set', 0);
        const look = async (): Promise<string> => `${await field(turnsIn)}|${await q<string | null>(`document.querySelector(${J(turnsIn)}).getAttribute('aria-invalid')`)}|${await exists(`[data-plugin="${B}"] [data-t="ai-plugin-turns-error"]`)}`;
        const add = async (): Promise<boolean> => await jsClick('[data-t="ai-price-add"]') && await settle(() => exists('[data-t="ai-price-new"]'));
        const cancel = async (): Promise<boolean> => await jsClick('[data-t="ai-price-new"] .btn:not(.p)') && await settle(async () => !(await exists('[data-t="ai-price-new"]')));
        const ran = await type(turnsIn, '0') && await add();
        const refused = await look();
        const over = await cancel() && await focusOn(turnsIn) && await fill(turnsIn, '14') && await add();
        const typed = await look();
        const sent = slow.end().map(x => x.policy.askTurns);
        check('SET-ai-turns-refused-redrawn', ran && over && refused === '0|no focus|true|true' && typed === '14|no focus|null|false' && sent.length === 0 && (await policy(B))?.askTurns === 12, J({ refused, typed, sent }));
        await cancel();
        await focusOn(turnsIn);
        await key(turnsIn, 'Escape');
        await q(`document.activeElement.blur()`);
      }
      {
        const slow = slowCall<Sent>('ai.plugin.set', 400);
        const ran = await type(capIn, '2000000') && await type(capIn, '3000000') && await settle(async () => (await policy(A))?.policy.capTokens === 3_000_000) && (await sleep(700), true);
        const sent = slow.end().map(x => x.policy.capTokens);
        check('SET-ai-cap-second', ran && J(sent) === J([2_000_000, 3_000_000]) && (await field(capIn)) === '3,000,000|no focus', J(sent) + await field(capIn));
        await type(capIn, '1000000');
        await settle(async () => (await policy(A))?.policy.capTokens === 1_000_000 && (await field(capIn)) === '1,000,000|no focus');
      }
      // ---- SET-ai-patch-*: a save changes only its own field: the row on the page is old while another save of it is on its way, and must not put the old sibling back ----
      const capInB = capIn.replaceAll(A, B);
      const stored = async (id: string): Promise<string> => { const x = await policy(id); return `${x?.policy.providers}/${x?.policy.capTokens}/${x?.askTurns ?? '-'}`; };
      const put = async (id: string, policy: unknown, want: string): Promise<boolean> => { await q(`window.evecyno.call('ai.plugin.set', { pluginId: ${J(id)}, policy: ${J(policy)} })`); return settle(async () => (await stored(id)) === want); };
      const chooseProvider = async (id: string, label: string): Promise<boolean> => await jsClick(pc(id, 'ai-plugin-provider')) && await settle(() => exists('.menu[data-t="ai-plugin-menu"]')) && await pick('ai-plugin-menu', label);
      {
        const slow = slowCall<Sent>('ai.plugin.set', 500);
        const ran = await jsClick(pc(B, 'ai-cap-set')) && await settle(() => exists(capInB)) && await type(capInB, '2000000') && await type(turnsIn, '15');
        const early = slow.got.length;
        await sleep(1_200);
        slow.end();
        const got = await stored(B);
        check('SET-ai-patch-cap-turns', ran && early === 2 && got === 'default/2000000/15' && (await field(capInB)) === '2,000,000|no focus' && (await field(turnsIn)).startsWith('15|'), J({ ran, early, got, cap: await field(capInB), turns: await field(turnsIn) }));
      }
      {
        await put(B, { providers: 'default', capTokens: 2_000_000, askTurns: 15 }, 'default/2000000/15');
        const slow = slowCall<Sent>('ai.plugin.set', 500);
        const ran = await chooseProvider(B, 'All providers') && (await sleep(60), true) && await type(capInB, '3000000');
        const early = slow.got.length;
        await sleep(1_200);
        slow.end();
        const got = await stored(B);
        check('SET-ai-patch-provider-cap', ran && early === 2 && got === 'all/3000000/15', J({ ran, early, got }));
        await put(B, { providers: 'default', capTokens: null, askTurns: 12 }, 'default/null/12');
        await settle(async () => (await text1(pc(B, 'ai-cap-set'))) === 'Set a cap' && (await field(turnsIn)).startsWith('12|'));
      }
      // The provider menu opened by the click that leaves the cap field: the cap is saved, the page is drawn again under the open menu, and the choice comes last.
      {
        const ran = await focusOn(capIn) && await fill(capIn, '2000000') && await jsClick(pc(A, 'ai-plugin-provider')) && await settle(() => exists('.menu[data-t="ai-plugin-menu"]')) // the menu takes the focus: the field is left and saves
          && await settle(async () => (await policy(A))?.policy.capTokens === 2_000_000) && (await sleep(300), true);
        const open = await exists('.menu[data-t="ai-plugin-menu"]');
        const chosen = await pick('ai-plugin-menu', 'All providers') && await settle(async () => (await policy(A))?.policy.providers === 'all');
        const got = await stored(A);
        check('SET-ai-patch-cap-menu', ran && open && chosen && got === 'all/2000000/-', J({ ran, open, chosen, got }));
        await put(A, { providers: 'default', capTokens: 1_000_000 }, 'default/1000000/-');
        await settle(async () => (await field(capIn)).startsWith('1,000,000|'));
      }
      // The page is drawn again while a new cap is on its way, and the player types the old one again: the field shows the cap that was sent, and the old one is sent too.
      const redraw = async (): Promise<boolean> => await jsClick('[data-t="ai-price-add"]') && await settle(() => exists('[data-t="ai-price-new"]'));
      const redrawBack = async (): Promise<boolean> => await jsClick('[data-t="ai-price-new"] .btn:not(.p)') && await settle(async () => !(await exists('[data-t="ai-price-new"]')));
      {
        const slow = slowCall<Sent>('ai.plugin.set', 700);
        const ran = await type(capIn, '2000000') && await redraw();
        const shown = await field(capIn);
        const again = await type(capIn, '1000000');
        await sleep(2_000);
        const sent = slow.end().map(x => x.policy.capTokens);
        check('SET-ai-cap-back-redrawn', ran && again && shown === '2,000,000|no focus' && J(sent) === J([2_000_000, 1_000_000]) && (await policy(A))?.policy.capTokens === 1_000_000 && (await field(capIn)) === '1,000,000|no focus', J({ shown, sent, field: await field(capIn) }));
        await redrawBack();
        await put(A, { providers: 'default', capTokens: 1_000_000 }, 'default/1000000/-');
        await settle(async () => (await field(capIn)).startsWith('1,000,000|'));
      }
      /** The new view does not reach the page until `release` (a slow address lookup holds ai.get and ai.changed alike). */
      const holdView = () => {
        const server = h.server as unknown as { handlers: Map<string, (...a: unknown[]) => unknown>; emit: (event: string, ...a: unknown[]) => void };
        const real = server.handlers.get('ai.get')!, realEmit = server.emit;
        let free = (): void => {};
        const held = new Promise<void>(done => { free = done; });
        let asked = 0;
        server.handlers.set('ai.get', async (...a) => { asked++; await held; return real(...a); });
        server.emit = function (event, ...a) { if (event !== 'ai.changed') realEmit.call(server, event, ...a); };
        return { asked: () => asked, release: (): void => { server.handlers.set('ai.get', real); server.emit = realEmit; free(); } };
      };
      // The save is answered, but the page has no new view yet: the same holds for the cap and for the turns.
      for (const [name, sel, next, old, nextShown, oldShown] of [['cap', capIn, '2000000', '1000000', '2,000,000', '1,000,000'], ['turns', turnsIn, '15', '12', '15', '12']] as const) {
        const hold = holdView(), slow = slowCall<Sent>('ai.plugin.set', 0);
        const ran = await type(sel, next) && await settle(() => Promise.resolve(hold.asked() > 0)) && (await sleep(100), true) && await redraw();
        const shown = await field(sel);
        const again = await type(sel, old);
        await sleep(200);
        const back = await field(sel), sent = slow.end().map(x => (name === 'cap' ? x.policy.capTokens : x.policy.askTurns));
        hold.release();
        await sleep(400);
        check(`SET-ai-${name}-back-held`, ran && again && shown === `${nextShown}|no focus` && back.startsWith(`${old}|`) && J(sent) === J([Number(next), Number(old)]) && (await stored(name === 'cap' ? A : B)) === (name === 'cap' ? 'default/1000000/-' : 'default/null/12')
          && (await field(sel)).startsWith(`${oldShown}|`), J({ shown, back, sent, field: await field(sel), stored: await stored(name === 'cap' ? A : B) }));
        await redrawBack();
        await put(A, { providers: 'default', capTokens: 1_000_000 }, 'default/1000000/-');
        await put(B, { providers: 'default', capTokens: null, askTurns: 12 }, 'default/null/12');
        await settle(async () => (await field(capIn)).startsWith('1,000,000|') && (await field(turnsIn)).startsWith('12|'));
      }
      // A cap the host refuses: the field goes back to the saved one, and the refused number typed again is sent again.
      {
        const { handlers } = h.server as unknown as { handlers: Map<string, (...x: unknown[]) => unknown> }, real = handlers.get('ai.plugin.set')!;
        let n = 0;
        handlers.set('ai.plugin.set', async (...x) => { if (n++ === 0) { await sleep(200); throw new Error('refused'); } return real(...x); });
        const back = await type(capIn, '2000000') && await settle(async () => n === 1 && (await field(capIn)) === '1,000,000|no focus');
        const again = await type(capIn, '2000000') && await settle(async () => (await policy(A))?.policy.capTokens === 2_000_000);
        handlers.set('ai.plugin.set', real);
        check('SET-ai-cap-refused', back && again && n === 2, J({ back, again, n, field: await field(capIn) }));
        await put(A, { providers: 'default', capTokens: 1_000_000 }, 'default/1000000/-');
        await settle(async () => (await field(capIn)).startsWith('1,000,000|'));
      }
      // The host refuses the cap and the new view does not come either: the page goes back to the view it has.
      {
        const { handlers } = h.server as unknown as { handlers: Map<string, (...x: unknown[]) => unknown> }, real = handlers.get('ai.plugin.set')!, realGet = handlers.get('ai.get')!;
        let asked = 0;
        handlers.set('ai.plugin.set', async () => { throw new Error('refused'); });
        handlers.set('ai.get', async () => { asked++; throw new Error('no view'); });
        const ran = await type(capIn, '2000000') && await settle(() => Promise.resolve(asked > 0)) && (await sleep(150), true) && await redraw();
        const shown = await field(capIn);
        handlers.set('ai.plugin.set', real);
        handlers.set('ai.get', realGet);
        check('SET-ai-cap-refused-no-view', ran && shown === '1,000,000|no focus', J({ ran, asked, shown }));
        await redrawBack();
      }
      // The host saves the value and the new view does not come (ai.get fails, no ai.changed): the page keeps the value it sent, for the cap and for the turns, until a view lands.
      for (const [name, id, sel, next, old, third, words] of [['cap', A, capIn, 2_000_000, 1_000_000, 4_000_000, ['2,000,000', '1,000,000', '4,000,000']], ['turns', B, turnsIn, 15, 12, 18, ['15', '12', '18']]] as const) {
        const server = h.server as unknown as { handlers: Map<string, (...x: unknown[]) => unknown>; emit: (event: string, ...x: unknown[]) => void };
        const realSet = server.handlers.get('ai.plugin.set')!, realGet = server.handlers.get('ai.get')!, realEmit = server.emit;
        const valueOf = async (): Promise<unknown> => { const x = await policy(id); return name === 'cap' ? x?.policy.capTokens : x?.askTurns; };
        const [nextW, , thirdW] = words;
        let asked = 0;
        const noView = (): void => {
          asked = 0;
          server.handlers.set('ai.get', async () => { asked++; throw new Error('no view'); });
          server.emit = function (event, ...x) { if (event !== 'ai.changed') realEmit.call(server, event, ...x); };
        };
        const views = (): void => { server.handlers.set('ai.get', realGet); server.emit = realEmit; };
        const save = async (v: number): Promise<boolean> => { const n = asked; return await type(sel, String(v)) && await settle(() => Promise.resolve(asked > n)) && (await sleep(150), await q(`document.activeElement.blur()`), await sleep(50), true); }; // the turns field keeps the focus, and an event redraws no field in use
        const reset = async (): Promise<void> => {
          server.handlers.set('ai.plugin.set', realSet);
          views();
          await redrawBack();
          await put(A, { providers: 'all', capTokens: 5_000_000 }, 'all/5000000/-'); // two different policies: the last one is always a new view
          await put(A, { providers: 'default', capTokens: 1_000_000 }, 'default/1000000/-');
          await put(B, { providers: 'all', capTokens: null, askTurns: 5 }, 'all/null/5');
          await put(B, { providers: 'default', capTokens: null, askTurns: 12 }, 'default/null/12');
          await settle(async () => (await field(capIn)).startsWith('1,000,000|') && (await field(turnsIn)).startsWith('12|'));
        };
        // the field shows what was saved, and the old number typed again is sent
        noView();
        const kept = await save(next) && await redraw(), shown = await field(sel);
        const again = await save(old);
        views(); // the test's own read needs ai.get
        const stands = await valueOf();
        check(`SET-ai-${name}-saved-no-view`, kept && again && shown === `${nextW}|no focus` && stands === old, J({ kept, again, shown, stands }));
        await reset();
        // the next view that lands takes the kept value away, whatever it says
        noView();
        const ran = await save(next);
        views();
        const other = await put(id, name === 'cap' ? { capTokens: third } : { askTurns: third }, name === 'cap' ? `default/${third}/-` : `default/null/${third}`);
        const gone = await settle(async () => (await field(sel)) === `${thirdW}|no focus`);
        check(`SET-ai-${name}-kept-until-view`, ran && other && gone, J({ ran, other, field: await field(sel) }));
        await reset();
        // saved, then another number refused, no view for either: the page goes back to the saved one, not to the one before it
        noView();
        const first = await save(next);
        server.handlers.set('ai.plugin.set', async () => { throw new Error('refused'); });
        const second = await save(third), at = await field(sel), drawn = await redraw(), after = await field(sel);
        check(`SET-ai-${name}-kept-after-refusal`, first && second && drawn && at === `${nextW}|no focus` && after === at, J({ first, second, at, after }));
        await reset();
        // a view asked for before the save lands after it, with the old value: once the save's own view failed, and once it landed first
        for (const own of ['fails', 'lands'] as const) {
          noView();
          let free = (): void => {}, n = 0;
          const held = new Promise<void>(done => { free = done; });
          server.handlers.set('ai.get', async (...x) => {
            asked++;
            if (n++ === 0) { const v = await realGet(...x); await held; return v; }
            if (own === 'fails') throw new Error('no view');
            return realGet(...x);
          });
          const before = await chooseProvider(id, 'All providers') && await settle(() => Promise.resolve(n === 1)) && (await sleep(100), true);
          const saved = await save(next);
          free();
          await sleep(200);
          const now = await field(sel);
          views();
          check(`SET-ai-${name}-old-view-late-${own}`, before && saved && n === 2 && now === `${nextW}|no focus` && (await valueOf()) === next, J({ before, saved, n, now }));
          await reset();
        }
      }
      // Two caps, the second answered long after the first: the first answer and its view do not take the second number off the page.
      {
        const { handlers } = h.server as unknown as { handlers: Map<string, (...x: unknown[]) => unknown> }, real = handlers.get('ai.plugin.set')!;
        let n = 0, answers = 0;
        handlers.set('ai.plugin.set', async (...x) => { await sleep(n++ === 0 ? 300 : 1_500); const got = await real(...x); answers++; return got; });
        const ran = await type(capIn, '2000000') && await type(capIn, '3000000') && await settle(async () => (await policy(A))?.policy.capTokens === 2_000_000) && (await sleep(300), true) && await redraw();
        const shown = await field(capIn), between = answers;
        const end = await settle(async () => (await policy(A))?.policy.capTokens === 3_000_000 && (await field(capIn)) === '3,000,000|no focus');
        handlers.set('ai.plugin.set', real);
        check('SET-ai-cap-two-answers', ran && n === 2 && between === 1 && shown === '3,000,000|no focus' && end, J({ ran, n, between, shown, end }));
        await redrawBack();
        await put(A, { providers: 'default', capTokens: 1_000_000 }, 'default/1000000/-');
        await settle(async () => (await field(capIn)).startsWith('1,000,000|'));
      }
      // The cap is cleared, then set again to the old number: "No cap" is drawn while the clear is on its way, and the number goes out.
      {
        const slow = slowCall<Sent>('ai.plugin.set', 700);
        const ran = await type(capIn, '') && await redraw();
        const none = await text1(pc(A, 'ai-cap-set'));
        const empty = await jsClick(pc(A, 'ai-cap-set')) && await settle(() => exists(capIn)) && (await field(capIn)).startsWith('|') && !(await exists(pc(A, 'ai-cap-meter'))); // no meter of the cap that was cleared
        const again = await type(capIn, '1000000');
        await sleep(2_000);
        const sent = slow.end().map(x => x.policy.capTokens);
        check('SET-ai-cap-clear-back', ran && empty && again && none === 'Set a cap' && J(sent) === J([null, 1_000_000]) && (await policy(A))?.policy.capTokens === 1_000_000 && (await field(capIn)) === '1,000,000|no focus', J({ ran, empty, again, none, sent, field: await field(capIn) }));
        await redrawBack();
        await put(A, { providers: 'default', capTokens: 1_000_000 }, 'default/1000000/-');
        await settle(async () => (await field(capIn)).startsWith('1,000,000|'));
        await q(`document.activeElement.blur()`);
      }
      // ---- SET-ai-leave-typed: the page takes a field away (a form opens, another section opens) with half a number in it: the player did not leave the field, so nothing is saved ----
      for (const [name, away, back] of [
        ['form', () => rowBtn('Local box', 'ai-edit'), async () => await settle(() => exists('.spage[data-t="ai-form"]')) && await jsClick('[data-t="ai-cancel"]')],
        ['page', () => jsClick('.snav .si[data-page="about"]'), async () => await settle(async () => (await route()) === 'settings:about') && await jsClick('.snav .si[data-page="ai"]')],
      ] as const) {
        const slow = slowCall<Sent>('ai.plugin.set', 0);
        const ran: boolean[] = [];
        for (const [sel, v] of [[capIn, '25'], [turnsIn, '3']]) ran.push(await focusOn(sel) && await fill(sel, v) && await away() && await back() && await settle(() => exists(turnsIn)) && (await sleep(200), true));
        const sent = slow.end();
        check(`SET-ai-leave-typed-${name}`, ran.every(Boolean) && sent.length === 0 && (await field(capIn)) === '1,000,000|no focus' && (await field(turnsIn)) === '12|no focus', J({ ran, sent: sent.map(x => x.policy), cap: await field(capIn), turns: await field(turnsIn) }));
        if (sent.length > 0) { await type(turnsIn, '12'); await type(capIn, '1000000'); await sleep(300); } // a failure here must not fail the tests after it
      }
      check('SET-ai-cap-error', await fill(`${pc(A, 'ai-cap')} input`, '2 million') && await enter(`${pc(A, 'ai-cap')} input`) && await settle(() => exists(pc(A, 'ai-cap-error')))
        && (await text1(pc(A, 'ai-cap-error'))) === 'Enter a whole number above 0, or clear the box for no cap.' && (await aiGet()).plugins.find(p => p.pluginId === A)?.policy.capTokens === 1_000_000);
      check('SET-ai-cap-error-left', await focusOn(capIn) && await leave(capIn) && await settle(async () => !(await exists(pc(A, 'ai-cap-error')))) && (await field(capIn)) === '1,000,000|no focus', await field(capIn));
      check('SET-ai-cap-clear', await fill(`${pc(A, 'ai-cap')} input`, '') && await enter(`${pc(A, 'ai-cap')} input`) && await settle(async () => (await text1(pc(A, 'ai-cap-set'))) === 'Set a cap')
        && (await aiGet()).plugins.find(p => p.pluginId === A)?.policy.capTokens === null);
      // The empty field Set a cap opens stays open over a redraw, and closes when it is left empty.
      {
        const w = await watchRedraws(); // first: it takes the focus for a moment, which closes the empty field
        const opened = await click(h, pc(A, 'ai-cap-set')) && await settle(async () => (await field(capIn)) === '|0');
        const ran = opened && await slowTest() && await tested() && (await sleep(300), true);
        const n = await redraws(), kept = await field(capIn);
        check('SET-ai-cap-open', w.focus && w.removal === 1 && ran && n.redraws <= 4 && kept === '|0' && await leave(capIn) && await settle(async () => (await text1(pc(A, 'ai-cap-set'))) === 'Set a cap') && !(await exists(`${pc(A, 'ai-cap')} input`)), J({ ...w, ran, ...n, kept }));
      }

      // ---- SET-ai-provider-select: the provider menu of a plugin ----
      check('SET-ai-provider-select', await click(h, pc(B, 'ai-plugin-provider')) && await settle(() => exists('.menu[data-t="ai-plugin-menu"]')) && (await text1('.menu[data-t="ai-plugin-menu"] .mh')) === 'Provider for Set Beta'
        && J(await texts('.menu[data-t="ai-plugin-menu"] .mi')) === J(['Default (Local box)', 'All providers', 'Local box'])
        && await pick('ai-plugin-menu', 'All providers') && await settle(async () => (await inner(pc(B, 'ai-plugin-provider'))) === 'All providers')
        && (await aiGet()).plugins.find(p => p.pluginId === B)?.policy.providers === 'all');

      // ---- SET-ai-revoke: the switch revokes at once (no confirm here); the row flips to revoked; on asks the host again ----
      check('SET-ai-revoke', await click(h, pc(A, 'ai-plugin-toggle')) && await settle(async () => (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-row'))}).dataset.state`)) === 'revoked')
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-toggle'))}).getAttribute('aria-checked')`)) === 'false' && (await text1(pc(A, 'ai-state-off'))) === 'AI is off for this plugin'
        && h.host.grants.get(A)?.revoked?.includes('ai') === true && !(await exists('.scrim')) && (await q<string>(`document.querySelector(${J(pc(B, 'ai-plugin-row'))}).dataset.state`)) === 'allowed'
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-provider'))}).parentElement.style.opacity`)) === '0.55', await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-row'))}).dataset.state`));
      check('SET-ai-allow', await click(h, pc(A, 'ai-plugin-toggle')) && await settle(async () => (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-row'))}).dataset.state`)) === 'allowed')
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-plugin-toggle'))}).getAttribute('aria-checked')`)) === 'true' && h.host.grants.get(A)?.revoked?.includes('ai') !== true);

      // ---- SET-ai-prices: the bundled list, an edited price, an added one, Reset to bundled ----
      check('SET-ai-prices', (await text1('[data-t="ai-prices-asof"]')) === 'As of 30 Oct 2026' && (await count('[data-t="ai-price-row"]')) === 5 && (await text1('[data-t="ai-prices"] h4')) === 'Prices for cost estimates'
        && (await text1('[data-t="ai-prices"] .stl')).endsWith('6 more bundled prices are hidden.') && (await q<boolean>(`document.querySelector('[data-t="ai-prices-reset"]').classList.contains('off')`)), J(await texts('[data-t="ai-price-row"] .mono')));
      // ---- SET-ai-price-*-typed: a price row keeps every typed text, the focus and the caret while the page redraws; Cancel throws them away ----
      const priceIn = '[data-t="ai-price-in"] input', priceOut = '[data-t="ai-price-out"] input', prefixIn = '[data-t="ai-price-prefix"] input', PEN = '[data-t="ai-price-edit"][aria-label="Edit price for claude-fable-5-1"]';
      const NEW_X = '[data-t="ai-price-new"] .btn:not(.p)';
      const newRow = async () => [await field(prefixIn), await field(priceIn), await field(priceOut)].join(' ');
      {
        const open = await click(h, '[data-t="ai-price-add"]') && await settle(() => exists(prefixIn)) && await fill(priceIn, '0.2') && await fill(priceOut, '1.1');
        const r = await redrawnUnder(prefixIn, 'meta-x'), kept = await newRow();
        const gone = await click(h, NEW_X) && await settle(async () => !(await exists(prefixIn))) && await click(h, '[data-t="ai-price-add"]') && await settle(() => exists(prefixIn));
        const fresh = await newRow();
        check('SET-ai-price-new-typed', open && r.ok && kept === 'meta-x|1 0.2|no focus 1.1|no focus' && gone && fresh === '|0 |no focus |no focus' && await click(h, NEW_X) && await settle(async () => !(await exists(prefixIn))), J({ note: r.note, kept, fresh }));
      }
      {
        const open = await click(h, PEN) && await settle(() => exists(priceIn)) && await fill(priceOut, '44');
        const r = await redrawnUnder(priceIn, '9.'), kept = `${await field(priceIn)} ${await field(priceOut)}`;
        // A field nobody touched shows the stored value: the price changes while only the other field was typed in.
        const cancel = async () => await jsClick('[data-t="ai-price-cancel"], [data-t="ai-price-save"] ~ .btn') && await settle(async () => !(await exists(priceIn)));
        const reopened = await cancel() && await click(h, PEN) && await settle(() => exists(priceIn)), fresh = `${await field(priceIn)} ${await field(priceOut)}`;
        check('SET-ai-price-edit-typed', open && r.ok && kept === '9.|1 44|no focus' && reopened && /^10\.00\|\d+ 50\.00\|no focus$/.test(fresh), J({ note: r.note, kept, fresh }));
        const typed = await fill(priceIn, '9.') && await q<boolean>(`(document.activeElement.blur(), true)`);
        await q(`window.evecyno.call('ai.prices.set', { prices: { 'anthropic:claude-fable-5-1': { inUsdPerMTok: 11, outUsdPerMTok: 51 } } })`);
        await settle(async () => (await field(priceOut)).startsWith('51'));
        check('SET-ai-price-untouched', typed && (await field(priceIn)) === '9.|no focus' && (await field(priceOut)) === '51.00|no focus', `${await field(priceIn)} ${await field(priceOut)}`);
        await q(`window.evecyno.call('ai.prices.set', { prices: null })`);
        await settle(async () => !(await aiGet()).prices.overridden);
        await cancel();
      }
      // The answer to a save closes the row it saved, not the one the player opened meanwhile.
      {
        const slow = slowCall('ai.prices.set', 500);
        const ran = await click(h, PEN) && await settle(() => exists(priceIn)) && await fill(priceIn, '9') && await jsClick('[data-t="ai-price-save"]') && (await sleep(60), true)
          && await jsClick('[data-t="ai-price-add"]') && await settle(() => exists(prefixIn)) && await fill(prefixIn, 'meta-y') && await settle(async () => (await aiGet()).prices.overridden) && (await sleep(300), true);
        slow.end();
        check('SET-ai-price-other-row', ran && (await field(prefixIn)).startsWith('meta-y|'), await field(prefixIn));
        if (await exists(NEW_X)) await jsClick(NEW_X);
        await q(`window.evecyno.call('ai.prices.set', { prices: null })`);
        await settle(async () => !(await aiGet()).prices.overridden && !(await exists('[data-t="ai-price-yours"]')));
      }
      // Two prices saved one after the other, the second before the first is answered: both are stored.
      {
        const slow = slowCall('ai.prices.set', 500);
        const ran = await click(h, PEN) && await settle(() => exists(priceIn)) && await fill(priceIn, '9') && await fill(priceOut, '45') && await jsClick('[data-t="ai-price-save"]') && (await sleep(60), true)
          && await jsClick('[data-t="ai-price-add"]') && await settle(() => exists(prefixIn)) && await fill(prefixIn, 'meta-z') && await fill(priceIn, '1') && await fill(priceOut, '2') && await jsClick('[data-t="ai-price-new"] [data-t="ai-price-save"]') && (await sleep(60), true);
        const early = slow.got.length;
        await sleep(1_200);
        slow.end();
        const got = (await aiGet()).prices.overrides;
        check('SET-ai-price-two', ran && early === 2 && J(Object.entries(got).map(([k, v]) => `${k} ${v.inUsdPerMTok} ${v.outUsdPerMTok}`).sort()) === J(['anthropic:claude-fable-5-1 9 45', 'openai-compatible:meta-z 1 2']), J({ ran, early, got }));
        if (await exists(NEW_X)) await jsClick(NEW_X);
        await q(`window.evecyno.call('ai.prices.set', { prices: null })`);
        await settle(async () => !(await aiGet()).prices.overridden && !(await exists('[data-t="ai-price-yours"]')));
      }
      check('SET-ai-price-edit', await click(h, '[data-t="ai-price-edit"][aria-label="Edit price for claude-fable-5-1"]') && await settle(() => exists('[data-t="ai-price-in"] input'))
        && await fill('[data-t="ai-price-in"] input', '9') && await fill('[data-t="ai-price-out"] input', '45') && await click(h, '[data-t="ai-price-save"]')
        && await settle(() => exists('[data-t="ai-price-yours"]')) && (await text1('[data-t="ai-price-row"]')) === 'claude-fable-5-1Anthropic · bundled $10.00 in, $50.00 out'
        && (await aiGet()).prices.overridden && J(Object.keys((await aiGet()).prices.overrides)) === J(['anthropic:claude-fable-5-1']));
      check('SET-ai-price-add', await click(h, '[data-t="ai-price-add"]') && await settle(() => exists('[data-t="ai-price-new"]')) && await click(h, '[data-t="ai-price-save"]') && await settle(() => exists('[data-t="ai-err-price"]'))
        && (await text1('[data-t="ai-err-price"]')) === 'Enter a model id, or the start of one, and two prices of 0 or more.'
        && await fill('[data-t="ai-price-prefix"] input', 'meta-llama/Llama-3.3') && await fill('[data-t="ai-price-in"] input', '0.23') && await fill('[data-t="ai-price-out"] input', '0.4') && await click(h, '[data-t="ai-price-save"]')
        && await settle(async () => (await count('[data-t="ai-price-yours"]')) === 2) && J(Object.keys((await aiGet()).prices.overrides).sort()) === J(['anthropic:claude-fable-5-1', 'openai-compatible:meta-llama/Llama-3.3']));
      check('SET-ai-prices-reset', await click(h, '[data-t="ai-prices-reset"]') && await settle(() => exists('[data-t="ai-prices-reset-confirm"]')) && (await text1('[data-t="ai-prices-reset-confirm"] .gr')) === 'Reset to the bundled prices? Your 2 prices are removed.'
        && await clickArmed(h, '[data-t="ai-prices-reset-confirm"] .btn.bad') && await settle(async () => !(await exists('[data-t="ai-price-yours"]'))) && !(await aiGet()).prices.overridden);

      // ---- SET-ai-kind-menu: the Kind select of Add a price opens the two-item menu (no scroll; Ollama is not offered) ----
      check('SET-ai-kind-menu', await click(h, '[data-t="ai-price-add"]') && await settle(() => exists('[data-t="ai-price-new"]')) && await click(h, '[data-t="ai-price-kind"]') && await settle(() => exists('.menu[data-t="ai-kind-menu"]'))
        && (await text1('.menu[data-t="ai-kind-menu"] .mh')) === 'Provider kind' && J(await texts('.menu[data-t="ai-kind-menu"] .mi')) === J(['Anthropic', 'OpenAI-compatible'])
        && (await text1('.menu[data-t="ai-kind-menu"] .mi:has(svg)')) === 'OpenAI-compatible' && (await count('.menu[data-t="ai-kind-menu"] .mi svg')) === 1
        && await pick('ai-kind-menu', 'Anthropic') && await settle(async () => (await text1('[data-t="ai-price-kind"]')) === 'Anthropic') && !(await exists('.menu[data-t="ai-kind-menu"]'))
        && await click(h, '[data-t="ai-price-new"] .btn:not(.p)') && await settle(async () => !(await exists('[data-t="ai-price-new"]'))));
      // The footer says "1 more bundled price is hidden." when one is: five own prices on the bundled prices after the fifth leave one out of the list.
      const bundledKeys = Object.keys((await aiGet()).prices.entries);
      await q(`window.evecyno.call('ai.prices.set', { prices: ${J(Object.fromEntries(bundledKeys.slice(5, 10).map(k => [k, { inUsdPerMTok: 1, outUsdPerMTok: 2 }])))} })`);
      check('SET-ai-prices-singular', await settle(async () => (await text1('[data-t="ai-prices"] > .stl')).endsWith('1 more bundled price is hidden.')), await text1('[data-t="ai-prices"] > .stl'));
      await q(`window.evecyno.call('ai.prices.set', { prices: null })`);
      await settle(async () => !(await aiGet()).prices.overridden);

      // ---- SET-ai-datakey: the EVE data key goes to the keychain too and is never shown again ----
      {
        const DK = '[data-t="ai-datakey-input"] input', r = await redrawnUnder(DK, 'half-a-typed-key');
        check('SET-ai-datakey-typed', r.ok && (await field(DK)) === 'half-a-typed-key|1', r.note);
        await fill(DK, '');
      }
      check('SET-ai-datakey', await fill('[data-t="ai-datakey-input"] input', DKEY) && await click(h, '[data-t="ai-datakey-save"]') && await settle(() => exists('[data-t="ai-datakey-saved"]'))
        && (await text1('[data-t="ai-datakey-saved"]')) === 'Key saved' && secrets.get('producta:default') === DKEY && await noKeyInPage() && (await aiGet()).dataKeySet);
      // Replace key opens an entry row under the key row (the button is off meanwhile); a failed save shows the save error; Cancel closes the row and the error.
      kc.locked = true;
      check('SET-ai-datakey-error', await click(h, '[data-t="ai-datakey-replace"]') && await settle(() => exists('[data-t="ai-datakey-replace-row"]'))
        && (await exists('[data-t="ai-datakey-replace"].off')) && J(await texts('[data-t="ai-datakey-replace-row"] .btn')) === J(['Save key', 'Cancel'])
        && (await q<string>(`document.querySelector('[data-t="ai-datakey-replace-row"] input').type`)) === 'password'
        && await fill('[data-t="ai-datakey-input"] input', 'pa-SENTINEL-other-key-12345') && await click(h, '[data-t="ai-datakey-save"]')
        && await settle(() => exists('[data-t="ai-datakey-error"]')) && (await text1('[data-t="ai-datakey-error"]')) === 'The data key could not be saved. The OS keychain is locked or not available. Unlock it and try again.' && secrets.get('producta:default') === DKEY);
      kc.locked = false;
      check('SET-ai-datakey-cancel', await click(h, '[data-t="ai-datakey-cancel"]') && await settle(async () => !(await exists('[data-t="ai-datakey-replace-row"]')))
        && !(await exists('[data-t="ai-datakey-error"]')) && !(await exists('[data-t="ai-datakey-replace"].off')) && (await exists('[data-t="ai-datakey-saved"]')) && await noKeyInPage());
      // Remove key asks first (Remove, Cancel); when the delete fails the confirmation stays open, the error shows and the key stays saved.
      kc.locked = true;
      check('SET-ai-datakey-remove-error', await click(h, '[data-t="ai-datakey-remove"]') && await settle(() => exists('[data-t="ai-datakey-remove-confirm"]'))
        && (await text1('[data-t="ai-datakey-remove-confirm"] .gr')) === 'Remove the saved data key? Plugins go back to the trial limits (2,000 requests a day per IP address and 60 tool calls a minute).'
        && J(await texts('[data-t="ai-datakey-remove-confirm"] .btn')) === J(['Remove', 'Cancel'])
        && await clickArmed(h, '[data-t="ai-datakey-remove-confirm"] .btn.bad') && await settle(() => exists('[data-t="ai-key-delete-error"]'))
        && (await text1('[data-t="ai-key-delete-error"]')) === 'The key could not be deleted. The OS keychain is locked or not available. Unlock it and try again.'
        && (await exists('[data-t="ai-datakey-remove-confirm"]')) && (await aiGet()).dataKeySet && secrets.get('producta:default') === DKEY);
      kc.locked = false;
      check('SET-ai-datakey-remove-cancel', await click(h, '[data-t="ai-datakey-remove-confirm"] .btn:not(.bad)') && await settle(async () => !(await exists('[data-t="ai-datakey-remove-confirm"]')))
        && !(await exists('[data-t="ai-key-delete-error"]')) && (await exists('[data-t="ai-datakey-remove"]')) && (await aiGet()).dataKeySet);
      check('SET-ai-datakey-remove', await click(h, '[data-t="ai-datakey-remove"]') && await settle(() => exists('[data-t="ai-datakey-remove-confirm"]'))
        && await clickArmed(h, '[data-t="ai-datakey-remove-confirm"] .btn.bad') && await settle(() => exists('[data-t="ai-datakey-none"]')) && !(await aiGet()).dataKeySet && !secrets.has('producta:default'));

      // ---- SET-ai-limit: 16 providers is the most; Add provider is off ----
      for (let i = 0; i < 15; i++) await q(`window.evecyno.call('ai.provider.save', { entry: { kind: 'ollama', name: 'Extra ${i}', baseUrl: ${J(fakeAi.base)}, models: [], defaultModel: null, trusted: false } })`);
      check('SET-ai-limit', await settle(async () => (await rows()) === 16) && !(await exists('[data-t="ai-add"]')) && (await exists('[data-t="ai-limit"].off')) && (await q<string>(`document.querySelector('[data-t="ai-limit"]').title`)) === 'You have 16 providers, the most allowed. Remove one to add another.'
        && (await text1('[data-t="ai-providers"] h4')) === 'Providers · 16 of 16 · the dot marks the default', String(await rows()));
      for (const p of (await aiGet()).providers) if (p.name.startsWith('Extra ')) await q(`window.evecyno.call('ai.provider.remove', { id: ${J(p.id)} })`);
      check('SET-ai-limit-lifted', await settle(async () => (await rows()) === 1 && (await exists('[data-t="ai-add"]'))));

      // ---- SET-ai-states: the states the page draws only for some data (design hooks the run above never reaches): the caps at 80 % and 100 %, an unpriced model,
      // a partial cost, a chat-only model, the form errors, and every outcome of Test connection. Each is driven from the scripted keychain, the fake provider or the store. ----
      const BOARD_STL = (t: string): string => t.replace(/\s+/g, ' ');
      // A save with a key needs a user activation, as a click gives it
      const savePage = (entry: Record<string, unknown>, key?: string) => h.mainWindow.hostView()!.webContents.executeJavaScript(`window.evecyno.call('ai.provider.save', ${J({ entry, ...(key !== undefined ? { key } : {}) })})`, true) as Promise<{ ok: boolean; id?: string; reason?: string }>;
      const ollamaAt = (name: string, baseUrl: string) => ({ kind: 'ollama', name, baseUrl, models: [], defaultModel: null, trusted: false });
      const oaiAt = (name: string, baseUrl: string) => ({ kind: 'openai-compatible', name, baseUrl, models: [], defaultModel: null, trusted: false });
      const idOf = async (name: string): Promise<string> => (await aiGet()).providers.find(x => x.name === name)?.id ?? '';
      const lineOf = async (name: string, hook: string): Promise<string> => { await rowBtn(name, 'ai-test'); await settle(() => q<boolean>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === ${J(name)}); return !!r?.querySelector('[data-t="${hook}"]'); })()`)); return rowText(name, hook); };

      // Caps. Set Alpha has used 412 k tokens this month, 1 request at about $1.50: 500 k is 82 %, 400 k is past the cap.
      h.aiUsage.record(A, 'p', 'm', { input: 1, output: 1, estimated: false }, null); // a request to a model with no price: the cost is partial
      check('SET-ai-cost-partial', await settle(async () => (await exists(pc(A, 'ai-cost-partial')))) && (await text1(pc(A, 'ai-cost-partial'))) === 'Partial'
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-cost-partial'))}).title`)) === 'Some requests were to a model with no price, so the real cost is higher.' && (await inner(pc(A, 'ai-month'))).startsWith('2 requests | about $1.50'),
        await inner(pc(A, 'ai-month')));
      h.aiUsage.record(B, 'p', 'm', { input: 1000, output: 500, estimated: false }, null);
      check('SET-ai-no-price', await settle(() => exists(pc(B, 'ai-no-price'))) && (await text1(pc(B, 'ai-no-price'))) === 'no price' && (await inner(pc(B, 'ai-month'))) === '1 request | no price'
        && !(await exists(pc(B, 'ai-cost-partial'))), await inner(pc(B, 'ai-month')));
      const setCap = (id: string, cap: number | null) => q(`window.evecyno.call('ai.plugin.set', { pluginId: ${J(id)}, policy: { providers: 'default', capTokens: ${J(cap)} } })`);
      await setCap(A, 500_000);
      check('SET-ai-state-warn', await settle(() => exists(pc(A, 'ai-state-warn'))) && (await text1(pc(A, 'ai-state-warn'))) === '82 %' && (await inner(pc(A, 'ai-cap-used'))).startsWith('82 % · 412 k of 500 k tokens')
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-cap-meter'))}).style.getPropertyValue('--mc')`)) === 'var(--c-warn)' && !(await exists(pc(A, 'ai-state-stop'))) && !(await exists('[data-t="ai-stop-note"]'))
        && (await text1('[data-t="ai-bell-note"]')).endsWith('Set Alpha is at 82 %.'), await inner(pc(A, 'ai-cap-used')));
      await setCap(A, 400_000);
      check('SET-ai-state-stop', await settle(() => exists(pc(A, 'ai-state-stop'))) && (await text1(pc(A, 'ai-state-stop'))) === 'Stopped' && !(await exists(pc(A, 'ai-state-warn')))
        && /^Stopped 412 k of 400 k tokens · about \$1\.50 \(partial\) \| Stopped at cap, resets \d{1,2} \w{3} · Raise cap$/i.test(await inner(pc(A, 'ai-cap-used')))
        && (await q<string>(`document.querySelector(${J(pc(A, 'ai-cap-meter'))}).style.getPropertyValue('--mc')`)) === 'var(--c-bad)' && (await q<string>(`document.querySelector(${J(pc(A, 'ai-cap-meter') + ' i')}).style.width`)) === '100%',
        await inner(pc(A, 'ai-cap-used')));
      check('SET-ai-stop-note', await exists('[data-t="ai-stop-note"]') && /^Set Alpha stopped at its cap, resets \d{1,2} \w{3}\. Raise cap$/.test(await text1('[data-t="ai-stop-note"] > span')) && (await count('[data-t="ai-stop-note"]')) === 1, await text1('[data-t="ai-stop-note"]'));
      check('SET-ai-raise-cap', await click(h, `${pc(A, 'ai-cap-used')} [data-t="ai-raise-cap"]`) && await settle(() => q<boolean>(`document.activeElement === document.querySelector(${J(pc(A, 'ai-cap') + ' input')})`)),
        await q<string>(`document.activeElement?.tagName ?? ''`));
      await q(`document.activeElement?.blur(); true`);
      await click(h, '.snav .si[data-page="ai"]');
      await setCap(A, 800_000);
      check('SET-ai-state-ok', await settle(async () => !(await exists(pc(A, 'ai-state-stop')))) && !(await exists(pc(A, 'ai-state-warn'))) && !(await exists('[data-t="ai-stop-note"]'))
        && (await inner(pc(A, 'ai-cap-used'))).startsWith('51 % · 412 k of 800 k tokens'), await inner(pc(A, 'ai-cap-used')));
      await setCap(A, null);
      await settle(async () => (await text1(pc(A, 'ai-cap-set'))) === 'Set a cap');

      // Test connection: one provider per outcome. The ok and busy lines are drawn above; these are the other eleven.
      await savePage(ollamaAt('St down', 'http://127.0.0.1:1'));
      await savePage(ollamaAt('St rejected', fakeAi.base));
      await savePage(ollamaAt('St rate', fakeAi.base));
      await savePage(ollamaAt('St server', fakeAi.base));
      await savePage(ollamaAt('St nomodels', fakeAi.base));
      await savePage(oaiAt('St key', `${fakeAi.base}/v1`), 'sk-test-SENTINEL-state-key-1111');
      await savePage(oaiAt('St locked', `${fakeAi.base}/v1`), 'sk-test-SENTINEL-state-lock-222');
      await savePage(oaiAt('St nokey', `${fakeAi.base}/v1`), 'sk-test-SENTINEL-state-nokey-33');
      await savePage(oaiAt('St unreadable', `${fakeAi.base}/v1`), 'sk-test-SENTINEL-state-unread-4');
      await savePage(ollamaAt('St far', fakeAi.base));
      await savePage(oaiAt('St insecure', `${fakeAi.base}/v1`), 'sk-test-SENTINEL-state-insec-55');
      await settle(async () => (await providerNames()).includes('St insecure'));
      const expectLine = async (id: string, name: string, hook: string, want: string, fix: string | null): Promise<void> => {
        const got = await lineOf(name, hook);
        const okText = got.startsWith(want) && (fix === null ? got === want : got === `${want}${fix}` || got === `${want} ${fix}`);
        check(`SET-ai-${id}`, okText && await noKeyInPage(), got);
      };
      await expectLine('test-down', 'St down', 'ai-test-down', T.unreachable, 'Edit address');
      fakeAi.script('GET', '/api/tags', jsonReply({ error: 'no' }, 401));
      await expectLine('test-rejected', 'St rejected', 'ai-test-rejected', T.rejected, null);
      fakeAi.script('GET', '/api/tags', jsonReply({ error: 'slow down' }, 429));
      await expectLine('test-rate', 'St rate', 'ai-test-rate', T.rate_limited, null);
      fakeAi.script('GET', '/api/tags', jsonReply({ error: 'boom' }, 503));
      await expectLine('test-server', 'St server', 'ai-test-server', T.server_error, null);
      fakeAi.script('GET', '/api/tags', jsonReply({ error: 'nope' }, 404));
      await expectLine('test-nomodels', 'St nomodels', 'ai-test-nomodels', T.not_a_provider, null);
      fakeAi.script('GET', '/v1/models', jsonReply({ error: 'bad key' }, 401));
      await expectLine('test-key', 'St key', 'ai-test-key', T.key_rejected, 'Replace key');
      kc.locked = true;
      await expectLine('test-locked', 'St locked', 'ai-test-locked', T.locked, 'Test again');
      kc.locked = false;
      secrets.delete(`ai:${await idOf('St nokey')}`);
      await expectLine('test-nokey', 'St nokey', 'ai-test-nokey', T.no_key, 'Replace key');
      kc.getError = 'io_error';
      await expectLine('test-unreadable', 'St unreadable', 'ai-test-unreadable', T.unreadable, 'Replace key');
      kc.getError = '';
      // An address that changed after the save (a name that now resolves outside the network) cannot be made on the page: the store holds it, as a settings file could.
      const farId = await idOf('St far'), insId = await idOf('St insecure');
      const entry = (id: string) => h.aiSettings.get().providers.find(x => x.id === id)!;
      h.aiSettings.restoreProvider({ ...entry(farId), baseUrl: 'http://203.0.113.9:81', trusted: false });
      h.aiSettings.restoreProvider({ ...entry(insId), baseUrl: 'http://203.0.113.9:81/v1' });
      await expectLine('test-notlocal', 'St far', 'ai-test-notlocal', T.not_local, 'Edit address');
      await expectLine('test-insecure', 'St insecure', 'ai-test-insecure', T.insecure, 'Edit address');
      // The links do what the design says: Test again tests again; Replace key opens the key field; Edit address opens the form on the address.
      kc.locked = true;
      await lineOf('St locked', 'ai-test-locked');
      kc.locked = false;
      fakeAi.script('GET', '/v1/models', jsonReply({ data: [{ id: 'm-a' }] }));
      check('SET-ai-test-again', await q<boolean>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === 'St locked'); const l = r?.querySelector('[data-t="ai-test-locked"] .lnk'); if (!l) return false; l.click(); return true; })()`)
        && await settle(async () => (await rowText('St locked', 'ai-test-ok')) === 'Connected. 1 model found.'), await rowText('St locked', 'ai-test-ok'));
      check('SET-ai-test-replace-key', await q<boolean>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === 'St key'); const l = r?.querySelector('[data-t="ai-test-key"] .lnk'); if (!l) return false; l.click(); return true; })()`)
        && await settle(() => exists('.spage[data-t="ai-form"]')) && await settle(() => exists('[data-t="ai-key"] input')) && (await text1('.spage .pname')) === 'St key');
      check('SET-ai-test-edit-address', await click(h, '[data-t="ai-cancel"]') && await toList() && await q<boolean>(`(() => { const r = [...document.querySelectorAll(${J(ROW)})].find(x => x.querySelector('.gr b')?.textContent === 'St down'); const l = r?.querySelector('[data-t="ai-test-down"] .lnk'); if (!l) return false; l.click(); return true; })()`)
        && await settle(() => exists('.spage[data-t="ai-form"]')) && await settle(() => q<boolean>(`document.activeElement === document.querySelector('[data-t="ai-url"] input')`)));
      await click(h, '[data-t="ai-cancel"]');
      await toList();
      for (const p of (await aiGet()).providers) if (p.name.startsWith('St ')) await q(`window.evecyno.call('ai.provider.remove', { id: ${J(p.id)} })`);
      check('SET-ai-states-cleanup', await settle(async () => (await rows()) === 1) && ![...secrets.keys()].some(k => k.startsWith('ai:') && !k.startsWith('ai:' + h.aiSettings.get().providers[0].id)));

      // Form errors: an address the host refuses, a name over 80 characters, a model id that is in the list already.
      check('SET-ai-err-url', await click(h, '[data-t="ai-add"]') && await settle(() => exists('.menu[data-t="ai-add-menu"]')) && await pick('ai-add-menu', 'Ollama') && await settle(() => exists('.spage[data-t="ai-form"]'))
        && await fill('[data-t="ai-name"] input', 'Bad address') && await fill('[data-t="ai-url"] input', 'ftp://example.invalid/x') && await click(h, '[data-t="ai-save"]') && await settle(() => exists('[data-t="ai-err-url"]'))
        && BOARD_STL(await text1('[data-t="ai-err-url"]')).startsWith('This address cannot be used. Use https. Plain http works for this computer and your local network.') && (await exists('.spage .fld.bad [data-t="ai-url"]'))
        && J(await providerNames()) === J(['Local box']), await text1('[data-t="ai-err-url"]'));
      // A refusal that is not about the key (here the address) keeps the typed key in the new field, so the retry still carries it (the second save is covered by SET-ai-key-pending)
      // The key field is taken away while the save runs and drawn again after the refusal: a new node holding the typed key means the retry carries it (the error line alone is old).
      const KEEP = 'sk-test-keep-after-url-error-01', KEY_IN = '[data-t="ai-key"] input';
      check('SET-ai-err-url-keeps-key', await fill(KEY_IN, KEEP) && await q<boolean>(`(() => { window.__keyNode = document.querySelector(${J(KEY_IN)}); return !!window.__keyNode; })()`) && await click(h, '[data-t="ai-save"]')
        && await settle(() => q<boolean>(`(() => { const i = document.querySelector(${J(KEY_IN)}); return !!i && i !== window.__keyNode && i.value === ${J(KEEP)}; })()`)) && await exists('[data-t="ai-err-url"]'));
      // A locked keychain is not about the key's content either. The whole form saves (a good address), the key write fails, the entry is not
      // added, and the typed key is back in a new key field for the retry after unlocking.
      const KEEP2 = 'sk-test-keep-after-key-error-02';
      kc.locked = true;
      check('SET-ai-err-key-keeps-key', await fill('[data-t="ai-url"] input', fakeAi.base) && await fill(KEY_IN, KEEP2) && await q<boolean>(`(() => { window.__keyNode = document.querySelector(${J(KEY_IN)}); return !!window.__keyNode; })()`)
        && await click(h, '[data-t="ai-save"]') && await settle(() => exists('[data-t="ai-key-error"]')) && (await text1('[data-t="ai-key-error"]')) === KEY_ERR
        && await settle(() => q<boolean>(`(() => { const i = document.querySelector(${J(KEY_IN)}); return !!i && i !== window.__keyNode && i.value === ${J(KEEP2)}; })()`))
        && J(await providerNames()) === J(['Local box']) && ![...secrets.values()].includes(KEEP2),
        `${await text1('[data-t="ai-key-error"]')} | key field ${await q<string>(`(() => { const i = document.querySelector(${J(KEY_IN)}); return !i ? 'gone' : i.value === ${J(KEEP2)} ? 'kept' : i.value === '' ? 'empty' : 'other'; })()`)} | ${J(await providerNames())}`);
      kc.locked = false;
      check('SET-ai-err-params', await fill('[data-t="ai-url"] input', fakeAi.base) && await fill('[data-t="ai-name"] input', 'n'.repeat(81)) && await click(h, '[data-t="ai-save"]') && await settle(() => exists('[data-t="ai-err-params"]'))
        && (await text1('[data-t="ai-err-params"]')) === 'This provider could not be saved. Check the name (1 to 80 characters), the models and the default model, then try again.' && J(await providerNames()) === J(['Local box']),
        await text1('[data-t="ai-err-params"]'));
      check('SET-ai-err-leave', await click(h, '[data-t="ai-cancel"]') && await toList());
      check('SET-ai-err-model', await openForm('Local box') && await click(h, '[data-t="ai-model-add"]') && await settle(() => exists('[data-t="ai-model-new"]'))
        && await fill('[data-t="ai-model-new-id"] input', 'my-finetune-v2') && await click(h, '[data-t="ai-model-new"] .btn.p') && await settle(() => exists('[data-t="ai-err-model"]'))
        && (await text1('[data-t="ai-err-model"]')) === 'Enter a model id of up to 256 characters that is not in the list yet.', await text1('[data-t="ai-err-model"]'));
      // A fetched model that does not list tools is chat only: the model table says so (and the plugins show "no EVE data in this mode").
      fakeAi.script('GET', '/api/tags', jsonReply({ models: [{ name: 'llama3' }, { name: 'qwen3' }] }));
      for (let i = 0; i < 2; i++) fakeAi.script('POST', '/api/show', jsonReply({ model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192 }, capabilities: ['completion'] }));
      check('SET-ai-model-notools', await click(h, '[data-t="ai-models-fetch"]') && await settle(async () => (await count('[data-t="ai-model-notools"]')) === 2)
        && (await text1('[data-t="ai-model-notools"]')) === 'Chat only. Plugins show “no EVE data in this mode”.' && (await count('[data-t="ai-model-row"]')) === 3,
        await text1('[data-t="ai-model-notools"]'));
      // ---- SET-ai-form-typed: the model list is fetched (the form draws its fields again at the answer) while a field is being typed in ----
      const MODEL_NEW = '[data-t="ai-model-new-id"] input', URL_IN = '[data-t="ai-url"] input', NAME_IN = '[data-t="ai-name"] input', CTX_IN = '[data-t="ai-model-ctx"] input', FETCH = '[data-t="ai-models-fetch"]';
      check('SET-ai-err-model-keeps-text', (await field(MODEL_NEW)).startsWith('my-finetune-v2|'), await field(MODEL_NEW));
      const fetchedUnder = async (sel: string, typed: string): Promise<string> => {
        ollamaScript(700);
        const ran = await jsClick(FETCH) && await settle(() => exists(`${FETCH}.off`)) && await focusOn(sel) && await fill(sel, typed) && await q<boolean>(`(document.querySelector(${J(sel)}).setSelectionRange(1, 1), true)`)
          && await settle(async () => !(await exists(`${FETCH}.off`))) && (await sleep(200), true);
        return ran ? await field(sel) : 'not run';
      };
      for (const [name, sel, typed] of [['name', NAME_IN, 'Local bo'], ['url', URL_IN, 'http://loc'], ['key', KEY_IN, 'half-a-typed-key'], ['model-new', MODEL_NEW, 'my-other'], ['ctx', CTX_IN, '409']]) {
        const was = await field(sel), now = await fetchedUnder(sel, typed);
        check(`SET-ai-form-typed-${name}`, now === `${typed}|1`, now);
        await fill(sel, was.split('|')[0]);
      }
      // Max context is part of the form's draft: leaving the field takes the number, and it comes back in the model table.
      check('SET-ai-form-ctx-left', await focusOn(CTX_IN) && await fill(CTX_IN, '4096') && await leave(CTX_IN) && (await field(CTX_IN)) === '4,096|no focus', await field(CTX_IN));
      check('SET-ai-form-cancel-2', await click(h, '[data-t="ai-cancel"]') && await toList());

      // ---- SET-ai-narrow: tabs replace the section list; the narrow rows ----
      check('SET-ai-narrow', await sizeTo(960, 'narrow') && await settle(async () => (await count('[data-t="ai-provider-row-narrow"]')) === 1 && (await count('[data-t="ai-plugin-row-narrow"]')) === 2)
        && J(await texts('.stabs span.on')) === J(['AI']) && (await exists('.spage.n1')) && (await text1('.spage h1')) === 'AI' && (await text1('[data-t="ai-providers-narrow"] h4, .spage .slab.tight h4')).startsWith('Providers · 1 of 16'));
      // Narrow: Add provider sits under the last row, 10 px below it; the slabs carry the design's hooks; the notes stack in one column; prices and data key keep their wide markup.
      check('SET-ai-narrow-layout', (await exists('[data-t="ai-providers-narrow"]')) && (await exists('[data-t="ai-plugins-narrow"]'))
        && await q<boolean>(`(() => { const a = document.querySelector('[data-t="ai-providers-narrow"] [data-t="ai-add"]'); return !!a && a.style.marginTop === '10px' && a.previousElementSibling?.getAttribute('data-t') === 'ai-provider-row-narrow'; })()`)
        && await q<boolean>(`getComputedStyle(document.querySelector('[data-t="ai-bell-note"]').parentElement).gridTemplateColumns.split(' ').length === 1`)
        && (await exists('[data-t="ai-prices"]')) && (await exists('.spage [data-t="ai-datakey"]')));
      // Narrow form: every field row is a 180 px label column and one value column.
      check('SET-ai-narrow-form', await openForm('Local box') && await q<boolean>(`(() => { const f = [...document.querySelectorAll('.spage[data-t="ai-form"] .fld')]; return f.length >= 5 && f.every(x => getComputedStyle(x).gridTemplateColumns.split(' ')[0] === '180px' && getComputedStyle(x).gridTemplateColumns.split(' ').length === 2); })()`)
        && await click(h, '[data-t="ai-cancel"]') && await toList());
      check('SET-ai-narrow-back', await sizeTo(1280, 'g3') && await settle(async () => (await exists('.snav')) && (await rows()) === 1));

      // Every hook of the design is drawn by the run above (SET-ai-hooks-drawn), but for the three that are not on this page: the permission prompt's AI line and its
      // summary, and the 80 % toast. Their words are the host's (permtext.ts, capNotice) and are compared with the design's here; ui-prompt and ui-notify draw those surfaces.
      {
        const seen = await q<string[]>(`[...window.__aiHooks]`);
        const board = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'open_design_sync', 'desktop-host-settings-ai-html-2026-10-30.html'), 'utf8');
        const hooks = [...new Set([...board.matchAll(/data-t="(ai-[\w-]+)"/g)].map(m => m[1]))];
        const elsewhere = ['ai-perm-sum', 'ai-perm-line', 'ai-toast-80'];
        const unseen = hooks.filter(x => !seen.includes(x) && !elsewhere.includes(x));
        check('SET-ai-hooks-drawn', hooks.length >= 130 && elsewhere.every(x => hooks.includes(x)) && unseen.length === 0, `${hooks.length} board hooks; never drawn: ${unseen.join(' ')}`);
        const plain = (html: string): string => html.replace(/<[^>]*>/g, '|').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&middot;/g, '·').replace(/\|+/g, '|');
        const at = board.indexOf('data-t="ai-perm-line"');
        const permBoard = plain(board.slice(at, at + 700)).split('|').filter(x => x !== '');
        const g = emptyGranted();
        const line = permLines({ ...g, flags: { ...g.flags, ai: true } }, { background: false, providers: {}, provides: false, providerNames: id => id, characterCount: () => 0, wasm: false }).find(l => l.kind === 'ai');
        check('SET-ai-perm-line', !!line && permBoard.includes(line.title) && permBoard.includes(line.detail) && J(permTags({ ...g, flags: { ...g.flags, ai: true } })) === J(['AI']), J(line));
        const tt = board.indexOf('data-t="ai-toast-80"');
        const toastBoard = plain(board.slice(tt, tt + 900)).split('|').filter(x => x !== '');
        const note = capNotice('AI Chat', 1_700_000, 2_000_000, '2026-11-01');
        check('SET-ai-toast-80', toastBoard.includes(note.title) && toastBoard.includes(note.body), J(note));
      }
      // ---- SET-claude-cli: the Claude Code (your own install) section  ----
      // The page starts with no normal provider. `claude` is the fake of fakeclaude.ts: no model call, no real Claude Code. The shim outcome exists only on Windows
      // (resolveClaude), so its line is compared as the design's template; every other outcome goes through the host's Test connection.
      {
        for (const p of (await aiGet()).providers) await q(`window.evecyno.call('ai.provider.remove', { id: ${J(p.id)} })`);
        const SEC = '[data-t="ai-claude"]';
        const CONSENT = 'Turning this on lets EVE-Cyno start the Claude Code program you installed yourself. Your own Anthropic terms and usage limits apply, and Anthropic may count these turns against a separate credit for programmatic use instead of your interactive plan limits; check your plan. EVE-Cyno is not affiliated with or endorsed by Anthropic. What you send in a chat goes to Anthropic through your Claude Code.';
        const INTRO = 'Use the Claude Code program you installed yourself. EVE-Cyno never installs it, updates it or signs you in. It is off until you turn it on.';
        const NAME = 'Claude Code (your own install)';
        const secState = () => q<string>(`document.querySelector(${J(SEC)})?.dataset.state ?? ''`);
        const switchOn = () => q<string>(`document.querySelector('[data-t="ai-claude-toggle"]')?.getAttribute('aria-checked') ?? ''`);
        const cli = async () => (await aiGet()).claudeCli;
        const setPath = async (p: string): Promise<boolean> => { // Save path, then wait for the page to draw what the host answered (the field holds the saved path or the refused one)
          const ok_ = await fill('[data-t="ai-claude-path"] input', p) && await click(h, '[data-t="ai-claude-path-save"]');
          await sleep(400);
          await q(`document.activeElement instanceof HTMLElement && document.activeElement.blur()`); // a field being typed in is not redrawn under the user (host changes wait for the blur)
          return ok_;
        };
        const testIt = async (want: string): Promise<boolean> => { // Test connection; the answer line under the button starts with the design's sentence
          await q(`document.querySelectorAll('[data-t="ai-claude"] .stl[data-t^="ai-test-"]').forEach(e => e.remove())`);
          return await click(h, `${SEC} [data-t="ai-test"]`)
            && await settle(async () => (await text1(`${SEC} .stl[data-t^="ai-test-"]:not([data-t="ai-test-busy"])`)).startsWith(want));
        };

        // ---- SET-claude-cli-off: the section is drawn between the providers and the plugins, the switch is off and there is no path field ----
        check('SET-claude-cli-off', await settle(() => exists(SEC)) && (await cli()).available && !(await cli()).enabled && (await secState()) === 'off' && (await switchOn()) === 'false'
          && (await text1(`${SEC} h4`)) === NAME && (await text1('[data-t="ai-claude-intro"]')) === INTRO && !(await exists('[data-t="ai-claude-path"]')) && !(await exists('[data-t="ai-claude-state"]'))
          && !(await exists('[data-t="ai-claude-consent"]')) && (await count('[data-t="ai-claude-toggle"]')) === 1
          && (await q<string>(`document.querySelector('[data-t="ai-claude-toggle"]').getAttribute('aria-label')`)) === NAME
          && await q<boolean>(`document.querySelector(${J(SEC)}).previousElementSibling?.dataset.t === 'ai-empty' && document.querySelector(${J(SEC)}).nextElementSibling?.dataset.t === 'ai-plugins'`)
          && (await count('[data-t="ai-provider-row"]')) === 0, `${await secState()} ${await switchOn()}`);

        // ---- SET-claude-cli-consent: the switch opens the consent text and stays off; Cancel leaves it off; Turn on calls enable and only then the switch moves ----
        check('SET-claude-cli-consent-open', await click(h, '[data-t="ai-claude-toggle"]') && await settle(() => exists('[data-t="ai-claude-consent"]')) && (await secState()) === 'consent'
          && (await text1('[data-t="ai-claude-consent"] .gr')) === CONSENT && J(await texts('[data-t="ai-claude-consent"] .btn')) === J(['Turn on', 'Cancel'])
          && (await switchOn()) === 'false' && !(await cli()).enabled);
        check('SET-claude-cli-consent-cancel', await click(h, '[data-t="ai-claude-cancel"]') && await settle(async () => !(await exists('[data-t="ai-claude-consent"]'))) && (await switchOn()) === 'false'
          && !(await cli()).enabled && (await cli()).consentAt === null && (await secState()) === 'off');
        // Turn on is armed like the other confirms: a press right after the consent showed does nothing, and the focus starts on Cancel.
        check('SET-claude-cli-consent-early', await click(h, '[data-t="ai-claude-toggle"]') && await settle(() => exists('[data-t="ai-claude-consent"]'))
          && await q<boolean>(`document.activeElement?.dataset.t === 'ai-claude-cancel'`) && await click(h, '[data-t="ai-claude-accept"]') && (await sleep(200), true)
          && !(await cli()).enabled && (await exists('[data-t="ai-claude-consent"]')) && (await switchOn()) === 'false');
        check('SET-claude-cli-consent-accept', await clickArmed(h, '[data-t="ai-claude-accept"]')
          && await settle(async () => (await switchOn()) === 'true' && (await exists('[data-t="ai-claude-path"]'))) && (await cli()).enabled && (await cli()).consentAt !== null
          && (await secState()) === 'on' && (await text1('[data-t="ai-claude-state"]')) === 'On' && !(await exists('[data-t="ai-claude-consent"]'))
          && (await q<string>(`document.querySelector('[data-t="ai-claude-path"] input').placeholder`)) === 'Found on PATH'
          && (await texts('[data-t="ai-claude-models"] .tag')).join('|') === 'sonnet · default|opus|haiku');
        check('SET-claude-cli-on-fields', J(await texts(`${SEC} .fld .fl b`)) === J(['Program', 'Connection', 'Models', 'Plugins', 'Privacy'])
          && (await text1('[data-t="ai-claude-notools"]')) === 'Claude Code runs the EVE tools itself. AI Chat shows each tool call as a step, then the sources.'
          && (await text1('[data-t="ai-claude-plugins-note"]')) === 'A plugin uses it only when you choose “Claude Code (your own install)” for that plugin. “Default” and “All providers except Claude Code” never include it.'
          && (await text1('[data-t="ai-claude-privacy"]')) === 'Your chat text and the EVE tool results go to Anthropic through your Claude Code. Your Claude Code asks data.eve-cyno.dev for the EVE data. EVE-Cyno logs only the provider, model, token counts and error codes.'
          && !(await exists('[data-t="ai-claude-path-error"]')) && (await text1(`${SEC} [data-t="ai-test"]`)) === 'Test connection');

        // ---- SET-claude-cli-test: each outcome draws its design sentence ----
        const ok = writeFakeClaude('stream'), out = writeFakeClaude('signed-out');
        try {
          if (process.platform !== 'win32') {
            check('SET-claude-cli-test-ok', await setPath(ok.file) && await settle(async () => (await aiGet()).providers.find(p => p.id === 'claude-cli')?.baseUrl === ok.file) && await testIt('Connected. 3 models found.')
              && await exists(`${SEC} .stl.ok[data-t="ai-test-ok"]`) && ok.calls().length > 0 && ok.calls().every(c => c[0] === '--version' || (c[0] === 'auth' && c[1] === 'status')) && ok.argv() === null,
              J(ok.calls()) + await text1(`${SEC} .stl`) + String(ok.argv()));
            // The path the host took is no typed text any more: the field shows it as stored (without the space typed after it).
            check('SET-claude-cli-path-saved', await setPath(`${ok.file} `) && await settle(async () => (await field('[data-t="ai-claude-path"] input')).startsWith(`${ok.file}|`)), await field('[data-t="ai-claude-path"] input'));
            // A path typed but not saved stays while Test connection answers (it tests the saved one).
            {
              const PATH_IN = '[data-t="ai-claude-path"] input';
              const r = await focusOn(PATH_IN) && await fill(PATH_IN, '/typed/half') && await q<boolean>(`(() => { const i = window.__pathNode = document.querySelector(${J(PATH_IN)}); i.setSelectionRange(1, 1); document.querySelector(${J(`${SEC} [data-t="ai-test"]`)}).click(); return true; })()`)
                && await settle(() => q<boolean>(`document.querySelector(${J(PATH_IN)}) !== window.__pathNode`)) && await settle(async () => (await text1(`${SEC} .stl.ok[data-t="ai-test-ok"]`)) === 'Connected. 3 models found.') && (await sleep(200), true);
              check('SET-claude-cli-path-typed', r && (await field(PATH_IN)) === '/typed/half|1', await field(PATH_IN));
            }
            check('SET-claude-cli-test-signed-out', await setPath(out.file) && await settle(async () => (await aiGet()).providers.find(p => p.id === 'claude-cli')?.baseUrl === out.file) && await testIt(T.cli_signed_out)
              && await exists(`${SEC} .stl.warn[data-t="ai-test-cli-signed-out"]`) && !(await exists(`${SEC} .stl .lnk`)) && out.argv() === null);
          } else check('SET-claude-cli-test-ok and -signed-out: SKIPPED (the fake claude is a sh shim: Linux and macOS only)', true);
          check('SET-claude-cli-test-missing', await setPath(path.join(ok.dir, 'no-such-claude')) && await settle(async () => (await aiGet()).providers.find(p => p.id === 'claude-cli')?.baseUrl === path.join(ok.dir, 'no-such-claude'))
            && await testIt(T.cli_missing) && await exists(`${SEC} .stl.bad[data-t="ai-test-cli-missing"]`) && (await text1(`${SEC} [data-t="ai-test-cli-missing"] .lnk`)) === 'Edit path');
          check('SET-claude-cli-test-edit-path', await click(h, `${SEC} [data-t="ai-test-cli-missing"] .lnk`) && await q<boolean>(`document.activeElement === document.querySelector('[data-t="ai-claude-path"] input')`));
          // The shim line exists for Windows (a .cmd or .bat); here the template is the design's sentence, with the same Edit path link.
          check('SET-claude-cli-test-shim', await q<boolean>(`(() => { const t = document.querySelector('template[data-t="ai-test-cli-shim"]'); const d = t && t.content.firstElementChild; return !!d && d.className === 'stl bad' && d.textContent === ${J(T.cli_shim + 'Edit path')} && d.querySelector('.lnk')?.textContent === 'Edit path'; })()`));
          check('SET-claude-cli-test-bare', await q<boolean>(`(() => { const t = document.querySelector('template[data-t="ai-test-cli-bare"]'); const d = t && t.content.firstElementChild; return !!d && d.className === 'stl warn' && d.textContent === ${J(T.cli_bare)} && !d.querySelector('.lnk'); })()`));
          // A path the host refuses (a relative one): the error line, the field marked, the saved path unchanged.
          const keep = (await aiGet()).providers.find(p => p.id === 'claude-cli')?.baseUrl;
          check('SET-claude-cli-path-error', await setPath('bad\u0001path') && await settle(() => exists('[data-t="ai-claude-path-error"]'))
            && (await q<string>(`document.querySelector('[data-t="ai-claude-path"] input').value`)) === 'bad\u0001path'
            && (await text1('[data-t="ai-claude-path-error"]')) === 'That path cannot be used. Leave it empty, or enter the full path of the claude program.'
            && await q<boolean>(`document.querySelector('[data-t="ai-claude-path"]').classList.contains('f')`) && (await cli()).enabled && (await switchOn()) === 'true'
            && (await aiGet()).providers.find(p => p.id === 'claude-cli')?.baseUrl === keep, `${await exists('[data-t="ai-claude-path-error"]')} ${await switchOn()} ${(await aiGet()).providers.find(p => p.id === 'claude-cli')?.baseUrl === keep}`);
          await setPath(ok.file);
          await settle(async () => !(await exists('[data-t="ai-claude-path-error"]')) && (await aiGet()).providers.find(p => p.id === 'claude-cli')?.baseUrl === ok.file);

          // ---- SET-claude-cli-estimated: a plugin that used it shows the rows as estimated, with no price ----
          h.aiUsage.record(A, 'anthropic', 'm', { input: 10, output: 5, estimated: true }, null); // a normal provider that reported no counts: estimated, but not Claude Code
          h.aiUsage.record(B, 'claude-cli', 'sonnet', { input: 1200, output: 300, estimated: true, cli: true }, null);
          await pageG<string>(h, `window.evecyno.call('ai.plugin.set', { pluginId: ${J(B)}, policy: { providers: 'claude-cli', capTokens: 1000000 } }).then(r => JSON.stringify(r), e => 'ERR ' + JSON.stringify(e))`);
          const ESTIMATED = 'Token counts are estimated when Claude Code does not report them.';
          check('SET-claude-cli-estimated', await settle(async () => /^\d+ requests? \| no price \| ESTIMATED$/.test(await inner(pc(B, 'ai-month'))) && /^\d+ requests? \| no price \| ESTIMATED$/.test(await inner(pc(B, 'ai-week'))))
            && (await q<string>(`document.querySelector(${J(pc(B, 'ai-estimated'))}).title`)) === ESTIMATED && (await count(pc(B, 'ai-estimated'))) === 2
            && !(await exists(pc(A, 'ai-estimated'))) && !/ESTIMATED/.test(await inner(pc(A, 'ai-month')))
            && await settle(async () => /^\d+ % · about [\d.]+ k of 1 M tokens/.test(await text1(pc(B, 'ai-cap-used')))), `A=${await inner(pc(A, "ai-month"))} ${await count(pc(A, "ai-estimated"))} B=${await inner(pc(B, "ai-month"))} / ${await inner(pc(B, "ai-week"))} / ${await text1(pc(B, 'ai-cap-used'))} / ${await count(pc(B, 'ai-estimated'))}`);
          check('SET-claude-cli-plugin-menu', (await inner(pc(B, 'ai-plugin-provider'))) === NAME && await click(h, pc(B, 'ai-plugin-provider')) && await settle(() => exists('.menu[data-t="ai-plugin-menu"]'))
            && J(await texts('.menu[data-t="ai-plugin-menu"] .mi')) === J(['Default (none)', 'All providers except Claude Code', NAME]) && (await text1('.menu[data-t="ai-plugin-menu"] [data-t="ai-plugin-menu-claude"]')) === NAME
            && await q<boolean>(`!!document.querySelector('.menu[data-t="ai-plugin-menu"] [data-t="ai-plugin-menu-claude"] svg') && document.querySelectorAll('.menu[data-t="ai-plugin-menu"] .mi svg').length === 1 && document.querySelectorAll('.menu[data-t="ai-plugin-menu"] .ms').length === 1`)
            && await pick('ai-plugin-menu', 'Default (none)') && await settle(async () => (await inner(pc(B, 'ai-plugin-provider'))) === 'Default (none)') && (await aiGet()).plugins.find(p => p.pluginId === B)?.policy.providers === 'default',
            `${await inner(pc(B, 'ai-plugin-provider'))} ${J(await texts('.menu[data-t="ai-plugin-menu"] .mi'))}`);
        } finally { ok.remove(); out.remove(); }

        // ---- SET-claude-cli-no-default: no Make default radio for it; the first normal provider still becomes the default ----
        check('SET-claude-cli-no-default-radio', (await count('.rad')) === 0 && (await count('[data-t="ai-default"]')) === 0 && (await aiGet()).defaultProvider === null && (await exists('[data-t="ai-empty"]')));
        check('SET-claude-cli-no-default', await click(h, '[data-t="ai-add-ollama"] .btn') && await settle(() => exists('.spage[data-t="ai-form"]')) && await fill('[data-t="ai-name"] input', 'First box') && await fill('[data-t="ai-url"] input', fakeAi.base)
          && await click(h, '[data-t="ai-save"]') && await toList() && await settle(async () => (await rows()) === 1)
          && await settle(async () => { const v = await aiGet(); const f = v.providers.find(p => p.name === 'First box'); return !!f && v.defaultProvider === f.id; })
          && (await cli()).enabled && (await count('[data-t="ai-provider-row"]')) === 1 && (await text1('[data-t="ai-providers"] h4')) === 'Providers · 1 of 16 · the dot marks the default'
          && (await rowHas('First box', '.rad.on')) && !(await exists('[data-t="ai-providers"] [aria-label*="Claude Code"]')), J((await aiGet()).defaultProvider));

        // ---- Turn off asks first; Keep leaves it on; Turn off calls disable and the section goes back to off ----
        check('SET-claude-cli-turn-off-keep', await click(h, '[data-t="ai-claude-toggle"]') && await settle(() => exists('[data-t="ai-claude-off-confirm"]')) && (await secState()) === 'off-confirm' && (await switchOn()) === 'true'
          && (await text1('[data-t="ai-claude-off-confirm"] .gr')) === 'Turn off Claude Code (your own install)? Plugins set to use it go back to the default provider. You will see the consent again if you turn it on later.'
          && J(await texts('[data-t="ai-claude-off-confirm"] .btn')) === J(['Turn off', 'Keep']) && await click(h, '[data-t="ai-claude-off-keep"]')
          && await settle(async () => !(await exists('[data-t="ai-claude-off-confirm"]'))) && (await cli()).enabled && (await switchOn()) === 'true');
        // The plugin Provider menu with a normal provider and Claude Code on: two separators, the select shows the policy `all` with the label that names the exclusion.
        check('SET-claude-cli-plugin-menu-two', await click(h, pc(B, 'ai-plugin-provider')) && await settle(() => exists('.menu[data-t="ai-plugin-menu"]'))
          && J(await texts('.menu[data-t="ai-plugin-menu"] .mi')) === J(['Default (First box)', 'All providers except Claude Code', 'First box', NAME])
          && await q<boolean>(`(() => { const k = [...document.querySelectorAll('.menu[data-t="ai-plugin-menu"] > *')].map(e => e.classList.contains('ms') ? 'ms' : e.classList.contains('mi') ? 'mi' : 'mh'); return k.join() === 'mh,mi,mi,ms,mi,ms,mi'; })()`)
          && await pick('ai-plugin-menu', 'All providers except Claude Code') && await settle(async () => (await inner(pc(B, 'ai-plugin-provider'))) === 'All providers except Claude Code')
          && (await aiGet()).plugins.find(p => p.pluginId === B)?.policy.providers === 'all');
        check('SET-claude-cli-turn-off-early', await click(h, '[data-t="ai-claude-toggle"]') && await settle(() => exists('[data-t="ai-claude-off-confirm"]'))
          && await q<boolean>(`document.activeElement?.dataset.t === 'ai-claude-off-keep'`) && await click(h, '[data-t="ai-claude-off-yes"]') && (await sleep(200), true) && (await cli()).enabled && (await exists('[data-t="ai-claude-off-confirm"]')));
        check('SET-claude-cli-turn-off', await clickArmed(h, '[data-t="ai-claude-off-yes"]')
          && await settle(async () => (await switchOn()) === 'false' && !(await exists('[data-t="ai-claude-path"]'))) && !(await cli()).enabled && (await cli()).consentAt === null && (await secState()) === 'off'
          && !(await exists('[data-t="ai-claude-state"]')) && !(await aiGet()).providers.some(p => p.kind === 'claude-cli'));

        // ---- SET-claude-cli-flag-off: a view that says the build does not carry it draws no section; the real view brings it back ----
        const real = await aiGet();
        const sendView = (v: AiSettingsView): Promise<boolean> => { wc().send('host:event', 'ai.changed', v); return Promise.resolve(true); };
        check('SET-claude-cli-flag-off', await sendView({ ...real, claudeCli: { available: false, enabled: false, consentAt: null } }) && await settle(async () => !(await exists(SEC)))
          && !(await exists('[data-t="ai-claude-toggle"]')) && !(await exists('[data-t="ai-claude-intro"]')) && (await exists('[data-t="ai-providers"]')) && (await exists('[data-t="ai-plugins"]')));
        check('SET-claude-cli-flag-back', await sendView(real) && await settle(() => exists(SEC)) && (await secState()) === 'off');
      }

      // ---- the page is put back: no provider, no key ----
      for (const p of (await aiGet()).providers) await q(`window.evecyno.call('ai.provider.remove', { id: ${J(p.id)} })`);
      check('SET-ai-no-key-in-secrets-left', ![...secrets.keys()].some(k => k.startsWith('ai:')));
      await fakeAi.close();
      check('SET-ai-no-key-in-page', await noKeyInPage());
      await click(h, '.snav .si[data-page="characters"]');
      await settle(async () => (await route()) === 'settings:characters');
    }

    // ---- UI-set-open-in-settings: the overview's card points here ---------------------------------------------------------------------------------
    for (const g of h.charactersModel.view().groups) h.charactersModel.collapse(g.id, 'overview', false);
    await click(h, '.rail .ri.host[title="Characters"]');
    check('UI-set-card-route', await settle(async () => (await route()) === 'characters') && await settle(async () => (await count('.orow[data-id]')) === 7), `${await route()} ${await count('.orow[data-id]')}`);
    check('UI-set-card-link', await click(h, `.orow[data-id="${CID(1)}"]`) && await until(5_000, () => exists('.hcard')) && J(await texts('.hcard .btn')).includes('Open in Settings'),
      await q<string>(`[...document.querySelectorAll('.hcard')].map(c => c.className + ':' + c.textContent.slice(0, 60)).join('|')`));
    check('UI-set-card-opens', await q<boolean>(`(() => { const b = [...document.querySelectorAll('.hcard .btn')].find(x => x.textContent.trim() === 'Open in Settings'); if (!b || b.hidden) return false; b.click(); return true; })()`)
      && await settle(async () => (await route()) === 'settings:characters') && !(await exists('.hcard')));

    // ---- UI-scrollers: every host scroller carries .scroll (the stable gutter), none an inline overflow-y -----------------------------------------------------------
    {
      const scroller = (sel: string, via = '') => q<{ found: boolean; cls: boolean; gutter: string; inline: string }>(`(() => { const e = document.querySelector(${J(sel)})${via}; if (!e) return { found: false, cls: false, gutter: '', inline: '' };
        return { found: true, cls: e.classList.contains('scroll'), gutter: getComputedStyle(e).scrollbarGutter, inline: e.style.overflowY }; })()`);
      const okScroller = (r: { found: boolean; cls: boolean; gutter: string; inline: string }) => r.found && r.cls && r.gutter === 'stable' && r.inline === '';
      const sp = await scroller('.spage');
      check('UI-scrollers-spage', okScroller(sp), J(sp));
      await click(h, '.rail .ri.host[title="Characters"]');
      await settle(async () => (await route()) === 'characters' && (await count('.orow[data-id]')) > 0);
      const ob = await scroller('.main .orow[data-id]', `?.closest('.scroll')`);
      check('UI-scrollers-overview', okScroller(ob) && await q<boolean>(`getComputedStyle(document.querySelector('.main .orow[data-id]').closest('.scroll')).overflowX === 'hidden'`), J(ob));
      check('UI-scrollers-npanel-open', await click(h, '.top .ib[title="Notifications"]') && await until(5_000, () => exists('.npanel')));
      const np = await scroller('.npanel');
      check('UI-scrollers-npanel', okScroller(np) && await q<boolean>(`parseFloat(document.querySelector('.npanel').style.maxHeight) > 0 && document.querySelector('.npanel').getBoundingClientRect().bottom <= window.innerHeight`), J(np));
      await q(`document.querySelector('.main').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 })); true`);
      await until(3_000, async () => !(await exists('.npanel')));
      await click(h, '.rail .ri.host[title="Settings"]');
      await settle(async () => (await route()) === 'settings:characters');
    }

    // ---- The corporation data line, its popup, Turn on and the dialog's Adds note (testmode-characters.ts) -----------------
    await sizeTo(1280, 'g3');
    await optionalLineChecks({ h, fake, check, q, click: sel => click(h, sel), route, cid: CID, fixture: path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ui') });
    await m4LineChecks({ h, fake, check, q, click: sel => click(h, sel), route, cid: CID, fixture: path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ui') });

    // ---- the bundle choice is put back (the profile outlives the run) --------------------------------------------------------------------------------------
    await h.vault.setBundle('standard');
    check('UI-no-name-in-console', leaks().length === 0, leaks().join(' | '));

    async function sleepUntil(f: () => boolean): Promise<boolean> { return until(8_000, () => Promise.resolve(f())); }
  } catch (e) { check('UI-settings-run', false, String((e as Error)?.stack ?? e).slice(0, 400)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}
