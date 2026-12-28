// --test=owner-eye-scout-m46 (test builds only; OPT-IN, never a test.sh step): the screenshot walk of Map 1.3 (evecyno.map 1.3.0) with Thera 0.2.0.
// The real product (real PluginHost, real host Settings pane) on a throwaway profile, a fake SSO and the fake Data API (tools/thera-eye, scene m46). Fake data only.
//
// First-party trust: this walk writes NO install record and bypasses NO gate. scripts/owner-eye.sh runs tools/scout-m46-eye/seed.mjs BEFORE the host starts: it copies
// the shipped Map into a bundled root, the shipped Thera into the profile's installed folder with an install record (market/installed.json, firstParty) and a
// consumer without a record (tools/scout-m46-eye/probe). This file only reads those two roots from the environment and starts the product over them:
//   EVECYNO_M46_BUNDLED = the bundled root (Map), EVECYNO_TEST_USER_DATA = the profile (Thera, the probe, the record).
// The first-party verdict is read back (PluginHost.firstPartyExempt) and logged as a precondition; the walk fails when it is not what the seeding promised.
//   Run it with: scripts/owner-eye.sh scout-m46 [out-dir]
import { app } from 'electron';
import type { WebContents } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { done } from './testmodes';
import { ScriptedPrompter } from './grants';
import { clearWindowSpots, click, loaded, page, until, booted } from './testmode-ui';
import type { StartProduct } from './testmode-tray';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const THERA = 'dev.evecyno.thera';
const MAP = 'dev.evecyno.map';
const PROBE = 'org.example.m46probe';
const CAT = 'dev.evecyno.theme.catppuccin';
const TRUST = 'connections are accepted only from built-in or first-party plugins';
const WIDE = { w: 1280, h: 900 };

