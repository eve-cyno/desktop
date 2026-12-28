// --test=ui-onboarding (test builds only): the first-run wizard  driven through the main window's page. The product starts
// with the wizard on (it is off in every other mode), a scripted empty vault, the real permission prompter and two temp copies of fixtures ui and ui2.
// Nothing here prints a pilot's name; the browser is the stub `openExternal`; no real sign-in round.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { FakeCynod } from './hostapi/fakecynod';
import esiScopes from './schemas/esi-scopes.json';
import { installNameGuard } from './nameguard';
import { OnboardingStore } from './onboarding';
import { scopeLabel } from './permtext';
import { scriptBeginAdd } from './testmode-characters';
import type { ProductHandle, StartProduct } from './testmode-tray';
import { copyPlugin, done } from './testmodes';
import { slabJs } from './testmode-textsize-layout';
import { FIXTURE, FIXTURE2, booted, clearWindowSpots, loaded, page, pageG, reporter, until } from './testmode-ui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const SLAB_SCOPED = slabJs('.scrim .dlg'); // the Text size slab and its note inside the wizard's dialog only (a Settings slab under the scrim is not its)

export async function runUiOnboardingTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const leaks = installNameGuard();
  const timer = setTimeout(() => done(false, 'timeout'), 240_000);
  try {
    clearWindowSpots();
    const file = path.join(app.getPath('userData'), 'onboarding.json');
    fs.rmSync(file, { force: true }); // a fresh profile
    fs.rmSync(path.join(app.getPath('userData'), 'appearance.json'), { force: true }); // at the default text size (the first step reads it; a later mode or run may have left a size)
    fs.rmSync(path.join(app.getPath('userData'), 'vault-settings.json'), { force: true }); // with the default bundle (an earlier run may have left all-read)
    const std = esiScopes.standard as string[];
    const fake = new FakeCynod();
    fake.vaultFull = [];
    fake.vaultStatus = { available: false, reason: 'probing' }; // cynod usually still probes the keychain when the host decides; the test settles it
    scriptBeginAdd(fake);
    const run = Date.now().toString(36);
    const id1 = `dev.evecyno.test.obone${run}`, id2 = `dev.evecyno.test.obtwo${run}`;
    const dir1 = copyPlugin(FIXTURE, id1), dir2 = copyPlugin(FIXTURE2, id2);
    const WP = 'esi-ui.write_waypoint.v1', SEARCH = 'esi-search.search_structures.v1';
    for (const [dir, name, esi] of [[dir1, 'Fixture One', WP], [dir2, 'Fixture Two', SEARCH]] as const) { // names of their own: the test profile may hold other plugins' grants
      const f = path.join(dir, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      m.name = name;
      if (name === 'Fixture Two') m.background = true; // the summary says it, as the permission prompt later does
      m.permissions = { ...(m.permissions as Record<string, unknown>), characters: 'all', esi: [esi] }; // Both ask for characters and an ESI scope of their own
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
    }
    const opened: string[] = [];
    let chars: { id: number; name: string }[] = []; // the vault's characters the picker lists (a test build reads them from here)
    const h = await start({
      hidden: true, dirs: [path.dirname(dir1), path.dirname(dir2)], vaultCall: (m, p) => fake.call(m, p), openExternal: async u => { opened.push(u); }, characters: () => chars, onboarding: true,
    });
    const J = JSON.stringify;
    const q = <T>(js: string) => page<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const hdr = () => text1('.scrim .dlg-h .r');
    const h2 = () => text1('.scrim .dlg h2');
    const bars = () => q<string>(`(() => { const s = [...document.querySelectorAll('.scrim .dlg .steps i')]; return s.filter(i => i.classList.contains('on')).length + '/' + s.length; })()`);
    const btns = () => texts('.scrim .dlg-f .btn');
    const dlgBtn = (label: string) => q<boolean>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const stepIs = (n: number) => until(8_000, async () => (await hdr()).endsWith(`step ${n} of 5`) && (await bars()) === `${n}/5`);
    const FIRST_H2 = 'Text size'; // the first step; Welcome is step 2 since the Text size step 
    // The counter of a first-run screen: "step n of 5" in the setup title bar, five bars of which the first n are lit, and the bars laid out in five columns.
    const counterOf = () => q<{ title: string; hdr: string; bars: string; cols: number }>(`(() => { const s = [...document.querySelectorAll('.scrim .dlg .steps i')]; const el = document.querySelector('.scrim .dlg .steps');
      return { title: document.querySelector('.scrim .dlg-h')?.textContent ?? '', hdr: document.querySelector('.scrim .dlg-h .r')?.textContent.trim() ?? '', bars: s.filter(i => i.classList.contains('on')).length + '/' + s.length,
        cols: el ? getComputedStyle(el).gridTemplateColumns.split(' ').length : 0 }; })()`);
    const counterOk = (n: number, c: { title: string; hdr: string; bars: string; cols: number }): boolean =>
      c.title.startsWith('Set up EVE-Cyno') && c.hdr === `EVE-Cyno host \u00b7 step ${n} of 5` && c.bars === `${n}/5` && c.cols === 5;
    const counters = async (n: number): Promise<boolean> => counterOk(n, await counterOf());
    const wizardUp = () => exists('.scrim.below > .dlg');
    const wizardGone = () => until(8_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main'));
    const reload = async (): Promise<boolean> => {
      h.mainWindow.hostView()!.webContents.reload();
      await sleep(300);
      return await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h));
    };
    const reopen = async (): Promise<void> => { fake.vaultFull = []; await h.vault.init(); h.onboarding.reopen(); await reload(); };
    const fileDone = (): boolean => { try { return J(JSON.parse(fs.readFileSync(file, 'utf8'))) === '{"version":1,"done":true}'; } catch { return false; } };

    // UI-ob-hidden-start: a start with no window (the tray) holds a plugin's prompt; opening the main window shows the wizard first, the prompt after
    void h.host.registry.activate(id1).catch(() => {});
    check('UI-ob-hidden-start-holds', await until(10_000, () => Promise.resolve(h.prompts.has(id1))) && h.prompts.current() === null && !h.main()?.isVisible());
    await h.openMain();
    check('UI-load', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)));
    // UI-ob-add-during-wait (n1, m3): the add wizard opened while the host still waits for the keychain probe closes before the setup wizard rises
    h.server.emit('wizard.open', { mode: 'add' }, 'main');
    check('UI-ob-add-during-wait-opens', await until(8_000, () => exists('.scrim.below > .dlg')) && (await h2()) === 'Sign in');
    fake.vaultStatus = { available: true };
    await sleep(11_000); // longer than the shell's own retries (25 x 400 ms) would wait
    check('UI-ob-add-during-wait-single', (await count('.scrim')) === 1 && (await h2()) === 'Sign in' && h.prompts.current() === null);
    check('UI-ob-add-during-wait-then-setup', await dlgBtn('Cancel') && await until(8_000, async () => (await h2()) === FIRST_H2) && (await count('.scrim')) === 1);
    // UI-ob-shows-once: a fresh profile opens the wizard at the start; step 1 is the text size, step 2 the welcome
    check('UI-ob-shows-once-opens', await until(10_000, wizardUp) && await stepIs(1) && (await h2()) === FIRST_H2 && !fs.existsSync(file) && h.layer.isRaised('main'));
    check('UI-ob-counters-1', await counters(1), J(await counterOf()));
    check('UI-ob-textsize-step: the first screen has the board\'s footer and five segments', J(await btns()) === J(['Skip setup', 'Continue']) && (await count('.scrim .dlg .seg2 [data-ts-set]')) === 5 && (await text1('.scrim .dlg-h')).startsWith('Set up EVE-Cyno'));
    check('UI-ob-welcome-step: Continue on the text size opens Welcome as step 2 of 5', await dlgBtn('Continue') && await stepIs(2) && (await h2()) === 'Welcome to EVE-Cyno');
    check('UI-ob-counters-2', await counters(2), J(await counterOf()));
    // UI-ob-welcome-24: the welcome step carries the sign-in sentence (#24)
    const welcome = await text1('.scrim .dlg-b');
    check('UI-ob-welcome-legal: the Welcome card carries the FC disclaimer once, as p.legal, the last block of its body', welcome.split('EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.').length === 2 && await q<boolean>(`document.querySelectorAll('.scrim .dlg-b > p.legal').length === 1 && document.querySelector('.scrim .dlg-b').lastElementChild.matches('p.legal')`));
    check('UI-ob-welcome-24', welcome.includes('Sign-in always happens in your browser, on the EVE login page. EVE-Cyno never asks for your password.') && J(await btns()) === J(['Skip setup', 'Back', 'Continue'])
      && (await text1('.scrim .dlg-h')).startsWith('Set up EVE-Cyno'), welcome.slice(0, 80));
    check('UI-ob-focus-primary', await q<boolean>(`document.activeElement?.textContent.trim() === 'Continue'`));
    // UI-ob-prompts-wait: the plugin that asked in the hidden start still waits while the wizard is open
    check('UI-ob-prompts-wait-holds', await until(10_000, () => Promise.resolve(h.prompts.has(id1))) && h.prompts.current() === null);
    await sleep(600);
    check('UI-ob-prompts-wait-still', h.prompts.current() === null && h.prompts.has(id1) && (await stepIs(2)));

    // step 3: plugins to start with
    check('UI-ob-plugins-step', await dlgBtn('Continue') && await stepIs(3) && (await h2()) === 'Plugins to start with' && J(await btns()) === J(['Skip setup', 'Back', 'Continue']));
    check('UI-ob-counters-3', await counters(3), J(await counterOf()));
    const rows = await q<{ name: string; sub: string; sum: string; cls: string; dot: boolean; on: boolean }[]>(`[...document.querySelectorAll('.scrim .dlg .slab .hr')].map(r => ({
      name: r.querySelector('.gr b')?.textContent ?? '', sub: r.querySelector('.sub')?.textContent ?? '', sum: r.querySelector('.sum')?.textContent ?? '', cls: r.className, dot: !!r.querySelector('.pd'),
      on: r.querySelector('.tog')?.classList.contains('on') === true }))`);
    const m1 = h.host.registry.manifestOf(id1)!, m2 = h.host.registry.manifestOf(id2)!;
    const r1 = rows.find(r => r.name === m1.name), r2 = rows.find(r => r.name === m2.name);
    check('UI-ob-plugins-lists-every-plugin', rows.length === 2 && !!r1 && !!r2 && r1.sub === m1.description && r2.sub === (m2.description ?? '') && r1.dot && r2.dot && r1.on && r2.on && /^hr c-/.test(r1.cls), J(rows));
    check('UI-ob-plugins-summary', !!r1 && r1.sum.startsWith('Asks for') && r1.sum.includes('Show notifications') && !!r2 && r2.sum.startsWith('Asks for') && /Asks for\s*\S/.test(r2.sum), J([r1?.sum, r2?.sum]));
    // 2026-11-10: a plugin whose only items are optional says "Nothing required"; "Asks for Nothing" stays for a plugin with no items at all (rows drawn by the wizard's own rowOf)
    const none = await q<string[][]>(`(async () => { const m = await import('./js/onboarding.js');
      const row = p => [...m.rowOf({ id: 'x', name: 'X', colorClass: 'c-intel', description: '', on: true, ...p }).querySelector('.sum').children].map(e => e.textContent);
      return [row({ summary: '', optionalOnly: true }), row({ summary: '' }), row({ summary: 'Characters' })]; })()`);
    check('UI-ob-plugins-nothing-required: an optional-only plugin reads "Nothing required"; one with no items at all keeps "Asks for" + "Nothing"; one with items names them',
      J(none) === J([['Nothing required'], ['Asks for', 'Nothing'], ['Asks for', 'Characters']]), J(none));
    check('UI-ob-plugins-background: a plugin that keeps running with its view closed says so in its summary, one that does not is silent', !!r1 && !!r2 && r2.sum.includes('Keep running when its view is closed') && !r1.sum.includes('Keep running'), J([r1?.sum, r2?.sum]));
    check('UI-ob-plugins-nothing', rows.every(r => !/No permissions/.test(r.sum)) && await q<boolean>(`(() => { const s = document.querySelector('.scrim .dlg .slab .hr .sum span:not(.sl)'); return !!s && s.textContent.length > 0; })()`));
    check('UI-ob-plugins-note', (await text1('.scrim .dlg-b')).includes('You can change this later in Settings > Plugins.'));
    // switching one off disables it (home.list shows it disabled)
    check('UI-ob-plugins-off', await q<boolean>(`(() => { const r = [...document.querySelectorAll('.scrim .dlg .slab .hr')].find(x => x.querySelector('.gr b').textContent === ${J(m2.name)}); r.querySelector('.tog').click(); return true; })()`)
      && await until(8_000, async () => (await q<{ id: string; state: string }[]>(`(async () => { const b = await import('./js/bridge.js'); return await b.call('home.list', {}); })()`)).find(i => i.id === id2)?.state === 'disabled')
      && h.host.registry.state(id2) === 'disabled' && (await q<boolean>(`!document.querySelector('.scrim .dlg .slab .hr:nth-of-type(2) .tog')?.classList.contains('on')`)));
    // Switching one on is plugin.enable's effect (a standing grant starts it with no prompt), so a page call without a user activation is refused; off (above) needs none
    const setOn = (gesture: boolean): Promise<string> => {
      const js = `window.evecyno.call('onboarding.setPlugin', { id: ${J(id2)}, on: true }).then(() => 'ok', e => String(e?.code ?? e))`;
      return gesture ? pageG<string>(h, js) : page<string>(h, js);
    };
    check('UI-ob-plugins-on-needs-gesture', (await setOn(false)) === 'not_permitted' && await sleep(300).then(() => h.host.registry.state(id2) === 'disabled'), h.host.registry.state(id2));
    check('UI-ob-plugins-back-keeps', await dlgBtn('Back') && await stepIs(2) && await dlgBtn('Continue') && await stepIs(3) && (await texts('.scrim .dlg .slab .hr .tog')).length === 2
      && (await count('.scrim .dlg .slab .hr .tog.on')) === 1);

    // The list scrolls inside the dialog, so the footer stays inside the window at 1280x720 and at the 960x600 minimum
    {
      const win = h.main()!;
      const before = win.getSize();
      for (const [w, hh] of [[1280, 720], [960, 600]] as const) {
        win.setSize(w, hh);
        await sleep(400);
        await dlgBtn('Back'); await stepIs(2); await dlgBtn('Continue'); await stepIs(3);
        await q<boolean>(`(() => { const s = document.querySelector('.scrim .dlg .slab'); const r = s.querySelector('.hr'); for (let i = 0; i < 7; i++) s.append(r.cloneNode(true)); window.dispatchEvent(new Event('resize')); return true; })()`); // seven more rows (display only); the resize refits the list
        await sleep(200);
        const r = await q<{ fb: number; ft: number; ih: number; sc: boolean; n: number }>(`(() => { const f = [...document.querySelectorAll('.scrim .dlg-f .btn')].map(b => b.getBoundingClientRect()); const s = document.querySelector('.scrim .dlg .slab'); return { fb: Math.max(...f.map(x => x.bottom)), ft: Math.min(...f.map(x => x.top)), ih: window.innerHeight, sc: s.scrollHeight > s.clientHeight, n: s.querySelectorAll('.hr').length }; })()`);
        check(`UI-ob-plugins-footer-${w}x${hh}`, r.n >= 9 && r.fb <= r.ih && r.ft >= 0 && r.sc, J(r));
      }
      win.setSize(before[0], before[1]);
      await sleep(300);
      await dlgBtn('Back'); await stepIs(2); await dlgBtn('Continue'); await stepIs(3);
    }

    // step 4: how much ESI access
    check('UI-ob-bundle-step', await dlgBtn('Continue') && await stepIs(4) && (await h2()) === 'How much ESI access?');
    check('UI-ob-counters-4', await counters(4), J(await counterOf()));
    const opts = await q<{ title: string; tag: string; d: string; on: boolean; pressed: string }[]>(`[...document.querySelectorAll('.scrim .dlg .opt')].map(o => ({ title: o.querySelector('b')?.textContent ?? '', tag: o.querySelector('.tag')?.textContent ?? '', d: o.querySelector('.d')?.textContent ?? '', on: o.classList.contains('on'), pressed: o.getAttribute('aria-pressed') ?? '' }))`);
    // three options since since 2026-11-07; the note says what step 2's plugins add to the sign-in
    check('UI-ob-bundle-copy', opts.length === 3
      && opts[0].title === 'Only what EVE-Cyno and your plugins need' && opts[0].tag === 'Default' && opts[0].on && opts[0].pressed === 'true'
      && opts[0].d === "Fewer permissions on each character's token. When a later plugin needs more, each character it uses signs in again: one browser round per character."
      && opts[1].title === 'All read-only access now' && !opts[1].on && opts[1].tag === ''
      && opts[1].d === 'One sign-in per character, and later plugins that only read never ask again. The token can read more (wallet, assets, contacts, mail, ...); it stays in your keychain on this computer.'
      && opts[2].title === 'Everything, including in-game actions' && !opts[2].on && opts[2].pressed === 'false' && opts[2].tag === ''
      && opts[2].d === 'All read-only access, and it also lets EVE-Cyno act in the game: set a waypoint, open a window, save a fit (the fit permission can also delete saved fits). The fewest sign-ins later. Every plugin still needs your permission for it, and each waypoint needs your click.'
      && (await text1('.scrim .dlg .lead')) === "What each character's sign-in lets EVE-Cyno read and do. Change this later in Settings > Characters."
      && (await text1('.scrim .dlg .note')) === 'Plugins still see only what you allow each of them. With Map or Intel on, the sign-in also asks to set waypoints; a plugin still needs your permission to use it, and each waypoint needs your click.', J(opts));
    check('UI-ob-bundle-default', h.vault.bundle() === 'standard');
    // Step 4 is taller than a 960x600 window; its body scrolls inside the dialog, so the footer stays in the window (like step 3's list)
    {
      const win = h.main()!;
      const before = win.getSize();
      for (const [w, hh] of [[1280, 720], [960, 600]] as const) {
        win.setSize(w, hh);
        await sleep(500);
        const r = await q<{ fb: number; ft: number; ih: number; sc: boolean }>(`(() => { const f = [...document.querySelectorAll('.scrim .dlg-f .btn')].map(b => b.getBoundingClientRect()); const s = document.querySelector('.scrim .dlg .dlg-b'); return { fb: Math.max(...f.map(x => x.bottom)), ft: Math.min(...f.map(x => x.top)), ih: window.innerHeight, sc: s.scrollHeight > s.clientHeight }; })()`);
        check(`UI-ob-bundle-footer-${w}x${hh}`, r.fb <= r.ih && r.ft >= 0 && (w > 960 || r.sc), J(r));
      }
      win.setSize(before[0], before[1]);
      await sleep(300);
    }
    // choosing "All read-only access now" calls vault.setBundle on Continue
    check('UI-ob-bundle-all-read', await q<boolean>(`(document.querySelectorAll('.scrim .dlg .opt')[1].click(), true)`) && await until(3_000, async () => (await count('.scrim .dlg .opt.on')) === 1 && (await text1('.scrim .dlg .opt.on b')) === 'All read-only access now')
      && h.vault.bundle() === 'standard' && await dlgBtn('Continue') && await until(8_000, () => Promise.resolve(h.vault.bundle() === 'allRead')));

    // step 5: add characters
    check('UI-ob-characters-step', await stepIs(5) && (await h2()) === 'Add your characters' && J(await btns()) === J(['Add later', 'Back', 'Sign in']) && (await text1('.scrim .dlg-h')).startsWith('Set up EVE-Cyno'));
    check('UI-ob-counters-5', await counters(5), J(await counterOf()));
    check('UI-ob-counters-probe-negative: the probe flags a wrong number, the old four-step counters, a missing bar and a bare title',
      !counterOk(5, { title: 'Set up EVE-Cyno', hdr: 'EVE-Cyno host \u00b7 step 4 of 4', bars: '4/4', cols: 4 }) && !counterOk(3, { title: 'Set up EVE-Cyno', hdr: 'EVE-Cyno host \u00b7 step 3 of 4', bars: '3/4', cols: 4 })
      && !counterOk(2, { title: 'Set up EVE-Cyno', hdr: 'EVE-Cyno host \u00b7 step 2 of 5', bars: '2/4', cols: 5 }) && !counterOk(2, { title: 'Add characters', hdr: 'EVE-Cyno host \u00b7 step 2 of 5', bars: '2/5', cols: 5 })
      && counterOk(2, { title: 'Set up EVE-Cyno', hdr: 'EVE-Cyno host \u00b7 step 2 of 5', bars: '2/5', cols: 5 }));
    check('UI-ob-characters-scopes', await until(5_000, async () => (await text1('.scrim .dlg .req .d')).length > 40 && !(await exists('.scrim .dlg .req .m'))), await text1('.scrim .dlg .req .d'));
    check('UI-ob-characters-lead', (await text1('.scrim .dlg .lead')) === 'One sign-in per character. You can add more after this one.', await text1('.scrim .dlg .lead'));
    check('UI-ob-characters-heading', (await text1('.scrim .dlg .req b')) === 'What EVE-Cyno asks for');
    check('UI-ob-characters-scopes-summary', await until(5_000, async () => /^Every read permission \(\d+\)\.( Only when you click: [^.]+\.)?$/.test(await text1('.scrim .dlg .req .d'))) && !/esi/i.test(await text1('.scrim .dlg .req .d')), await text1('.scrim .dlg .req .d'));
    // the examples of a long read list: the familiar ones in a fixed order, as named in the list; else the first labels
    // round 6: the scope line is one sentence, only its first label keeps its capital
    check('UI-ob-characters-scopeline-lower', await q<boolean>(`import('./js/wizard.js').then(m => m.scopeLine(['Read your skills', 'Read your wallet', 'Set autopilot waypoint']) === 'Read your skills, read your wallet, set autopilot waypoint.')`));
    check('UI-ob-characters-examples', await q<boolean>(`import('./js/wizard.js').then(m => m.examples(['Read your wallet', 'Read your skills', 'Read your skill queue', 'Read your current ship', 'Read your location', 'Read your mail']) === 'location, ship, skills, wallet' && m.examples(['Read your mail', 'Read your fleet', 'Read your contacts', 'Read your notes']) === 'mail, fleet, contacts' && m.examples(['Read your wallet', 'Read your mail']) === 'wallet')`));
    check('UI-ob-characters-back', await dlgBtn('Back') && await stepIs(4) && (await text1('.scrim .dlg .opt.on b')) === 'All read-only access now' && await dlgBtn('Continue') && await stepIs(5));
    // The sign-in of step 5 asks the scope of the plugin kept in step 3 (Fixture One), not that of the one switched off (Fixture Two)
    check('UI-ob-characters-scopes-plugins', h.vault.addScopeIds().includes(WP) && !h.vault.addScopeIds().includes(SEARCH)
      && (await text1('.scrim .dlg .req .d')).includes(scopeLabel(WP).toLowerCase()), J(h.vault.addScopeIds())); // the actions follow "Only when you click:" in lower case
    const w0 = fake.waits().length, o0 = opened.length;
    check('UI-ob-characters-round', await dlgBtn('Sign in') && await until(8_000, () => Promise.resolve(fake.waits().length === w0 + 1 && h.rounds.currentView()?.kind === 'add')) && opened.length === o0 + 1
      && await until(5_000, async () => (await h2()) === 'Waiting for the browser'));
    check('UI-ob-counters-5-waiting', await counters(5), J(await counterOf()));
    check('UI-ob-characters-wait-header', (await hdr()) === 'EVE-Cyno host · step 5 of 5' && (await bars()) === '5/5' && (await text1('.scrim .dlg-h')).startsWith('Set up EVE-Cyno'), await hdr()); // One count through the whole sign-in phase
    fake.vaultFull = [{ id: 90_000_001, name: 'Pilot One', scopes: (fake.calls.filter(c => c.method === 'vault.beginAdd').at(-1)!.params as { scopes: string[] }).scopes, addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' }];
    fake.finishWait(fake.waits()[0], { character: { id: 90_000_001 } });
    check('UI-ob-characters-result', await until(8_000, async () => (await h2()) === 'Result' && (await text1('.scrim .dlg .lead')) === '1 added.') && J(await btns()) === J(['Add another character', 'Done']));
    check('UI-ob-counters-5-result', await counters(5), J(await counterOf()));
    check('UI-ob-characters-result-header', (await hdr()) === 'EVE-Cyno host · step 5 of 5' && (await bars()) === '5/5' && (await text1('.scrim .dlg-h')).startsWith('Set up EVE-Cyno'), await hdr());
    check('UI-ob-prompts-wait-until-done', h.prompts.current() === null && !fileDone());
    // Done closes everything, writes the file and lets the waiting prompt come
    // Motion at Full: the wizard leaves by the 120 ms fade; the queued prompt rises on top of it at once, takes the focus, and is armed 500 ms after its own draw.
    h.appearance.setTestDefault(null);
    try {
      h.appearance.set({ motion: 'full' });
      await until(2_000, () => q<boolean>(`document.documentElement.getAttribute('data-motion') === 'full'`));
      check('UI-ob-done', await dlgBtn('Done') && await until(8_000, () => Promise.resolve(fileDone())) && h.onboarding.done());
      {
        // The prompt's own dialog is the one that is not leaving; the fading wizard may still be beside it.
        const upP = await until(10_000, () => Promise.resolve(h.prompts.current()?.pluginId === id1)) && await until(8_000, () => exists('.scrim:not(.mo-leave) .dlg'));
        const cur0 = h.prompts.current();
        const focusIn = await q<boolean>(`!!document.activeElement && !!document.activeElement.closest('.scrim .dlg') && !document.activeElement.closest('.scrim.mo-leave')`);
        // One page script reads the arm and presses, and presses only with 50 ms or more of the window left; then 150 ms for a gate that let the press through to answer.
        const { arm, pressed } = await q<{ arm: number; pressed: boolean }>(`(() => { const arm = Number(document.body.dataset.promptArmed ?? 0) - performance.now(); if (arm < 50) return { arm, pressed: false };
          document.querySelectorAll('.scrim:not(.mo-leave) .dlg-f .btn').forEach(b => b.click()); return { arm, pressed: true }; })()`); // inside the arm window: counts for nothing
        await sleep(150);
        const early = h.prompts.current()?.id === (cur0?.id ?? '');
        check('UI-mo-m5-onboarding-prompt-full', upP && !!cur0 && arm >= 50 && arm <= 500 && pressed && focusIn && early, J([upP, !!cur0, arm, pressed, focusIn, early]));
      }
    } finally {
      h.appearance.set({ motion: null });
      h.appearance.setTestDefault('off');
    }
    await until(3_000, async () => !(await exists('.scrim.mo-leave')));
    check('UI-ob-prompts-wait-after', await until(10_000, () => Promise.resolve(h.prompts.current()?.pluginId === id1)) && await until(8_000, () => exists('.scrim .dlg')) && (await text1('.scrim .dlg-h')).startsWith('Permission request'));
    check('UI-ob-planned-gone-after-close', !h.vault.addScopeIds().includes(WP)); // closed wizard: no plugin's scopes are planned any more, only grants count
    const cur = h.prompts.current();
    if (cur) h.prompts.answer(cur.id, { decision: 'allow' });
    // The character already holds the plugin's scope, so the grant queues no re-authorisation
    check('UI-ob-no-reauth-after-allow', await until(8_000, () => Promise.resolve(h.host.grants.get(id1)?.granted.esi.includes(WP) === true))
      && (await h.vault.ensureScopes(), true) && h.vault.queue().length === 0 && h.vault.reauthCount() === 0 && h.vault.characters().every(c => c.missing.length === 0)
      && !h.status.rows().some(r => r.id === 'vault.reauth') && h.vault.lastCause() === null, J([h.vault.queue().length, h.vault.characters().map(c => c.missing)]));
    check('UI-ob-closed-clean', await until(8_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main')) && h.rounds.currentView() === null);
    // Once the wizard is closed, onboarding.setPlugin turns nothing on, even with a gesture: Home's switch (plugin.enable) does that
    check('UI-ob-plugins-on-after-done', (await setOn(true)) === 'not_permitted' && await sleep(300).then(() => h.host.registry.state(id2) === 'disabled'), h.host.registry.state(id2));
    // a restart does not show it again (the file; the page asks again when it reloads)
    check('UI-ob-restart-store', new OnboardingStore(file).shouldShow(false) === false);
    check('UI-ob-restart-page', await reload() && await sleep(1_200).then(() => true) && !(await exists('.scrim')));

    // UI-ob-skip: "Skip setup" ("Add later" on step 5) marks it done and opens nothing else
    for (const step of [1, 2, 3, 4, 5]) {
      h.vault.setBundle('standard').catch(() => {});
      await reopen();
      let ok = await until(10_000, wizardUp) && await stepIs(1) && !fileDone();
      for (let s = 1; s < step && ok; s++) ok = await dlgBtn('Continue') && await stepIs(s + 1);
      const waits = fake.waits().length, op = opened.length;
      const skipLabel = step === 5 ? 'Add later' : 'Skip setup';
      ok = ok && (await btns())[0] === skipLabel && await dlgBtn(skipLabel);
      ok = ok && await until(8_000, () => Promise.resolve(fileDone())) && await wizardGone();
      await sleep(400);
      check(`UI-ob-skip-step-${step}`, ok && fake.waits().length === waits && opened.length === op && h.rounds.currentView() === null && h.onboarding.done() && !(await exists('.scrim')) && !h.overview.isOpen(),
        J({ ok, waits: fake.waits().length, op: opened.length, round: h.rounds.currentView() !== null }));
      const c = h.prompts.current();
      if (c) h.prompts.answer(c.id, { decision: 'deny' });
      await until(5_000, async () => !(await exists('.scrim')));
      if (step === 5) { // No reload; the add wizard still opens (the skip cleared its state)
        h.server.emit('wizard.open', { mode: 'add' }, 'main');
        const up = await until(8_000, async () => (await exists('.scrim.below > .dlg')) && h.layer.isRaised('main'));
        const hd = up ? await h2() : '';
        check('UI-ob-skip-5-add-still-opens', up && hd.length > 0 && (await dlgBtn('Cancel')) && await until(8_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main')), hd);
        check('UI-ob-skip-5-round-still-opens', await q<boolean>(`(async () => { const b = await import('./js/bridge.js'); return typeof b.call === 'function'; })()`)
          && await (async () => { const before = fake.waits().length; h.server.emit('wizard.open', { mode: 'add' }, 'main'); await until(8_000, () => exists('.scrim.below > .dlg')); const ok = await until(3_000, async () => (await h2()) === 'Sign in'); await dlgBtn('Sign in'); const r = await until(8_000, async () => fake.waits().length === before + 1 && (await h2()) === 'Waiting for the browser'); await dlgBtn('Cancel'); await until(8_000, async () => !(await exists('.scrim'))); return ok && r; })());
      }
    }
    // UI-ob-add-of-3: the add wizard outside the first run keeps its own "step N of 3"
    {
      h.server.emit('wizard.open', { mode: 'add' }, 'main');
      const up = await until(8_000, async () => (await exists('.scrim.below > .dlg')) && (await h2()) === 'Sign in');
      const c1 = await counterOf();
      const before = fake.waits().length;
      await dlgBtn('Sign in');
      const wait = await until(8_000, async () => fake.waits().length === before + 1 && (await h2()) === 'Waiting for the browser');
      const c2 = await counterOf();
      check('UI-ob-add-of-3', up && c1.hdr === 'EVE-Cyno host \u00b7 step 1 of 3' && c1.bars === '1/3' && c1.title.startsWith('Add characters') && wait && c2.hdr === 'EVE-Cyno host \u00b7 step 2 of 3' && c2.bars === '2/3' && c2.title.startsWith('Add characters'), J([c1, c2]));
      await dlgBtn('Cancel');
      await until(8_000, async () => !(await exists('.scrim')));
    }
    // UI-ob-back-chain: Back from the sign-in step walks 5 -> 1 (the text size is the first screen and has no Back), Continue walks it forward again
    {
      await reopen();
      let ok = await until(10_000, wizardUp) && await stepIs(1);
      const hs: string[] = [await h2()];
      for (const s of [2, 3, 4, 5]) { ok = ok && await dlgBtn('Continue') && await stepIs(s); hs.push(await h2()); }
      const back: string[] = [];
      for (const s of [4, 3, 2, 1]) { ok = ok && await dlgBtn('Back') && await stepIs(s) && await counters(s); back.push(await h2()); }
      const WANT = ['Text size', 'Welcome to EVE-Cyno', 'Plugins to start with', 'How much ESI access?', 'Add your characters'];
      check('UI-ob-back-chain', ok && J(hs) === J(WANT) && J(back) === J([...WANT].reverse().slice(1)) && !(await btns()).includes('Back'), J([hs, back]));
      await dlgBtn('Skip setup');
      await wizardGone();
      const c = h.prompts.current();
      if (c) h.prompts.answer(c.id, { decision: 'deny' });
    }
    // UI-ob-counters-5-error: the sign-in fails in the first run (keychain locked): the error screen keeps the setup header and count, not the add wizard's "step 1 of 3"
    {
      await reopen();
      let ok = await until(10_000, wizardUp);
      for (const s of [2, 3, 4, 5]) ok = ok && await dlgBtn('Continue') && await stepIs(s);
      const begin = fake.beginAdd;
      fake.beginAdd = () => { throw Object.assign(new Error('x'), { code: 'keychain_unavailable' }); };
      ok = ok && await dlgBtn('Sign in') && await until(8_000, async () => (await h2()) === 'Your keychain is locked');
      const c = await counterOf();
      fake.beginAdd = begin;
      check('UI-ob-counters-5-error', ok && counterOk(5, c), J(c));
      await dlgBtn('Cancel');
      await wizardGone();
      const p = h.prompts.current();
      if (p) h.prompts.answer(p.id, { decision: 'deny' });
    }
    // the default is kept when nothing is changed: Continue on step 4 does not touch the bundle
    {
      await h.vault.setBundle('standard');
      await reopen();
      let ok = await until(10_000, wizardUp);
      for (const s of [2, 3, 4]) ok = ok && await dlgBtn('Continue') && await stepIs(s);
      let sets = 0;
      const orig = h.vault.setBundle.bind(h.vault);
      h.vault.setBundle = async b => { sets++; return orig(b); };
      ok = ok && await dlgBtn('Continue') && await stepIs(5);
      check('UI-ob-bundle-default-kept', ok && h.vault.bundle() === 'standard' && sets === 0);
      h.vault.setBundle = orig;
      await dlgBtn('Add later');
      await wizardGone();
    }
    // The host holds "all read-only"; a re-shown wizard shows it, and Continue with what is shown keeps host and screen equal
    {
      await h.vault.setBundle('allRead');
      await reopen();
      let ok = await until(10_000, wizardUp);
      for (const s of [2, 3, 4]) ok = ok && await dlgBtn('Continue') && await stepIs(s);
      const shown = await text1('.scrim .dlg .opt.on b');
      ok = ok && await dlgBtn('Continue') && await stepIs(5);
      check('UI-ob-bundle-reshown-reads-host', ok && shown === 'All read-only access now' && h.vault.bundle() === 'allRead', shown);
      // and picking least privilege on the re-shown wizard reaches the host
      ok = ok && await dlgBtn('Back') && await stepIs(4) && await q<boolean>(`(document.querySelectorAll('.scrim .dlg .opt')[0].click(), true)`) && await dlgBtn('Continue') && await stepIs(5);
      check('UI-ob-bundle-reshown-least-privilege', ok && await until(8_000, () => Promise.resolve(h.vault.bundle() === 'standard')));
      await dlgBtn('Add later');
      await wizardGone();
    }
    // 2026-11-07: the third option sets the 'everything' bundle on Continue, and step 5 lists the write scopes the sign-in now asks
    {
      await h.vault.setBundle('standard');
      await reopen();
      let ok = await until(10_000, wizardUp);
      for (const s of [2, 3, 4]) ok = ok && await dlgBtn('Continue') && await stepIs(s);
      ok = ok && await q<boolean>(`(document.querySelectorAll('.scrim .dlg .opt')[2].click(), true)`)
        && await until(3_000, async () => (await count('.scrim .dlg .opt.on')) === 1 && (await text1('.scrim .dlg .opt.on b')) === 'Everything, including in-game actions');
      const pressed = await q<(string | null)[]>(`[...document.querySelectorAll('.scrim .dlg .opt')].map(o => o.getAttribute('aria-pressed'))`);
      check('UI-ob-bundle-everything-pick', ok && J(pressed) === J(['false', 'false', 'true']) && h.vault.bundle() === 'standard', J(pressed));
      ok = ok && await dlgBtn('Continue') && await stepIs(5);
      check('UI-ob-bundle-everything', ok && await until(8_000, () => Promise.resolve(h.vault.bundle() === 'everything')), h.vault.bundle());
      const WRITES = ['esi-ui.write_waypoint.v1', 'esi-ui.open_window.v1', 'esi-fittings.write_fittings.v1'];
      check('UI-ob-bundle-everything-scopes', WRITES.every(w => h.vault.addScopeIds().includes(w))
        && await until(5_000, async () => { const d = await text1('.scrim .dlg .req .d'); return WRITES.every(w => d.includes(scopeLabel(w).charAt(0).toLowerCase() + scopeLabel(w).slice(1))); }), await text1('.scrim .dlg .req .d'));
      {
        const d = await text1('.scrim .dlg .req .d');
        check('UI-ob-bundle-everything-scopes-summary', d.startsWith('Every read permission (') && d.includes('. Only when you click: ') && ['set autopilot waypoint', 'open windows in the game', 'save and delete your saved fittings'].every(w => d.includes(w)) && d.endsWith('.') && !d.includes('In the game:') && d.length < 250 && !/esi|_/i.test(d), d);
      }
      // a re-shown wizard reads the third bundle from the host
      ok = ok && await dlgBtn('Add later') && await wizardGone();
      await reopen();
      ok = ok && await until(10_000, wizardUp);
      for (const s of [2, 3, 4]) ok = ok && await dlgBtn('Continue') && await stepIs(s);
      check('UI-ob-bundle-everything-reshown', ok && (await text1('.scrim .dlg .opt.on b')) === 'Everything, including in-game actions' && h.vault.bundle() === 'everything');
      await dlgBtn('Skip setup');
      await wizardGone();
      await h.vault.setBundle('standard');
    }
    // Cancel during the first-run round ends the setup like Done (never nag)
    {
      await reopen();
      let ok = await until(10_000, wizardUp);
      for (const s of [2, 3, 4, 5]) ok = ok && await dlgBtn('Continue') && await stepIs(s);
      ok = ok && await dlgBtn('Sign in') && await until(8_000, async () => (await h2()) === 'Waiting for the browser' && h.rounds.currentView() !== null);
      ok = ok && await dlgBtn('Cancel');
      check('UI-ob-cancel-ends', ok && await wizardGone() && await until(8_000, () => Promise.resolve(fileDone() && h.rounds.currentView() === null)));
    }
    // The page gives up before the wizard shows (finish with later): the hold is released and the run is NOT marked done
    {
      await reopen();
      const up = await until(10_000, wizardUp);
      const r = await q<boolean>(`(async () => { const b = await import('./js/bridge.js'); await b.call('onboarding.finish', { skipped: true, later: true }); return true; })()`);
      check('UI-ob-later-not-done', up && r && !fileDone() && !h.onboarding.done());
      await dlgBtn('Skip setup');
      await wizardGone();
    }
    // Seven prompts in a row say which one this is and how many follow, in the header's own `.r` slot; a single prompt keeps "Drawn by EVE-Cyno"
    {
      const mkp = (n: string) => ({
        id: h.prompts.reserve(), pluginId: `dev.evecyno.test.cnt${n}${run}`, name: `Count ${n}`, version: '1.0.0', colorClass: 'c-intel', kind: 'runtime' as const,
        lines: [], unchanged: [], charactersAsked: false,
      });
      const tag = () => text1('.scrim .dlg-h .r');
      const tagIs = (want: string) => until(8_000, async () => (await tag()) === want);
      const ps = ['a', 'b', 'c'].map(mkp);
      for (const v of ps) void h.prompts.enqueue(v.pluginId, v, v.id);
      check('UI-count-first', await until(10_000, () => exists('.scrim .dlg')) && await tagIs('Plugin 1 of 3 \u00b7 2 more after this'), await tag());
      const d = mkp('d');
      void h.prompts.enqueue(d.pluginId, d, d.id); // the line grows while the first one shows
      check('UI-count-grows', await tagIs('Plugin 1 of 4 \u00b7 3 more after this'), await tag());
      h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      check('UI-count-second', await until(8_000, () => Promise.resolve(h.prompts.current()?.id === ps[1].id)) && await tagIs('Plugin 2 of 4 \u00b7 2 more after this'), await tag());
      h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      check('UI-count-last', await until(8_000, () => Promise.resolve(h.prompts.current()?.id === d.id)) && await tagIs('Plugin 4 of 4 \u00b7 last one'), await tag());
      h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      check('UI-count-gone', await until(8_000, async () => !(await exists('.scrim'))));
      const one = mkp('e');
      void h.prompts.enqueue(one.pluginId, one, one.id);
      check('UI-count-single-no-counter', await until(10_000, () => exists('.scrim .dlg')) && await tag() === 'Drawn by EVE-Cyno', await tag());
      h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      check('UI-count-single-gone', await until(8_000, async () => !(await exists('.scrim'))));
      const again = [mkp('f'), mkp('g')]; // a later run starts again at 1
      for (const v of again) void h.prompts.enqueue(v.pluginId, v, v.id);
      check('UI-count-new-run', await until(10_000, () => exists('.scrim .dlg')) && await tagIs('Plugin 1 of 2 \u00b7 1 more after this'), await tag());
      for (const _ of again) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      check('UI-count-run-done', await until(8_000, async () => !(await exists('.scrim'))));
    }
    // The Text size step's behaviour, driven with real input (sendInputEvent: keys, clicks at a screen point), never element.click().
    {
      const appFile = path.join(app.getPath('userData'), 'appearance.json');
      const wc = () => h.mainWindow.hostView()!.webContents;
      type Seg = { pct: number; on: boolean; dis: boolean; aria: string | null; pressed: string | null; title: string | null; label: string | null };
      const segs = () => q<Seg[]>(`[...document.querySelectorAll('.scrim .dlg [data-ts-set]')].map(e => ({ pct: Number(e.dataset.tsSet), on: e.classList.contains('on'), dis: e.classList.contains('dis'), aria: e.getAttribute('aria-disabled'), pressed: e.getAttribute('aria-pressed'), title: e.getAttribute('title'), label: e.getAttribute('aria-label') }))`);
      const selectedPct = async (): Promise<number[]> => (await segs()).filter(s => s.on).map(s => s.pct);
      const focusedPct = () => q<number>(`Number(document.activeElement?.dataset?.tsSet ?? 0)`);
      const mark = () => q<boolean>(`(window.__seg = document.activeElement, !!window.__seg)`);
      const kept = () => q<boolean>(`!!window.__seg && document.activeElement === window.__seg && window.__seg.isConnected`);
      const sizeNow = () => h.appearance.effective().textSize;
      const note = () => text1('.scrim .dlg [data-ts-note]');
      const centerOfSeg = (pct: number) => q<{ x: number; y: number }>(`(() => { const r = document.querySelector('.scrim .dlg [data-ts-set="${pct}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      /** A real mouse click at a view point (DIP: CSS px x the page's zoom factor). */
      const mouseAt = async (x: number, y: number, count = 1): Promise<void> => {
        wc().sendInputEvent({ type: 'mouseMove', x, y });
        await sleep(60);
        wc().sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: count }); wc().sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: count }); // the click count is what the page sees as event.detail
      };
      const pointOf = async (pct: number): Promise<{ x: number; y: number }> => { const c = await centerOfSeg(pct); const f = wc().getZoomFactor(); return { x: Math.round(c.x * f), y: Math.round(c.y * f) }; };
      const clickSeg = async (pct: number): Promise<{ x: number; y: number }> => { const p = await pointOf(pct); await mouseAt(p.x, p.y); return p; };
      const key = async (keyCode: string, modifiers: string[] = []): Promise<void> => {
        wc().sendInputEvent({ type: 'keyDown', keyCode, modifiers } as never);
        wc().sendInputEvent({ type: 'keyUp', keyCode, modifiers } as never);
        await sleep(150);
      };
      const fileSize = (): number | null => { try { return (JSON.parse(fs.readFileSync(appFile, 'utf8')) as { textSize?: number }).textSize ?? null; } catch { return null; } };
      const stat = (): { bytes: string; mtime: number } | null => { try { return { bytes: fs.readFileSync(appFile, 'utf8'), mtime: fs.statSync(appFile).mtimeMs }; } catch { return null; } };
      const sameFile = (a: ReturnType<typeof stat>, b: ReturnType<typeof stat>): boolean => a === null ? b === null : b !== null && a.bytes === b.bytes && a.mtime === b.mtime;
      const applied = () => h.server.emit('appearance.applied', { attrs: h.appearance.attrs(), cssRev: h.appearance.css().rev });
      // What the host answers to `appearance.view`, replaced for a check (the display and a locked file cannot be changed from here); restored in `finally` and by `viewIs(null)`.
      const srv = h.server as unknown as { handlers: Map<string, (...a: unknown[]) => unknown> };
      const realView = srv.handlers.get('appearance.view')!;
      const viewIs = (f: ((v: { textSizes: { pct: number; fits: boolean }[]; readOnly: boolean }) => unknown) | 'fail' | null): void => {
        srv.handlers.set('appearance.view', f === null ? realView : f === 'fail' ? () => { throw new Error('view failed'); } : (...a) => f(realView(...a) as never));
      };
      const dblOk = (picks: number, now: number, want: number): boolean => picks === 1 && now === want;
      const FITJS = `(() => { const d = document.querySelector('.scrim .dlg'); if (!d) return null; const r = d.getBoundingClientRect(), b = d.querySelector('.dlg-b'), f = [...d.querySelectorAll('.dlg-f .btn')].map(x => x.getBoundingClientRect());
        const vw = innerWidth, vh = innerHeight, p = [];
        if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) p.push('dialog outside ' + [r.left, r.top, r.right, r.bottom].map(Math.round) + ' of ' + vw + 'x' + vh);
        for (const x of f) if (x.left < -0.5 || x.top < -0.5 || x.right > vw + 0.5 || x.bottom > vh + 0.5) p.push('footer button outside');
        return { vw, vh, scroll: b.scrollHeight - b.clientHeight, problems: p }; })()`;
      type Fit = { vw: number; vh: number; scroll: number; problems: string[] };
      const fitNow = () => q<Fit | null>(FITJS);
      const toStep = async (n: number): Promise<boolean> => { let ok = true; for (let s = 2; s <= n && ok; s++) ok = await dlgBtn('Continue') && await stepIs(s); return ok; };
      const open1 = async (): Promise<boolean> => { await reopen(); return await until(10_000, wizardUp) && await stepIs(1); };
      const end = async (): Promise<void> => { await dlgBtn('Skip setup'); await wizardGone(); const c = h.prompts.current(); if (c) h.prompts.answer(c.id, { decision: 'deny' }); await until(5_000, async () => !(await exists('.scrim'))); };
      const win = () => h.main()!;
      try {
        await h.appearance.set({ textSize: 100 });
        // UI-ob-ts-focus-initial: the step exists for this choice, so the focus starts on the selected segment (Continue on every other step)
        check('UI-ob-ts-focus-initial', await open1() && await until(4_000, async () => (await focusedPct()) === 100), String(await focusedPct()));
        // UI-ob-ts-arrows: Left/Right/Home/End move the focus only (a pick is Enter, Space or a click); the ends stop
        await key('Right'); const a1 = [await focusedPct(), sizeNow(), ...(await selectedPct())];
        await key('End'); await key('Right'); const a2 = [await focusedPct(), sizeNow()];
        await key('Home'); await key('Left'); const a3 = [await focusedPct(), sizeNow()];
        check('UI-ob-ts-arrows', J(a1) === J([110, 100, 100]) && J(a2) === J([150, 100]) && J(a3) === J([90, 100]), J([a1, a2, a3]));
        // Enter picks; the repaint is in place (the same node keeps the focus); Space picks too
        await mark();
        await key('Enter');
        check('UI-ob-ts-enter-picks', await until(3_000, async () => sizeNow() === 90 && J(await selectedPct()) === J([90])) && wc().getZoomFactor() === 0.9 && fileSize() === 90, J([sizeNow(), await selectedPct(), fileSize()]));
        check('UI-ob-ts-focus-kept-key: the same node still has the focus after the host\'s change came back', await kept() && (await focusedPct()) === 90);
        await key('Right'); await key('Right'); await mark(); await key('Space');
        check('UI-ob-ts-space-picks', await until(3_000, async () => sizeNow() === 110 && J(await selectedPct()) === J([110])) && wc().getZoomFactor() === 1.1 && await kept());
        // UI-ob-ts-live-<pct>: a real click: the main factor and appearance.json follow, the tag and the line say it, the clicked segment keeps the focus
        for (const pct of [125, 150, 100]) {
          await q<boolean>(`(window.__seg = document.querySelector('.scrim .dlg [data-ts-set="${pct}"]'), true)`);
          await clickSeg(pct);
          const ok = await until(4_000, async () => sizeNow() === pct && wc().getZoomFactor() === pct / 100 && fileSize() === pct && J(await selectedPct()) === J([pct]));
          check(`UI-ob-ts-live-${pct}`, ok && (await text1('.scrim .dlg [data-ts-src]')) === (pct === 100 ? 'Default' : 'Yours') && (pct === 100 ? !(await note()).includes('grows') : (await note()).includes("The window's smallest size grows with the text.")), J([sizeNow(), wc().getZoomFactor(), fileSize(), await selectedPct(), await note()]));
          check(`UI-ob-ts-focus-kept-${pct}: the clicked segment is still the focused node`, await kept(), String(await focusedPct()));
        }
        // UI-ob-ts-keys: Ctrl+= / Ctrl+- / Ctrl+0 with the wizard focused: on step 1 they move the selected segment in place (the focus stays), on step 4 they change the factor
        await mark();
        await key('=', ['control']);
        check('UI-ob-ts-keys-step1-up', await until(3_000, async () => sizeNow() === 110 && J(await selectedPct()) === J([110])) && wc().getZoomFactor() === 1.1 && await kept());
        await key('-', ['control']); await key('-', ['control']);
        check('UI-ob-ts-keys-step1-down', await until(3_000, async () => sizeNow() === 90 && J(await selectedPct()) === J([90])) && wc().getZoomFactor() === 0.9 && await kept());
        await key('0', ['control']);
        check('UI-ob-ts-keys-step1-reset', await until(3_000, async () => sizeNow() === 100 && J(await selectedPct()) === J([100])) && wc().getZoomFactor() === 1 && await kept());
        check('UI-ob-ts-keys-step4', await toStep(4) && (await key('=', ['control']), await until(3_000, async () => sizeNow() === 110 && wc().getZoomFactor() === 1.1)) && (await key('0', ['control']), await until(3_000, async () => sizeNow() === 100 && wc().getZoomFactor() === 1)) && await counters(4));
        for (const s of [3, 2, 1]) await dlgBtn('Back') && await stepIs(s);
        // UI-ob-ts-dblclick: a click zooms the page under the pointer, so the second click of a double click can land on another segment. For each (from, to) the probe measures
        // where every segment sits at `from` and at `to` (view points), looks for a point on `to` before the zoom that is on a different segment after it, and double-clicks there
        // (two real clicks 150 ms apart): it must pick once. A pair with no such point is not tested; the probe needs at least one that has.
        type R = { l: number; t: number; r: number; b: number };
        const rects = async (pct: 90 | 100 | 110 | 125 | 150): Promise<Record<number, R>> => {
          await h.appearance.set({ textSize: pct });
          await until(3_000, async () => wc().getZoomFactor() === pct / 100 && J(await selectedPct()) === J([pct]));
          await sleep(150);
          const f = wc().getZoomFactor();
          const raw = await q<Record<number, R>>(`Object.fromEntries([...document.querySelectorAll('.scrim .dlg [data-ts-set]')].map(e => { const r = e.getBoundingClientRect(); return [e.dataset.tsSet, { l: r.left, t: r.top, r: r.right, b: r.bottom }]; }))`);
          return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, { l: v.l * f, t: v.t * f, r: v.r * f, b: v.b * f }]));
        };
        const sizes = [90, 100, 110, 125, 150] as const;
        const at = new Map<number, Record<number, R>>();
        for (const pct of sizes) at.set(pct, await rects(pct));
        const dbl: string[] = [], armed: string[] = [];
        for (const from of sizes) for (const to of sizes) {
          if (from === to) continue;
          const a = at.get(from)![to], after = at.get(to)!;
          const other = sizes.filter(o => o !== to).map(o => ({ o, r: after[o] })).find(x => Math.min(a.r, x.r.r) - Math.max(a.l, x.r.l) > 3 && Math.min(a.b, x.r.b) - Math.max(a.t, x.r.t) > 3);
          if (!other) continue;
          const px = Math.round((Math.max(a.l, other.r.l) + Math.min(a.r, other.r.r)) / 2), py = Math.round((Math.max(a.t, other.r.t) + Math.min(a.b, other.r.b)) / 2);
          await h.appearance.set({ textSize: from });
          await until(3_000, async () => wc().getZoomFactor() === from / 100 && J(await selectedPct()) === J([from]));
          await sleep(150);
          let picks = 0; const off = h.appearance.onChange(() => { picks++; });
          await mouseAt(px, py); await sleep(150); await mouseAt(px, py, 2); // the second click of a double click carries click count 2
          await sleep(450);
          off();
          armed.push(`${from}->${to}(${other.o})`);
          if (!dblOk(picks, sizeNow(), to)) dbl.push(`${from}->${to}: picks=${picks} now=${sizeNow()}`);
        }
        check('UI-ob-ts-dblclick', dbl.length === 0 && armed.length > 0, `${dbl.join('; ')} armed pairs (second click lands on the segment in brackets): ${armed.join(' ')}`);
        // negative control: two clicks at two different segments (the second point recomputed after the zoom) pick twice, and the probe says so
        await h.appearance.set({ textSize: 100 }); await until(3_000, async () => J(await selectedPct()) === J([100]));
        { let picks = 0; const off = h.appearance.onChange(() => { picks++; });
          await clickSeg(110); await sleep(300); await clickSeg(150); await sleep(500); off();
          check('UI-ob-ts-dblclick-negative: two real picks are reported as a failure', picks === 2 && sizeNow() === 150 && !dblOk(picks, sizeNow(), 110) && dblOk(1, 110, 110), J([picks, sizeNow()])); }
        await h.appearance.set({ textSize: 100 });
        await until(3_000, async () => J(await selectedPct()) === J([100]));

        // UI-ob-ts-width: at 100 % and a large window the Text size step is as wide as the Welcome step (its bars and body end at the same x): the body's `.scroll` gutter is for an overflowing body only
        {
          const win = h.main()!; const before = win.getSize();
          win.setSize(1280, 900); await sleep(400);
          const edges = () => q<{ bars: number; body: number }>(`(() => ({ bars: document.querySelector('.scrim .dlg .steps').getBoundingClientRect().right, body: document.querySelector('.scrim .dlg .dlg-b').getBoundingClientRect().right }))()`);
          const same = (a: { bars: number; body: number }, b: { bars: number; body: number }): boolean => Math.abs(a.bars - b.bars) <= 1 && Math.abs(a.body - b.body) <= 1;
          const e1 = await edges();
          const cls = await q<boolean>(`document.querySelector('.scrim .dlg .dlg-b').classList.contains('scroll') || document.querySelector('.scrim .dlg .slab')?.classList.contains('scroll') === true`);
          const e2 = await dlgBtn('Continue') && await stepIs(2) ? await edges() : { bars: -1, body: -1 };
          check('UI-ob-ts-width', !cls && same(e1, e2), J([e1, e2, cls]));
          check('UI-ob-ts-width-negative: a ten pixel gutter is reported', !same({ bars: e1.bars - 10, body: e1.body - 10 }, e2) && same(e2, e2));
          await dlgBtn('Back'); await stepIs(1);
          win.setSize(before[0], before[1]); await sleep(300);
        }

        // UI-ob-ts-refit: a display change greys steps and then un-greys them in place; the focus stays on the node it was on
        await until(3_000, async () => J(await selectedPct()) === J([100]));
        await q<boolean>(`(document.querySelector('.scrim .dlg [data-ts-set="110"]').focus(), true)`); await mark(); // focus on 110 (a segment that stays enabled)
        viewIs(v => ({ ...v, textSizes: v.textSizes.map(s => ({ ...s, fits: s.pct <= 110 })) }));
        applied();
        const greyed = await until(3_000, async () => J((await segs()).filter(s => s.dis).map(s => s.pct)) === J([125, 150]));
        const g = await segs();
        const g125 = g.find(s => s.pct === 125)!, g110 = g.find(s => s.pct === 110)!;
        const noteGrey = await note();
        const keptGrey = await kept(); // before the click: a click moves the focus to the greyed segment itself (it stays a tab stop)
        await clickSeg(150); await sleep(400);
        const clickedGrey = await focusedPct() === 150;
        await mark(); // the greyed segment itself now has the focus: it is un-greyed below with the focus on it
        check('UI-ob-ts-refit-grey', greyed && g125.aria === 'true' && g125.title === 'This display is too small for 125 %.' && g125.label === '125 %, too large for this display' && g110.aria === null && g110.title === null && J(await selectedPct()) === J([100])
          && noteGrey.includes('This display is too small for 125 % and 150 %.') && sizeNow() === 100 && keptGrey && clickedGrey, J([g, noteGrey, sizeNow(), keptGrey, clickedGrey]));
        viewIs(null);
        applied();
        const un = await until(3_000, async () => (await segs()).every(s => !s.dis && s.aria === null && s.title === null && s.label === `${s.pct} %`));
        check('UI-ob-ts-refit-ungrey: the same nodes are un-greyed in place, the focus kept', un && !(await note()).includes('too small') && await kept() && J(await selectedPct()) === J([100]), J([await segs(), await note()]));
        await clickSeg(125);
        check('UI-ob-ts-refit-pick-after', await until(3_000, () => Promise.resolve(sizeNow() === 125)));
        await h.appearance.set({ textSize: 100 });

        // UI-ob-ts-locked: a locked profile: every segment greyed (aria-disabled), no pick, the LOCKED sentence ends the note, and the wizard still continues
        viewIs(v => ({ ...v, readOnly: true }));
        applied();
        const lockedOk = await until(3_000, async () => (await segs()).every(s => s.dis && s.aria === 'true'));
        const lockedNote = await note();
        await clickSeg(150); await sleep(400);
        check('UI-ob-ts-locked', lockedOk && lockedNote.endsWith('Appearance settings cannot be changed: another program holds appearance.json, so changes are not saved in this session.') && !lockedNote.includes('Settings > Appearance')
          && sizeNow() === 100 && await dlgBtn('Continue') && await stepIs(2), lockedNote);
        viewIs(null);
        await end();

        // UI-ob-ts-failed-view: appearance.view fails: no segment is drawn selected (not the template's 100), the tag and the line stay empty and every segment is pickable
        await h.appearance.set({ textSize: 150 });
        viewIs('fail');
        const f1 = await open1();
        await sleep(600);
        const fs1 = await segs();
        check('UI-ob-ts-failed-view-none-selected', f1 && fs1.every(s => !s.on && s.pressed === 'false' && !s.dis) && (await text1('.scrim .dlg [data-ts-src]')) === '' && (await text1('.scrim .dlg [data-ts-desc]')) === '', J(fs1));
        await clickSeg(100);
        check('UI-ob-ts-failed-view-100-pickable: 100 is clickable although 150 is stored', await until(3_000, () => Promise.resolve(sizeNow() === 100)) && wc().getZoomFactor() === 1, String(sizeNow()));
        viewIs(null);
        applied();
        check('UI-ob-ts-failed-view-heals: the next applied paints the truth', await until(3_000, async () => J(await selectedPct()) === J([100])));
        await end();

        // UI-ob-ts-continue-no-write: Continue and Skip without a pick write nothing: appearance.json keeps its bytes and mtime, and stays absent on a fresh profile
        await h.appearance.set({ textSize: 100 });
        const before = stat();
        await sleep(1_100); // a rewrite would carry a later mtime
        check('UI-ob-ts-continue-no-write', await open1() && await dlgBtn('Continue') && await stepIs(2) && await dlgBtn('Back') && await stepIs(1) && await dlgBtn('Continue') && await stepIs(2) && await dlgBtn('Skip setup') && await wizardGone() && before !== null && sameFile(before, stat()), J([before?.mtime, stat()?.mtime]));
        { const c = h.prompts.current(); if (c) h.prompts.answer(c.id, { decision: 'deny' }); }
        fs.rmSync(appFile, { force: true });
        h.restartAppearance();
        check('UI-ob-ts-skip-no-write-fresh: no pick, Skip setup: the file is not created', await open1() && await dlgBtn('Skip setup') && await wizardGone() && !fs.existsSync(appFile) && sizeNow() === 100);
        { const c = h.prompts.current(); if (c) h.prompts.answer(c.id, { decision: 'deny' }); }
        // negative control: a pick rewrites the file and the comparator says so
        { const b = stat(); await h.appearance.set({ textSize: 110 }); await sleep(50); check('UI-ob-ts-continue-no-write-negative: a changed file is reported', !sameFile(b, stat()) && sameFile(stat(), stat()) && !sameFile(null, stat())); }
        await h.appearance.set({ textSize: 100 });

        // UI-ob-ts-skip-keeps: a pick is applied and saved at once; Skip setup after it keeps it
        check('UI-ob-ts-skip-keeps', await open1() && (await clickSeg(125), await until(3_000, () => Promise.resolve(sizeNow() === 125))) && await dlgBtn('Skip setup') && await wizardGone() && sizeNow() === 125 && fileSize() === 125 && wc().getZoomFactor() === 1.25 && fileDone(), J([sizeNow(), fileSize()]));
        { const c = h.prompts.current(); if (c) h.prompts.answer(c.id, { decision: 'deny' }); }
        await h.appearance.set({ textSize: 100 });

        // UI-ob-ts-fit: at the minimum window (960x600 CSS px) every step's dialog and footer are inside the viewport, and step 1 does not scroll;
        // a factor change in mid-wizard (the window grows with the text) keeps it so
        const walk = async (tag: string): Promise<void> => {
          const bad: string[] = [];
          for (let n = 1; n <= 5; n++) {
            const okStep = n === 1 ? await stepIs(1) : await dlgBtn('Continue') && await stepIs(n);
            await sleep(250);
            const f = await fitNow();
            if (!okStep || !f) { bad.push(`step ${n}: not there`); continue; }
            if (f.problems.length > 0 || (n === 1 && f.scroll > 1)) bad.push(`step ${n}: ${J(f)}`);
          }
          check(`UI-ob-ts-fit-${tag}`, bad.length === 0, bad.join(' | '));
        };
        { const before = win().getSize();
          win().setSize(960, 600); await sleep(500);
          check('UI-ob-ts-fit-100-min-window: the page is at most 960x600 CSS px', await open1() && await q<boolean>(`innerWidth <= 962 && innerHeight <= 602`), await q<string>(`innerWidth + 'x' + innerHeight`));
          const slab100 = await q<{ n: number; problems: string[] } | null>(SLAB_SCOPED);
          check('UI-ob-ts-layout-100: the slab and the note (scoped to the dialog) fit at the minimum window', !!slab100 && slab100.n === 5 && slab100.problems.length === 0, J(slab100));
          await walk('100');
          // mid-wizard: back on step 1, a real click picks 150; the window grows (MinFollower) and the CSS viewport stays at the base minimum
          for (const s of [4, 3, 2, 1]) await dlgBtn('Back') && await stepIs(s);
          await clickSeg(150);
          check('UI-ob-ts-fit-grows: the window follows the factor and the page keeps a viewport of at least the base minimum', await until(5_000, async () => wc().getZoomFactor() === 1.5 && win().getSize()[0] >= 1438 && win().getSize()[1] >= 898), J(win().getSize()));
          await sleep(500);
          const slab150 = await q<{ n: number; problems: string[] } | null>(SLAB_SCOPED);
          check('UI-ob-ts-layout-150', !!slab150 && slab150.n === 5 && slab150.problems.length === 0 && await q<boolean>(`innerWidth >= 940 && innerHeight >= 590`), J([slab150, await q<string>(`innerWidth + 'x' + innerHeight`)]));
          await walk('150');
          // negative controls: a dialog widened in place, a missing note and a clipped note are reported by the same probes
          for (const s of [4, 3, 2, 1]) await dlgBtn('Back') && await stepIs(s);
          await q<boolean>(`(document.querySelector('.scrim .dlg').style.width = '3000px', true)`); await sleep(200);
          const wide = await fitNow();
          await q<boolean>(`(document.querySelector('.scrim .dlg').style.width = '', true)`);
          await q<boolean>(`(document.querySelector('.scrim .dlg [data-ts-note]').style.cssText = 'width:20px;white-space:nowrap;overflow:hidden', true)`);
          const clippedNote = await q<{ problems: string[] } | null>(SLAB_SCOPED);
          await q<boolean>(`(document.querySelector('.scrim .dlg [data-ts-note]').removeAttribute('data-ts-note'), true)`);
          const noNote = await q<{ problems: string[] } | null>(SLAB_SCOPED);
          check('UI-ob-ts-fit-negative: a widened dialog, a clipped note and a missing note are all flagged', !!wide && wide.problems.length > 0 && !!clippedNote && clippedNote.problems.includes('note clipped') && !!noNote && noNote.problems.includes('no note'), J([wide, clippedNote, noNote]));
          await h.appearance.set({ textSize: 100 });
          win().setSize(before[0], before[1]); await sleep(400);
          await end();
        }

        // The start's own decision, run again by onboardingTest.reread() (the function the real start calls: it reads onboarding.json, holds the prompts
        // at once, decides on the settled vault, marks a profile with characters done and releases the hold on anything but "show"); then every host page reloads with
        // the appearance read again from its file (h.restartAppearance), as at a start. No step is persisted: a restart in mid-wizard opens on step 1.
        {
          const before = win().getSize();
          const V010_DONE = '{\n  "version": 1,\n  "done": true\n}\n'; // the bytes build 0.1.0 writes on Done, Skip or Cancel (desktop-v0.1.0 host/src/onboarding.ts)
          const V010_APPEARANCE = JSON.stringify({ version: 1, theme: 'cyno', accents: {}, fonts: { display: null, body: null, mono: null }, density: 'normal', bundled: [] }, null, 2) + '\n'; // 0.1.0 wrote no motion and no textSize
          const obBytes = (): string | null => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
          const restartAsAtStart = async (): Promise<boolean> => {
            h.onboarding.reread(); // first: the reloaded page asks onboarding.state, which waits for this decision
            h.restartAppearance();
            await sleep(300);
            return await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h));
          };
          const freePrompt = (tag: string) => ({ id: h.prompts.reserve(), pluginId: `dev.evecyno.test.free${tag}${run}`, name: `Free ${tag}`, version: '1.0.0', colorClass: 'c-intel', kind: 'runtime' as const, lines: [], unchanged: [], charactersAsked: false });
          /** Whether a prompt enqueued now comes on screen (no hold is left on the queue); the prompt is taken away either way. */
          const queueFree = async (tag: string, ms = 8_000): Promise<boolean> => {
            const v = freePrompt(tag);
            h.prompts.enqueue(v.pluginId, v, v.id).catch(() => {}); // cancelled below
            const up = await until(ms, () => Promise.resolve(h.prompts.current()?.id === v.id));
            h.prompts.cancel(v.pluginId);
            if (up) await until(5_000, async () => !(await exists('.scrim'))); // a prompt on screen means no wizard is up (its hold): the scrim goes with the prompt
            return up;
          };
          /** A first-run screen is up: the setup title bar or the Text size segments (a permission prompt sits in a `.scrim.below` too, so the scrim alone says nothing). */
          const wizardShown = () => q<boolean>(`[...document.querySelectorAll('.scrim .dlg-h')].some(e => e.textContent.trim().startsWith('Set up EVE-Cyno')) || !!document.querySelector('.scrim .dlg [data-ts-set]')`);
          const noWizard = async (): Promise<boolean> => { await sleep(1_500); return !(await wizardShown()) && !(await exists('.scrim')); };
          const stepOne = async () => ({ h2: await h2(), sel: await selectedPct(), src: await text1('.scrim .dlg [data-ts-src]'), f: wc().getZoomFactor(), size: sizeNow() });

          // the queue probe and its negative control: a hold left on is reported
          const free0 = await queueFree('pre');
          h.prompts.hold('t5-negative');
          const heldSeen = !(await queueFree('neg', 1_500));
          h.prompts.release('t5-negative');
          check('UI-ob-0.1.0-queue-probe: free after the last Skip; a hold left on is reported', free0 && heldSeen && await queueFree('negafter'), J([free0, heldSeen]));

          // UI-ob-0.1.0-mid-wizard: 150 % picked on step 1, the wizard left on step 3, then a restart: step 1 again (no step is kept), at 150 % from the start
          check('UI-ob-0.1.0-mid-wizard-pick', await open1() && (await clickSeg(150), await until(5_000, () => Promise.resolve(sizeNow() === 150 && fileSize() === 150 && wc().getZoomFactor() === 1.5)))
            && await toStep(3) && (await h2()) === 'Plugins to start with');
          const midUp = await restartAsAtStart() && await until(10_000, wizardUp) && await stepIs(1);
          const mid = { ...(await stepOne()), file: fileSize(), ob: fs.existsSync(file) };
          check('UI-ob-0.1.0-mid-wizard-restart: step 1 again at the saved 150 % ("Yours", main factor 1.5), and onboarding.json is still absent', midUp && await wizardShown() && J(mid) === J({ h2: 'Text size', sel: [150], src: 'Yours', f: 1.5, size: 150, file: 150, ob: false }), J(mid)); // wizardShown sees a wizard that is up (its positive control)
          await h.appearance.set({ textSize: 100 });
          await end();
          win().setSize(before[0], before[1]); await sleep(400);

          // UI-ob-0.1.0-profile: a 0.1.0-shaped profile (appearance.json without textSize, no onboarding.json): the wizard opens on step 1 at 100 %; the appearance file
          // keeps its bytes through the steps until a pick, which adds textSize and keeps every 0.1.0 field; Skip setup writes the 0.1.0 bytes and frees the queue
          fs.writeFileSync(appFile, V010_APPEARANCE);
          fs.rmSync(file, { force: true });
          const a0 = stat();
          await sleep(1_100); // a rewrite would carry a later mtime
          const pUp = await restartAsAtStart() && await until(10_000, wizardUp) && await stepIs(1);
          const p = await stepOne();
          check('UI-ob-0.1.0-profile-opens-at-100', pUp && J(p) === J({ h2: 'Text size', sel: [100], src: 'Default', f: 1, size: 100 }), J(p));
          const walked = await dlgBtn('Continue') && await stepIs(2) && await dlgBtn('Back') && await stepIs(1);
          check('UI-ob-0.1.0-profile-no-write-before-pick: the start and the steps leave the 0.1.0 file as it was', walked && sameFile(a0, stat()) && stat()?.bytes === V010_APPEARANCE, J([a0?.mtime, stat()?.mtime]));
          await clickSeg(110);
          const picked = await until(4_000, () => Promise.resolve(fileSize() === 110));
          const after = ((): Record<string, unknown> | null => { try { return JSON.parse(fs.readFileSync(appFile, 'utf8')) as Record<string, unknown>; } catch { return null; } })();
          const old = JSON.parse(V010_APPEARANCE) as Record<string, unknown>;
          check('UI-ob-0.1.0-profile-pick-persists: a pick writes textSize and keeps every 0.1.0 field', picked && !!after && Object.keys(old).every(k => J(after[k]) === J(old[k])) && after.textSize === 110
            && sizeNow() === 110 && wc().getZoomFactor() === 1.1, J(after));
          await h.appearance.set({ textSize: 100 });
          await end();
          check('UI-ob-0.1.0-profile-skip: Skip setup writes the 0.1.0 bytes, and the queue is free', obBytes() === V010_DONE && h.onboarding.done() && await queueFree('skip'), J(obBytes()));
          win().setSize(before[0], before[1]); await sleep(400);

          // UI-ob-0.1.0-never-finished: no file and no character: the whole wizard from Text size, all five steps in order; Done after a sign-in writes the 0.1.0 bytes
          // and frees the queue
          fs.rmSync(file, { force: true });
          fake.vaultFull = []; await h.vault.init();
          let nf = await restartAsAtStart() && await until(10_000, wizardUp) && await stepIs(1);
          const seen: string[] = [await h2()];
          for (const s of [2, 3, 4, 5]) { nf = nf && await dlgBtn('Continue') && await stepIs(s) && await counters(s); seen.push(await h2()); }
          check('UI-ob-0.1.0-never-finished-five-steps', nf && J(seen) === J(['Text size', 'Welcome to EVE-Cyno', 'Plugins to start with', 'How much ESI access?', 'Add your characters']), J(seen));
          const w1 = fake.waits().length;
          nf = nf && await dlgBtn('Sign in') && await until(8_000, () => Promise.resolve(fake.waits().length === w1 + 1)) && await until(5_000, async () => (await h2()) === 'Waiting for the browser');
          if (nf) {
            fake.vaultFull = [{ id: 90_000_005, name: 'Pilot Five', scopes: (fake.calls.filter(c => c.method === 'vault.beginAdd').at(-1)!.params as { scopes: string[] }).scopes, addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' }];
            fake.finishWait(fake.waits()[w1], { character: { id: 90_000_005 } });
          }
          nf = nf && await until(8_000, async () => (await h2()) === 'Result') && await dlgBtn('Done') && await until(8_000, () => Promise.resolve(obBytes() === V010_DONE)) && await wizardGone();
          check('UI-ob-0.1.0-never-finished-done: Done writes the 0.1.0 bytes, and the queue is free', nf && h.onboarding.done() && await queueFree('done'), J(obBytes()));
          fake.vaultFull = []; await h.vault.init();

          // UI-ob-0.1.0-done: a profile that finished or skipped the wizard (the 0.1.0 bytes), restarted while a wizard was up (its hold on): no step shows, the file
          // keeps its bytes and mtime, and the hold ends
          const heldUp = await open1() && !(await queueFree('heldbefore', 1_000));
          fs.writeFileSync(file, V010_DONE);
          const d0 = fs.statSync(file).mtimeMs;
          await sleep(1_100);
          const dUp = await restartAsAtStart();
          check('UI-ob-0.1.0-done-hidden: no step shows, not the Text size either', heldUp && dUp && await noWizard() && h.onboarding.done(), J([heldUp, dUp]));
          check('UI-ob-0.1.0-done-untouched: the 0.1.0 file keeps its bytes and mtime', obBytes() === V010_DONE && fs.statSync(file).mtimeMs === d0);
          check('UI-ob-0.1.0-done-queue-free: the hold of the wizard that was up ends', await queueFree('done010'));

          // UI-ob-0.1.0-characters: a 0.1.0 profile with characters and no file: the prompts are held from the start while the vault still probes; once it settles the
          // profile is marked done (the 0.1.0 bytes), the hold ends and no wizard shows
          fs.rmSync(file, { force: true });
          fake.vaultFull = [{ id: 90_000_006, name: 'Pilot Six', scopes: std, addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' }];
          fake.vaultStatus = { available: false, reason: 'probing' };
          try {
            const cUp = await restartAsAtStart();
            const v = freePrompt('chars');
            h.prompts.enqueue(v.pluginId, v, v.id).catch(() => {}); // cancelled below
            await sleep(1_500);
            const heldWhileProbing = h.prompts.current() === null && h.prompts.has(v.pluginId) && !fs.existsSync(file);
            fake.vaultStatus = { available: true };
            const released = await until(10_000, () => Promise.resolve(h.prompts.current()?.id === v.id));
            check('UI-ob-0.1.0-characters-held-while-probing: the hold comes before the decision', cUp && heldWhileProbing, J([cUp, h.prompts.current()?.id ?? null, fs.existsSync(file)]));
            const promptUp = await until(8_000, async () => (await text1('.scrim .dlg-h')).startsWith('Permission request')); // the prompt is drawn a moment after it is current
            const wizardThere = await wizardShown();
            check('UI-ob-0.1.0-characters-marked: marked done with the 0.1.0 bytes, the hold ends, no wizard', released && obBytes() === V010_DONE && h.onboarding.done() && promptUp && !wizardThere,
              J([released, obBytes(), h.onboarding.done(), promptUp, wizardThere]));
            h.prompts.cancel(v.pluginId);
            await until(5_000, async () => !(await exists('.scrim')));
          } finally {
            fake.vaultStatus = { available: true };
            fake.vaultFull = []; await h.vault.init();
          }
          win().setSize(before[0], before[1]); await sleep(400);
        }
      } finally { viewIs(null); }
    }
    // No character yet (after Skip setup or Add later) and a plugin prompt that needs one. The picker offers "Add characters": it opens the add
    // wizard (the prompt waits in the line), and once a character is added the prompt is back and its picker lists the new character.
    {
      fake.vaultFull = []; chars = [];
      await h.vault.init();
      const mk = (name: string, level: 'all' | 'selected') => ({
        id: h.prompts.reserve(), pluginId: `dev.evecyno.test.zero${level}${run}`, name, version: '1.0.0', colorClass: 'c-intel', kind: 'runtime' as const,
        lines: [{ kind: 'characters' as const, title: 'See the characters you choose', detail: 'Names of the characters you pick.', mono: [] }], unchanged: [], charactersAsked: true, charactersLevel: level,
      });
      const toPicker = async (): Promise<boolean> => { await sleep(700); return await dlgBtn('Allow for selected characters only') && await until(8_000, async () => (await h2()).startsWith('Which characters can')); };
      // asking for all characters: the stale "(coming soon)" text is gone and Add characters is offered beside Allow for all
      const vAll = mk('Zero All', 'all');
      void h.prompts.enqueue(vAll.pluginId, vAll, vAll.id);
      check('UI-zero-all-prompt', await until(10_000, () => exists('.scrim .dlg')) && await toPicker());
      const leadAll = await text1('.scrim .dlg .lead');
      check('UI-zero-all-copy', !/coming soon/i.test(leadAll) && leadAll.includes('Add characters') && J(await btns()) === J(['Back', 'Deny', 'Add characters', 'Allow for all']), `${leadAll} | ${J(await btns())}`);
      check('UI-zero-all-deny', await sleep(700).then(() => dlgBtn('Deny')) && await until(8_000, async () => !(await exists('.scrim'))));
      // The page that opened the add dialog is gone (main window closed to the tray, reloaded): the hold ends, the prompt does not wait for a window that is not there
      const vGone = mk('Zero Gone', 'selected');
      void h.prompts.enqueue(vGone.pluginId, vGone, vGone.id);
      check('UI-zero-gone-prompt', await until(10_000, () => exists('.scrim .dlg')) && await toPicker());
      check('UI-zero-gone-add-opens-wizard', await sleep(700).then(() => dlgBtn('Add characters')) && await until(10_000, () => exists('.scrim.below > .dlg')) && await until(8_000, async () => (await h2()) === 'Sign in') && h.prompts.current() === null, `${await h2()} ${await exists('.scrim.below > .dlg')} ${h.prompts.current()?.id}`);
      h.mainWindow.hostView()!.webContents.emit('did-navigate'); // the page is reset without the dialog saying it closed (what closing to the tray does)
      check('UI-zero-gone-hold-released', await until(3_000, () => Promise.resolve(h.prompts.current()?.id === vGone.id)), String(h.prompts.current()?.id));
      await reload();
      if (h.prompts.current()) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      // asking for selected characters only: Add characters is the way out
      const vSel = mk('Zero Sel', 'selected');
      let answered: { decision: string; selected?: number[] } | undefined;
      void h.prompts.enqueue(vSel.pluginId, vSel, vSel.id).then(a => { answered = a; });
      check('UI-zero-sel-prompt', await until(10_000, () => exists('.scrim .dlg')) && await toPicker());
      check('UI-zero-sel-offers-add', J(await btns()) === J(['Back', 'Deny', 'Add characters']) && !/coming soon/i.test(await text1('.scrim .dlg .lead')) && (await text1('.scrim .dlg .lead')).includes('nothing to choose'), J(await btns()));
      check('UI-zero-sel-add-opens-wizard', await sleep(700).then(() => dlgBtn('Add characters')) && await until(10_000, () => exists('.scrim.below > .dlg')) && await until(8_000, async () => (await h2()) === 'Sign in'), await h2());
      check('UI-zero-sel-prompt-waits', h.prompts.current() === null && h.prompts.has(vSel.pluginId) && answered === undefined);
      const wz = fake.waits().length;
      check('UI-zero-sel-round', await dlgBtn('Sign in') && await until(8_000, async () => fake.waits().length === wz + 1 && (await h2()) === 'Waiting for the browser'));
      chars = [{ id: 90_000_077, name: 'Pilot Zero' }];
      fake.vaultFull = [{ id: 90_000_077, name: 'Pilot Zero', scopes: (fake.calls.filter(c => c.method === 'vault.beginAdd').at(-1)!.params as { scopes: string[] }).scopes, addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' }];
      fake.finishWait(fake.waits()[wz], { character: { id: 90_000_077 } });
      check('UI-zero-sel-added', await until(8_000, async () => (await h2()) === 'Result') && h.prompts.current() === null);
      check('UI-zero-sel-done-returns-prompt', await dlgBtn('Done') && await until(10_000, () => Promise.resolve(h.prompts.current()?.id === vSel.id)) && await until(8_000, async () => (await exists('.scrim .dlg')) && (await text1('.scrim .dlg-h')).startsWith('Permission request')));
      check('UI-zero-sel-picker-lists-new', await toPicker() && await until(5_000, async () => (await count('.scrim .dlg .g2c .hr')) === 1) && (await text1('.scrim .dlg .g2c .hr')).includes('Pilot Zero'));
      check('UI-zero-sel-allow', await q<boolean>(`(document.querySelector('.scrim .dlg .g2c .hr').click(), true)`) && await until(3_000, async () => (await btns()).includes('Allow for 1 character')) && await sleep(700).then(() => dlgBtn('Allow for 1 character'))
        && await until(8_000, () => Promise.resolve(answered?.decision === 'allow' && J(answered.selected) === J([90_000_077]))), J(answered));
      check('UI-zero-closed', await until(8_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main')));
      fake.vaultFull = []; chars = [];
      await h.vault.init();
    }
    await h.vault.setBundle('standard').catch(() => {});
    if (leaks().length > 0) { failed.push('name guard'); console.log('FAIL name guard'); }
  } catch (e) {
    console.log('FAIL ui-onboarding crashed', String((e as Error)?.stack ?? e).replace(/Pilot [A-Z][a-z]+/g, '#'));
    failed.push('crash');
  }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true);
}
