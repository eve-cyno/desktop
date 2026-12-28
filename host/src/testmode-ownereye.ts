// --test=owner-eye (test builds only; OPT-IN, never part of test.sh's gates): the owner-eye self-check. It walks the first run and the Characters
// page of the REAL host (the shipped plugins of plugins/, not fixtures) on a fresh profile, with the scripted vault (FakeCynod) standing in for
// the SSO and the keychain and no ESI at all, and saves screenshots NN-description.png plus log.txt (every step: heading, buttons, texts).
// Run it with scripts/owner-eye.sh. Output: EVECYNO_OWNER_EYE_OUT (scripts/owner-eye.sh sets it to tmp/owner-eye in the repo root; without the script the default is host/tmp/owner-eye). Nothing here touches a real profile, token or network.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { FakeCynod } from './hostapi/fakecynod';
import { installNameGuard } from './nameguard';
import { scriptBeginAdd } from './testmode-characters';
import type { StartProduct } from './testmode-tray';
import { done, mkTemp } from './testmodes';
import { booted, centerOf, clearWindowSpots, loaded, page, pointerInput, reporter, until } from './testmode-ui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;

export async function runOwnerEyeTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const leaks = installNameGuard();
  const timer = setTimeout(() => done(false, 'timeout'), 420_000);
  const out = path.resolve(process.env.EVECYNO_OWNER_EYE_OUT || path.join(__dirname, '..', 'tmp', 'owner-eye'));
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (/^\d\d-.*\.png$|^log\.txt$/.test(f)) fs.rmSync(path.join(out, f));
  const logFile = path.join(out, 'log.txt');
  const log = (s: string): void => { fs.appendFileSync(logFile, s + '\n'); };
  try {
    clearWindowSpots();
    const ud = app.getPath('userData');
    for (const f of ['onboarding.json', 'vault-settings.json', 'character-order.json', 'plugin-prefs.json']) fs.rmSync(path.join(ud, f), { force: true }); // a fresh first run
    const fake = new FakeCynod();
    fake.vaultFull = [];
    fake.vaultStatus = { available: true };
    scriptBeginAdd(fake);
    // the shipped plugins: every plugins/<name>/dist/<id> (built by scripts/owner-eye.sh), copied under their own ids into one temp root
    const root = mkTemp('evecyno-ownereye-'), src = path.resolve(__dirname, '..', '..', 'plugins');
    for (const name of fs.readdirSync(src)) {
      const dist = path.join(src, name, 'dist');
      if (!fs.existsSync(dist)) continue;
      for (const id of fs.readdirSync(dist)) if (fs.existsSync(path.join(dist, id, 'plugin.json'))) fs.cpSync(path.join(dist, id), path.join(root, id), { recursive: true });
    }
    const opened: string[] = [];
    const h = await start({
      hidden: false, dirs: [root], vaultCall: (m, p) => fake.call(m, p), openExternal: async u => { opened.push(u); }, characters: () => [], onboarding: true,
      esiGet: async () => ({ status: 404, body: null }), // no ESI: nothing answers
    });
    const wc = () => h.mainWindow.hostView()!.webContents;
    const q = <T>(js: string) => page<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim().replace(/\\s+/g, ' '))`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim().replace(/\\s+/g, ' ') ?? ''`);
    const h2 = () => text1('.scrim .dlg h2');
    const hdr = () => text1('.scrim .dlg-h');
    const btns = () => texts('.scrim .dlg-f .btn');
    const dlgBtn = (label: string) => q<boolean>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const stepIs = (n: number) => until(8_000, async () => (await hdr()).includes(`step ${n} of 5`));
    const size = (w: number, hh: number): Promise<void> => { h.main()!.setSize(w, hh); return sleep(600); };
    const tag = (): string => { const b = h.main()!.getContentBounds(); return `${b.width}x${b.height}`; };
    let n = 0;
    const shot = async (name: string, withSizes: number[][] = [[1280, 800]]): Promise<void> => {
      n++;
      for (const [w, hh] of withSizes) {
        if (withSizes.length > 1 || tag() !== `${w}x${hh}`) await size(w, hh);
        await sleep(450);
        let img = await wc().capturePage();
        for (let i = 0; i < 5 && img.isEmpty(); i++) { await sleep(300); img = await wc().capturePage(); }
        const file = `${String(n).padStart(2, '0')}-${name}${withSizes.length > 1 ? `-${w}x${hh}` : ''}.png`;
        if (img.isEmpty()) { check(`SHOT-${file}`, false, 'empty capture'); continue; }
        fs.writeFileSync(path.join(out, file), img.toPNG());
        const foot = await q<string>(`(() => { const f = [...document.querySelectorAll('.scrim .dlg-f .btn')].map(b => b.getBoundingClientRect()); if (!f.length) return 'no dialog footer'; const bt = Math.max(...f.map(x => x.bottom)); return bt <= innerHeight ? 'footer inside (' + Math.round(bt) + '/' + innerHeight + ')' : 'FOOTER CLIPPED (' + Math.round(bt) + '/' + innerHeight + ')'; })()`);
        const d = await q<string>(`(() => { const dl = document.querySelector('.scrim .dlg'); return dl ? 'dialog ' + dl.scrollHeight + '/' + dl.clientHeight : ''; })()`);
        log(`[${file}] ${tag()} | header: ${await hdr() || '-'} | heading: ${await h2() || '-'} | buttons: ${J(await btns())} | ${foot} ${d}`);
      }
    };
    const body = async (label: string): Promise<void> => { log(`    ${label}: ${(await text1('.scrim .dlg-b')).slice(0, 900)}`); };
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    const reauthText = () => q<string[]>(`(() => { const t = document.body.innerText; const hits = []; for (const m of t.matchAll(/re-?authoris\\w*/gi)) hits.push(m[0]); document.querySelectorAll('[title],[aria-label]').forEach(e => { const s = (e.getAttribute('title') || '') + ' ' + (e.getAttribute('aria-label') || ''); if (/re-?authoris/i.test(s)) hits.push('attr:' + s.trim()); }); return hits; })()`);

    check('OE-load', await until(20_000, () => loaded(h)) && await until(20_000, () => booted(h)));
    check('OE-plugins-shipped', h.host.registry.list().length >= 5, String(h.host.registry.list().length));
    log(`plugins loaded: ${h.host.registry.list().map(e => h.host.registry.manifestOf(e.id)?.name).join(', ')}`);
    // ---- step 1 to 5 ------------------------------------------------------------------------------------------------------------------------------
    check('OE-textsize', await until(15_000, async () => (await h2()) === 'Text size') && await stepIs(1));
    await body('textsize');
    await shot('textsize-step1', [[1280, 800], [960, 600]]);
    check('OE-welcome', await dlgBtn('Continue') && await stepIs(2) && (await h2()) === 'Welcome to EVE-Cyno');
    await body('welcome');
    await shot('welcome-step2', [[1280, 800], [960, 600]]);
    check('OE-to-3', await dlgBtn('Continue') && await stepIs(3));
    await body('plugins');
    log(`    plugin rows: ${J(await texts('.scrim .dlg .slab .hr'))}`);
    await shot('plugins-step3', [[1280, 800], [960, 600]]);
    check('OE-to-4', await dlgBtn('Continue') && await stepIs(4));
    const optTexts = () => texts('.scrim .dlg .opt');
    for (const [i, nm] of [[0, 'only-what-needed'], [1, 'all-read'], [2, 'everything']] as const) {
      await q<boolean>(`(document.querySelectorAll('.scrim .dlg .opt')[${i}].click(), true)`);
      await until(3_000, async () => (await text1('.scrim .dlg .opt.on b')).length > 0 && (await texts('.scrim .dlg .opt.on')).length === 1);
      log(`    options (selected: ${await text1('.scrim .dlg .opt.on b')}): ${J(await optTexts())}`);
      await body(`bundle-${nm}`);
      await shot(`esi-access-step4-${nm}`, i === 0 ? [[1280, 800], [960, 600]] : [[1280, 800]]);
    }
    // choose the default bundle for the walk (the strictest case for the re-authorisation check: the sign-in asks the plugins' own scopes)
    await q<boolean>(`(document.querySelectorAll('.scrim .dlg .opt')[0].click(), true)`);
    check('OE-to-5', await dlgBtn('Continue') && await stepIs(5) && (await h2()) === 'Add your characters');
    check('OE-scopes-listed', await until(5_000, async () => (await text1('.scrim .dlg .req .d')).length > 40));
    log(`    step 5 scope list: ${await text1('.scrim .dlg .req')}`);
    log(`    scopes asked by the sign-in: ${h.vault.addScopeIds().length}`);
    await shot('signin-step5-before', [[1280, 800], [960, 600]]);
    // ---- two sign-in rounds ----------------------------------------------------------------------------------------------------------------------
    const stamp = { addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' };
    const names = ['Pilot One', 'Pilot Two'];
    const signedIn: { id: number; name: string; scopes: string[]; addedAt: string; refreshedAt: string }[] = [];
    for (let r = 0; r < 2; r++) {
      const w0 = fake.waits().length;
      check(`OE-round-${r + 1}-start`, (r > 0 || await dlgBtn('Sign in')) && await until(8_000, () => Promise.resolve(r > 0 ? fake.waits().length >= 1 : fake.waits().length === w0 + 1)) && await until(5_000, async () => (await h2()) === 'Waiting for the browser'));
      await body(`wait-${r + 1}`);
      await shot(`browser-wait-round${r + 1}`, r === 0 ? [[1280, 800], [960, 600]] : [[1280, 800]]);
      const scopes = (fake.calls.filter(c => c.method === 'vault.beginAdd').at(-1)!.params as { scopes: string[] }).scopes;
      signedIn.push({ id: 90_000_001 + r, name: names[r], scopes, ...stamp });
      fake.vaultFull = [...signedIn];
      fake.finishWait(fake.waits().at(-1)!, { character: { id: 90_000_001 + r } });
      check(`OE-round-${r + 1}-result`, await until(8_000, async () => (await h2()) === 'Result'));
      await body(`result-${r + 1}`);
      await shot(`add-result-after-${r + 1}`, r === 0 ? [[1280, 800], [960, 600]] : [[1280, 800]]);
      if (r === 0) {
        check('OE-add-another', await dlgBtn('Add another character')); // this opens the next browser round at once (no Sign in step)
      }
    }
    check('OE-two-added', (await text1('.scrim .dlg .lead')).startsWith('2 added'), await text1('.scrim .dlg .lead'));
    log(`    result lead: ${await text1('.scrim .dlg .lead')}`);
    // ---- close, then each plugin permission prompt -----------------------------------------------------------------------------------------------
    check('OE-done', await dlgBtn('Done') && await until(8_000, () => Promise.resolve(h.onboarding.done())));
    let prompts = 0;
    for (let i = 0; i < 20; i++) {
      const ok = await until(i === 0 ? 10_000 : 3_000, () => Promise.resolve(h.prompts.current() !== null));
      if (!ok) break;
      const cur = h.prompts.current()!;
      await until(5_000, () => exists('.scrim .dlg'));
      prompts++;
      log(`    prompt ${prompts}: plugin=${h.host.registry.manifestOf(cur.pluginId)?.name ?? '?'} | ${await hdr()} | ${await h2()} | buttons ${J(await btns())}`);
      log(`      text: ${(await text1('.scrim .dlg-b')).slice(0, 700)}`);
      await shot(`prompt-${String(prompts).padStart(2, '0')}-${(h.host.registry.manifestOf(cur.pluginId)?.name ?? 'plugin').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);
      h.prompts.answer(cur.id, { decision: 'allow' });
      await sleep(500);
    }
    check('OE-prompts-seen', prompts > 0, String(prompts));
    await until(8_000, async () => !(await exists('.scrim')));
    await sleep(1_500);
    // ---- the assertion: nobody in Re-authorise --------------------------------------------------------------------------------------------------
    await h.vault.ensureScopes();
    await sleep(800);
    const qlen = h.vault.queue().length, rc = h.vault.reauthCount();
    const miss = h.vault.characters().map(c => c.missing.length);
    const statusRow = h.status.rows().some(r => r.id === 'vault.reauth');
    const hits = await reauthText();
    log(`NO-REAUTH ASSERTION: queue=${qlen} reauthCount=${rc} missing=${J(miss)} statusRow=${statusRow} pageHits=${J(hits)} cause=${J(h.vault.lastCause())}`);
    check('OE-no-reauth', qlen === 0 && rc === 0 && miss.every(m => m === 0) && !statusRow && hits.length === 0, `queue=${qlen} count=${rc} missing=${J(miss)} row=${statusRow} hits=${J(hits)}`);
    // ---- Home ---------------------------------------------------------------------------------------------------------------------------------------
    await q<boolean>(`(document.querySelector('.rail .ri.host[title="Home"]')?.click(), true)`);
    await until(8_000, () => exists('.tiles'));
    await sleep(1_200);
    log(`home tiles: ${J(await texts('.tile[data-id]'))}`);
    log(`home page hits for re-authorise: ${J(await reauthText())}`);
    await shot('home');
    // ---- Characters: more pilots so a reorder shows; rows, cards, keyboard and drag reorder -----------------------------------------------------------
    for (const k of [3, 4]) signedIn.push({ id: 90_000_000 + k, name: `Pilot ${['One', 'Two', 'Three', 'Four'][k - 1]}`, scopes: signedIn[0].scopes, ...stamp });
    fake.vaultFull = [...signedIn];
    await h.vault.init();
    await q<boolean>(`(document.querySelector('.rail .ri.host[title="Characters"]')?.click(), true)`);
    check('OE-characters-page', await until(8_000, async () => (await route()) === 'characters' && await exists('.fh .pname') && (await q<number>(`document.querySelectorAll('.orow[data-id]').length`)) === 4));
    await sleep(600);
    const rowNames = () => q<string[]>(`[...document.querySelectorAll('.orow[data-id]')].map(r => (r.textContent.match(/Pilot [A-Z][a-z]+/) || ['?'])[0])`);
    log(`characters rows: ${J(await rowNames())} | cells row 1: ${J(await texts('.orow[data-id] > *').then(a => a.slice(0, 8)))}`);
    log(`characters page re-authorise hits: ${J(await reauthText())}`);
    await shot('characters-rows');
    await q<boolean>(`(document.querySelector('.fh .seg2 span[title="Cards"]')?.click(), true)`);
    await until(5_000, () => exists('.card[data-id]'));
    await sleep(500);
    log(`characters cards: ${J(await q<string[]>(`[...document.querySelectorAll('.card[data-id]')].map(r => (r.textContent.match(/Pilot [A-Z][a-z]+/) || ['?'])[0])`))}`);
    await shot('characters-cards');
    await q<boolean>(`(document.querySelector('.fh .seg2 span[title="Rows"]')?.click(), true)`);
    await until(5_000, () => exists('.orow[data-id]'));
    const key = (keyCode: string): void => { wc().focus(); wc().sendInputEvent({ type: 'keyDown', keyCode }); wc().sendInputEvent({ type: 'keyUp', keyCode }); };
    const live = () => text1('.stl[role="status"]');
    const grip = (id: number) => `.orow[data-id="${id}"] .ogrip`;
    await q<boolean>(`(document.querySelector(${J(grip(90_000_001))})?.focus(), true)`);
    key('Space');
    await until(3_000, () => q<boolean>(`!!document.querySelector('.orow.lift')`));
    await shot('characters-reorder-key-lifted');
    log(`    live: ${await live()}`);
    key('Down'); await sleep(400);
    log(`    live: ${await live()} | rows: ${J(await rowNames())}`);
    await shot('characters-reorder-key-moved');
    key('Space'); await sleep(900);
    log(`    live after drop: ${await live()} | rows: ${J(await rowNames())}`);
    await shot('characters-reorder-key-dropped');
    // a real mouse drag: the last row's grip to the top
    {
      const last = (await q<number[]>(`[...document.querySelectorAll('.orow[data-id]')].map(r => Number(r.dataset.id))`)).at(-1)!;
      const first = (await q<number[]>(`[...document.querySelectorAll('.orow[data-id]')].map(r => Number(r.dataset.id))`))[0];
      const g = await centerOf(h, grip(last)); const t = await q<{ y: number } | null>(`(() => { const e = document.querySelector('.orow[data-id="${first}"]'); if (!e) return null; const r = e.getBoundingClientRect(); return { y: r.top + 4 }; })()`);
      if (g && t) {
        await pointerInput.move(h, g.x, g.y); await pointerInput.down(h, g.x, g.y);
        await pointerInput.glide(h, g.x, g.y, g.x, t.y);
        await shot('characters-reorder-drag-mid');
        log(`    drag hint: ${await text1('.fh .hint')}`);
        await pointerInput.up(h, g.x, t.y);
        await sleep(900);
        log(`    after drag: ${await live()} | rows: ${J(await rowNames())}`);
        await shot('characters-reorder-drag-dropped');
      } else check('OE-drag-geometry', false);
    }
    // ---- Settings > Characters ------------------------------------------------------------------------------------------------------------------------
    await q<boolean>(`(document.querySelector('.rail .ri.host[title="Settings"]')?.click(), true)`);
    await until(5_000, async () => ((await route()) ?? '').startsWith('settings:'));
    await q<boolean>(`(document.querySelector('.snav .si[data-page="characters"]')?.click(), true)`);
    check('OE-settings-characters', await until(5_000, async () => (await route()) === 'settings:characters'));
    await sleep(600);
    log(`settings > characters: ${J(await texts('.spage .opt'))} | headings: ${J(await texts('.spage h2, .spage h3, .spage .st'))}`);
    log(`settings page re-authorise hits: ${J(await reauthText())}`);
    await shot('settings-characters');
    log(`name guard leaks: ${leaks().length}`);
    if (leaks().length > 0) { failed.push('name guard'); console.log('FAIL name guard'); }
    log(`result: ${failed.length === 0 ? 'PASS' : 'FAIL ' + failed.join(', ')}; ${n} screens in ${out}`);
  } catch (e) {
    console.log('FAIL owner-eye crashed', String((e as Error)?.stack ?? e).replace(/Pilot [A-Z][a-z]+/g, '#'));
    failed.push('crash');
  }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true);
}