export async function runScoutM46EyeTest(start: StartProduct): Promise<void> {
  const out = path.resolve(process.env.EVECYNO_OWNER_EYE_OUT || path.join(__dirname, '..', '..', 'tmp', 'owner-eye-scout-m46'));
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (/\.png$/.test(f) || f === 'index.md' || f === 'log.txt') fs.rmSync(path.join(out, f));
  const log = (s: string): void => { fs.appendFileSync(path.join(out, 'log.txt'), s + '\n'); console.log('EYE ' + s); };
  const problems: string[] = [];
  const steps: { n: string; must: string; files: string[] }[] = [];
  let failed = 0;
  const writeIndex = (): void => {
    const lines = ['# SCOUT M4-M6: owner-eye walk of Map 1.3 and Thera 0.2', '', 'Fake data only. Each state is shot dark (Cyno) and light (Catppuccin Latte): `NN-slug-<dark|light>.png`.', ''];
    for (const s of steps) lines.push(`## ${s.n}`, '', `Must show: ${s.must}`, '', ...s.files.map(x => `- ${x}`), '');
    if (problems.length > 0) lines.push('## Failed or not captured', '', ...problems.map(x => `- ${x}`), '');
    fs.writeFileSync(path.join(out, 'index.md'), lines.join('\n'));
  };
  const timer = setTimeout(() => { log('TIMEOUT'); writeIndex(); done(false, 'timeout'); }, Number(process.env.EVECYNO_EYE_LIMIT_MS || 1_500_000));
  const ck = (name: string, ok: boolean, extra = ''): boolean => {
    log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ': ' + extra.slice(0, 300) : ''}`);
    if (!ok) { failed++; problems.push(`${name}${extra ? ` (${extra.slice(0, 160)})` : ''}`); }
    return ok;
  };
  try {
    clearWindowSpots();
    const bundled = process.env.EVECYNO_M46_BUNDLED ?? '';
    const userData = app.getPath('userData');
    const installedDir = path.join(userData, 'plugins', 'installed');
    const api = (process.env.EVECYNO_TEST_DATAAPI_BASE ?? '').replace(/\/$/, '');
    if (bundled === '' || !fs.existsSync(path.join(bundled, MAP, 'plugin.json')) || !fs.existsSync(path.join(installedDir, THERA, 'plugin.json')) || api === '') {
      log('FAIL the seeding is missing (scripts/owner-eye.sh scout-m46 runs tools/scout-m46-eye/seed.mjs first)');
      clearTimeout(timer); done(false, 'not seeded'); return;
    }
    const scene = async (body: object): Promise<void> => {
      const r = await fetch(`${api}/__control`, { method: 'POST', body: J(body) });
      if (!r.ok) throw new Error(`the fake refused ${J(body)} (${r.status})`);
    };
    await scene({ scene: 'm46', delayMs: 0 });

    const h = await start({ hidden: false, dirs: [bundled, installedDir], installedDir, prompter: new ScriptedPrompter([{ decision: 'allow' }]), openExternal: async () => {}, esiGet: async () => ({ status: 404, body: null } as never) });
    h.toasts.setSnapshot(async () => null);
    const host = h.host;
    const q = <T>(js: string) => page<T>(h, js);
    const wait = (fn: () => Promise<boolean> | boolean, ms = 15_000) => until(ms, fn);
    if (!(await wait(() => loaded(h), 30_000)) || !(await wait(() => booted(h), 30_000))) throw new Error('the host page did not load');
    h.main()!.setBounds({ x: 40, y: 40, width: WIDE.w, height: WIDE.h });
    await sleep(750);

    // ---- look: scheme ------------------------------------------------------------------------------------------------------------------------------------
    const LATTE = `pkg:${CAT}/latte`;
    let scheme: 'dark' | 'light' = 'dark';
    const setScheme = async (s: 'dark' | 'light'): Promise<void> => {
      if (scheme === s) return;
      if (s === 'light' && !h.themes.list().some(p => p.id === CAT)) await h.appearance.addBundled(CAT);
      const t = s === 'dark' ? 'cyno' : LATTE;
      await h.appearance.set({ theme: t });
      await until(4_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === t);
      scheme = s;
      await sleep(900);
    };
    let n = 0;
    type Which = 'host' | string;
    const capture = async (which: Which): Promise<Buffer> => {
      for (let i = 0; i < 20; i++) {
        const wc: WebContents | undefined = which === 'host' ? h.mainWindow.hostView()?.webContents : host.viewOf(which)?.webContents;
        if (wc && !wc.isDestroyed()) { const img = await wc.capturePage(); if (!img.isEmpty()) return img.toPNG(); }
        await sleep(150);
      }
      throw new Error(`no picture of ${which}`);
    };
    /** Photographs the current state in both schemes (the second scheme switch is undone, so the state stays the same). */
    const shot = async (slug: string, must: string, which: Which): Promise<void> => {
      n++;
      const id = String(n).padStart(2, '0');
      const files: string[] = [];
      for (const s of ['dark', 'light'] as const) {
        try {
          await setScheme(s);
          const file = `${id}-${slug}-${s}.png`;
          fs.writeFileSync(path.join(out, file), await capture(which));
          files.push(file);
        } catch (e) { problems.push(`${id} ${slug} ${s}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      await setScheme('dark');
      steps.push({ n: `${id} ${slug}`, must, files });
    };
    const evalMap = <T>(js: string) => host.evalIn(MAP, js) as Promise<T>;
    const evalThera = <T>(js: string) => host.evalIn(THERA, js) as Promise<T>;
    const mapQ = <T>(expr: string) => evalMap<T | null>(`(() => { try { return (${expr}); } catch { return null; } })()`);
    const theraQ = <T>(expr: string) => evalThera<T | null>(`(() => { try { return (${expr}); } catch { return null; } })()`);
    const showPlugin = async (id: string): Promise<void> => {
      await q<boolean>(`(() => { const e = document.querySelector('.rail .ri[data-id="${id}"]'); if (!e) return false; e.click(); return true; })()`);
      await sleep(900);
      const b = h.main()!.getContentBounds();
      host.viewOf(id)?.setBounds({ x: 0, y: 0, width: b.width, height: b.height });
    };

    // ---- preconditions (read only) ---------------------------------------------------------------------------------------------------------------------------
    await wait(() => host.isReady(THERA), 60_000);
    ck('precondition: Thera is first-party through the seeded install record', host.registry.firstPartyExempt(THERA) === true);
    ck('precondition: the probe consumer is not first-party and not built-in', host.registry.firstPartyExempt(PROBE) === false);
    ck('precondition: no record of the probe in market/installed.json', !/m46probe/.test(fs.readFileSync(path.join(userData, 'market', 'installed.json'), 'utf8')));

    // ---- host Settings: the Thera page ---------------------------------------------------------------------------------------------------------------------
    const openSettings = async (): Promise<boolean> => {
      await click(h, '.rail .ri.host[title="Settings"]');
      if (!(await wait(async () => (await q<boolean>(`!!document.querySelector('.snav .si[data-page="plugins"]')`)) === true))) return false;
      await click(h, '.snav .si[data-page="plugins"]');
      if (!(await wait(async () => (await q<boolean>(`!!document.querySelector('.spage .tbl > div[data-plugin]')`)) === true))) return false;
      await click(h, `.spage .tbl > div[data-plugin="${THERA}"][data-col="act"] .btn[aria-label^="Settings of"]`);
      return wait(async () => (await q<boolean>(`!!document.querySelector('.spage .sph .pname, .spage .hp-t')`)) === true);
    };
    ck('Settings: the Thera settings page opens', await openSettings());
    await sleep(600);
    const rowsOf = () => q<{ label: string; help: string; kind: string; value: string }[]>(`[...document.querySelectorAll('.spage .fld')].map(f => { const c = f.querySelector('.tog,.sel,input,[role=radiogroup]'); const sel = f.querySelector('.sel'); const tog = f.querySelector('.tog'); const inp = f.querySelector('input'); return { label: f.querySelector('.fl b')?.textContent.trim() ?? '', help: f.querySelector('.hlp')?.textContent.trim() ?? '', kind: tog ? 'toggle' : sel ? 'select' : inp ? 'number' : c ? 'other' : 'none', value: tog ? tog.getAttribute('aria-checked') : sel ? sel.textContent.trim() : inp ? inp.value : '' }; })`);
    let rows = (await rowsOf()) ?? [];
    log('ROWS ' + J(rows));
    const want = ['Propose routes', 'Minimum saving', 'Allow end of life', 'Ship size'];
    ck('step 1: the four proposal rows come first, in order', J(rows.slice(0, 4).map(r => r.label)) === J(want), rows.slice(0, 4).map(r => r.label).join(' | '));
    ck('step 1: every proposal row has a help text', rows.slice(0, 4).every(r => r.help !== ''), rows.slice(0, 4).map(r => r.help.length).join(','));
    ck('step 1: switch states (Propose routes on, Allow end of life off)', rows[0]?.kind === 'toggle' && rows[0]?.value === 'true' && rows[2]?.kind === 'toggle' && rows[2]?.value === 'false', `${rows[0]?.value} ${rows[2]?.value}`);
    log(`INFO the Settings pane draws ${rows.length} Thera rows: ${rows.map(r => r.label).join(' | ')}`);
    await shot('settings-thera-defaults', 'the Thera Settings page: Propose routes (On), Minimum saving, Allow end of life (Off), Ship size, each with its help text, then the other Thera rows', 'host');
    // the ship size menu, opened
    await click(h, '.spage .sel[aria-label="Ship size"]');
    await sleep(500);
    const items = (await q<string[]>(`[...document.querySelectorAll('.menu .mi')].map(e => e.textContent.trim())`)) ?? [];
    log('SHIPMENU ' + J(items));
    ck('step 1: Ship size lists Small .. Capital in order', /^Small.*Medium.*Large.*Extra large.*Capital/i.test(items.join('|')) || (items.length === 5 && /small/i.test(items[0]) && /capital/i.test(items[4])), items.join(' | '));
    await shot('settings-ship-size-menu', 'the Ship size menu open: five sizes from Small to Capital', 'host');

    // ---- step 2: a change reaches the Map policy ---------------------------------------------------------------------------------------------------------------
    await q<boolean>(`(() => { const m = [...document.querySelectorAll('.menu .mi')].find(e => /^medium/i.test(e.textContent.trim())); if (!m) return false; m.click(); return true; })()`);
    await sleep(400);
    const setNumber = (label: string, v: number) => q<boolean>(`(() => { const f = [...document.querySelectorAll('.spage .fld')].find(f => f.querySelector('.fl b')?.textContent.trim() === ${J(label)}); const i = f?.querySelector('input'); if (!i) return false; i.focus(); i.value = ${J(String(v))}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    ck('step 2: Minimum saving field takes 13', (await setNumber('Minimum saving', 13)) === true);
    await sleep(300);
    const saved = await q<boolean>(`(() => { const b = [...document.querySelectorAll('.spage button, .spage .btn')].find(e => /^save/i.test(e.textContent.trim())); if (!b) return false; b.click(); return true; })()`);
    ck('step 2: the Save button is there and pressed', saved === true);
    await sleep(1_500);
    rows = (await rowsOf()) ?? [];
    ck('step 2: Ship size reads Medium and Minimum saving 13 after Save', /medium/i.test(rows[3]?.value ?? '') && rows[1]?.value === '13', `${rows[3]?.value} / ${rows[1]?.value}`);
    await shot('settings-thera-changed', 'Ship size Medium, Minimum saving 13, saved', 'host');

    // ---- step 3: the Thera page -----------------------------------------------------------------------------------------------------------------------------
    await showPlugin(THERA);
    await host.restart(THERA).catch(() => undefined);
    await wait(async () => host.isReady(THERA) && (await theraQ<boolean>(`!!document.querySelector('[data-t="band"]')`)) === true, 60_000);
    await wait(async () => ((await theraQ<number>(`document.querySelectorAll('[data-t="row"]').length`)) ?? 0) > 0, 30_000);
    await showPlugin(THERA);
    const tt = async () => (await theraQ<string>('document.body.innerText')) ?? '';
    ck('step 3: no ship select in the filter bar', (await theraQ<boolean>(`!document.querySelector('[data-t="filter-ship"]')`)) === true);
    const fits = (await theraQ<string>(`document.querySelector('[data-t="filter-fits"]')?.closest('label')?.textContent.trim()`)) ?? '';
    ck('step 3: the label reads Fits my ship (Medium) after the Settings change', /Fits my ship \(Medium\)/.test(fits), fits);
    ck('step 3: the one plain settings line', (await tt()).includes('Route proposal settings are in Settings, under Thera and Turnur connections.'), (await theraQ<string>(`document.querySelector('[data-t="settings-line"]')?.textContent`)) ?? 'none');
    await shot('thera-page-medium', 'Thera list with two connections, no ship select, "Fits my ship (Medium)" and the one line pointing at Settings', THERA);

    // ---- Map: connections arrived, Layers source row ---------------------------------------------------------------------------------------------------------
    await showPlugin(MAP);
    await wait(async () => (await mapQ<boolean>(`!!document.querySelector('[data-t="btn-layers"]')`)) === true, 30_000);
    const openLayers = async () => { await mapQ<boolean>(`(() => { const b = document.querySelector('[data-t="btn-layers"]'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); return true; })()`); await sleep(500); };
    await openLayers();
    const got = await wait(async () => (await mapQ<boolean>(`!!document.querySelector('[data-t~="layer-source"]')`)) === true, 20_000);
    ck('step 6: the connections source row is on the Layers panel', got);
    const rowTxt = async () => (await mapQ<string>(`document.querySelector('[data-t~="layer-source"] .map-layer-meta')?.textContent.trim()`)) ?? '';
    ck('step 6: the source row names a count', /^\d+ connection/.test(await rowTxt()), await rowTxt());
    await shot('layers-source-row', 'Layers panel: the Thera connections source row with the credit, "2 connections" and a hide button', MAP);
    // keyboard focus survives a data push
    const focused = await mapQ<boolean>(`(() => { const b = document.querySelector('[data-t="layer-source-hide"]'); if (!b) return false; b.focus(); return document.activeElement === b; })()`);
    ck('step 6: the hide button takes keyboard focus', focused === true);
    await scene({ scene: 'm46' });
    await evalThera<boolean>(`(() => { const b = document.querySelector('[data-t="band"] button'); if (b) b.click(); return true; })()`).catch(() => undefined);
    await sleep(2_500);
    const still = await mapQ<boolean>(`document.activeElement === document.querySelector('[data-t="layer-source-hide"]')`);
    ck('step 6: focus is still on the hide button after a data push', still === true);
    // hide toggle
    await mapQ<boolean>(`(() => { document.querySelector('[data-t="layer-source-hide"]').click(); return true; })()`);
    await sleep(500);
    ck('step 6: hide toggle marks the row hidden', /hidden/.test(await rowTxt()), await rowTxt());
    await shot('layers-source-hidden', 'the source row hidden: "hidden" in the count text and the note about no lines, markers or proposals', MAP);
    await mapQ<boolean>(`(() => { document.querySelector('[data-t="layer-source-hide"]').click(); return true; })()`);
    await sleep(400);
    ck('step 6: show again restores the row', !/hidden/.test(await rowTxt()), await rowTxt());

    // ---- routes ------------------------------------------------------------------------------------------------------------------------------------------------------
    const openRoute = async () => { await mapQ<boolean>(`(() => { const b = document.querySelector('[data-t="btn-route"]'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); return true; })()`); await sleep(500); };
    const setVal = (t: string, v: string) => mapQ<boolean>(`(() => { const e = document.querySelector('[data-t="${t}"]'); e.value = ${J(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); e.dispatchEvent(new Event('blur')); return true; })()`);   // a user leaves the field (Tab or a click on Find route): the suggestion list closes on blur
    const clearAvoid = () => mapQ<boolean>(`(() => { for (const b of [...document.querySelectorAll('[data-t="route-avoid-remove"]')]) b.click(); return true; })()`);
    const addAvoid = async (name: string) => { await mapQ<boolean>(`(() => { const e = document.querySelector('[data-t="route-avoid-add"]'); e.focus(); e.value = ${J(name)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`); await sleep(300); };
    const run = async (from: string, to: string) => { await setVal('route-from', from); await setVal('route-to', to); await mapQ<boolean>(`(() => { document.querySelector('[data-t="route-go"]').click(); return true; })()`); await sleep(1_500); };
    const prop = () => mapQ<{ state: string; text: string } | null>(`(() => { const p = document.querySelector('[data-t="proposal"]'); return p ? { state: p.getAttribute('data-state'), text: p.querySelector('.map-prop-text')?.textContent.trim() ?? '' } : null; })()`);
    const press = (t: string) => mapQ<boolean>(`(() => { const b = document.querySelector('[data-t="${t}"]'); if (!b) return false; b.click(); return true; })()`);
    const none = () => mapQ<string>(`(() => { const e = document.querySelector('[data-t="route-none"]'); return e && !e.hidden ? e.textContent.trim() : ''; })()`);

    // step 2: Minimum saving 13 (set in Settings above) must keep the saving-12 proposal away
    await openRoute();
    await run('Tanoo', 'Nardiarang');
    let p = await prop();
    ck('step 2: Minimum saving 13 reached the Map (saving 12 is not offered)', p === null || p.state !== 'offer', J(p));
    await press('route-clear'); await sleep(300);
    // restore the default saving first through the real form
    const backToSettings = await openSettings();
    await setNumber('Minimum saving', 5); await sleep(300);
    await q<boolean>(`(() => { const b = [...document.querySelectorAll('.spage button, .spage .btn')].find(e => /^save/i.test(e.textContent.trim())); if (!b) return false; b.click(); return true; })()`);
    await sleep(1_500);
    ck('step 2: Minimum saving back to 5 through the form', backToSettings);
    await showPlugin(MAP); await openRoute();
    await run('Tanoo', 'Nardiarang');
    p = await prop();
    ck('step 2: the proposal is back at Minimum saving 5', p?.state === 'offer', J(p));
    // step 4: gate route with a saving (the proposal above is already on screen at Minimum saving 5)
    p = await prop();
    log('PROPOSAL ' + J(p));
    ck('step 4: the one-line proposal with the saving', p?.state === 'offer' && /^Via Thera: \d+ jumps instead of \d+ \(wormholes, as of \d\d:\d\d UTC\)/.test(p.text), p?.text ?? 'none');
    await shot('route-proposal-offer', 'route panel: gate route Tanoo to Nardiarang and the one-line proposal "Via Thera: N jumps instead of M (wormholes, as of HH:MM UTC)" with Show and Not now', MAP);
    ck('step 4: Show draws the proposal', (await press('proposal-show')) === true);
    await sleep(800);
    p = await prop();
    const steps2 = (await mapQ<number>(`document.querySelectorAll('[data-t="step"]').length`)) ?? 0;
    ck('step 4: showing state lists steps with wormhole legs', p?.state === 'showing' && steps2 > 0, `${p?.state} steps=${steps2}`);
    const sendN = (await mapQ<number>(`document.querySelectorAll('[data-t="step-send-next"]').length`)) ?? 0, setN = (await mapQ<number>(`document.querySelectorAll('[data-t="step-set"], .map-step-act').length`)) ?? 0;
    ck('step 4: one Send next leg under the list and no button of its own on a step', sendN === 1 && setN === 0, `send=${sendN} perStep=${setN}`);
    await mapQ<boolean>(`(() => { [...document.querySelectorAll('.map-prop-reason')].pop()?.scrollIntoView({ block: 'end' }); return true; })()`); await sleep(300);
    await shot('route-proposal-showing', 'the wormhole route shown, panel scrolled to the end of the step list: the steps (done ones muted, none with a button), the one [Send next leg] with its sub-line, the wormhole-entry note', MAP);
    await press('route-clear'); await sleep(300);
    // step 5: connection-only pair
    await addAvoid('Cleyd'); await addAvoid('Tarta');
    await run('Tanoo', 'Vecamia');
    p = await prop();
    log('PROPOSAL-CONN ' + J(p));
    ck('step 5: connection-only pair offers "No gate route. Via Thera: N jumps (...)"', p?.state === 'offer' && /^No gate route\. Via Thera: \d+ jumps \(wormholes, as of \d\d:\d\d UTC\)/.test(p.text), p?.text ?? 'none');
    await shot('route-connection-only-offer', 'every gate neighbour of Vecamia avoided: "No gate route. Via Thera: N jumps (wormholes, as of HH:MM UTC)" with Show and Not now', MAP);
    await press('proposal-no'); await sleep(500);
    p = await prop();
    const head = (await none()) || ((await mapQ<string>(`document.querySelector('[data-t="route-none"]')?.textContent.trim()`)) ?? '');
    ck('step 5: Not now gives "No gate route" and an Undo', p?.state === 'dismissed' && /No gate route/.test(head), `${p?.state} / ${head}`);
    await shot('route-connection-only-dismissed', 'after Not now: "No gate route" and Undo', MAP);
    await press('proposal-undo'); await sleep(500);
    p = await prop();
    ck('step 5: Undo brings the offer back', p?.state === 'offer', J(p));
    // neither route: also avoid the Odatrik exit
    await addAvoid('Odatrik');
    await run('Tanoo', 'Vecamia');
    p = await prop();
    const head2 = (await none()) || ((await mapQ<string>(`document.querySelector('[data-t="route-none"]')?.textContent.trim()`)) ?? '');
    log('NEITHER ' + J({ p, head2 }));
    ck('step 5: no gate route and no connection route gives "No route"', (p === null || p.state !== 'offer') && /No route/.test(head2) && !/No gate route/.test(head2), `${J(p)} / ${head2}`);
    await shot('route-neither', 'no gate route and no connection route: plain "No route", no proposal', MAP);
    await clearAvoid();

    // ---- step 7: a non-first-party consumer is refused -------------------------------------------------------------------------------------------------------
    await wait(() => host.isReady(PROBE), 30_000);
    const params = { asOf: Date.now(), credit: 'probe', policy: { propose: true, maxShip: 'medium', allowEol: false, minSaving: 5, penalty: 1, minutesPerJump: 1, bufferMin: 30 }, connections: [{ id: 'x-1', hub: 'thera', system: 30002509, sigHub: 'AAA-111', sigExit: 'BBB-222', maxShip: 'xlarge', eol: false, expiresAt: Date.now() + 3_600_000 }] };
    const res = await host.evalIn(PROBE, `(async () => { try { const r = await globalThis.eveCyno.services.call({ interface: 'evecyno.map', method: 'setConnections', params: ${J(params)} }); return { ok: true, r }; } catch (e) { return { ok: false, code: e && e.code, message: String(e && e.message || e) }; } })()`).catch(e => ({ ok: false, code: 'eval', message: String(e) })) as { ok: boolean; code?: string; message?: string };
    log('PROBE ' + J(res));
    // Map throws { code: 'bad_params' } from the trust gate; the consumer sees the refusal with Map's message but code 'internal' (a provider's synchronous throw crosses the
    // plugin preload without its code). Asserted as observed, and the code is logged as a finding, never patched around in the host.
    ck('step 7: the probe consumer calling setConnections is refused with the trust message', res.ok === false && (res.message ?? '').includes(TRUST), J(res));
    log(`NOTE step 7: the code the consumer sees is '${res.code}' (Map throws bad_params)`);
    const srcs = (await mapQ<string[]>(`[...document.querySelectorAll('[data-t="layer-source-id"]')].map(e => e.textContent.trim())`)) ?? [];
    ck('step 7: no source row came from the probe', !srcs.some(s => /m46probe/.test(s)), srcs.join(','));
  } catch (e) {
    ck('walk ran to the end', false, e instanceof Error ? e.stack ?? e.message : String(e));
  }
  clearTimeout(timer);
  writeIndex();
  log(`SUMMARY failed=${failed}`);
  done(failed === 0, failed === 0 ? '' : `${failed} checks failed`);
}
