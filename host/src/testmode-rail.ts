// --test=ui-rail (test builds only): the sweep of a layout mode change. The rail's toggle and a resize across a band edge both change the mode of
// Home and of every main-window page (narrow, g3, g4), and neither may cost the page anything: for each scene (a page with typed input, an open
// confirm or dialog, a field with the focus and a scrolled page) every switch must keep the values, the confirm, the focus (the same node, with no
// blur in between: a blur commits a cap or a turns field), the caret and the scroll position, and the page must be drawn as one that opened in
// that mode (`SW-<scene>-fresh`; `-narrow-first` is the page mounted narrow and widened). Switches: the toggle by keyboard (Enter twice) and
// by mouse, the toggle while a field keeps the focus, a resize across 1199/1200 with the rail closed, across 1347/1348 with it open, and across
// 1599/1600. What a scene promises (typed text, caret, open confirm, scroll) is checked before the switch, so no check passes on an empty page.
// `SW-<page>-loading`: the page's first load lands after the switch; `SW-<scene>-refresh`: its data changes between two switches. `SW-popup-*`: an open
// menu or hover card closes with the switch; the palette and the notification panel stay over a resize (they hang at nothing the page redraws). Pilots are fakes behind a scripted vault and a fake ESI (nameguard knows them); nothing here prints a name or an id.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, screen } from 'electron';
import type { Rect } from '@eve-cyno/plugin-api';
import { ScriptedPrompter, ensureGrant } from './grants';
import { FakeCynod } from './hostapi/fakecynod';
import { registerUpdatesUi } from './hostui/updates';
import { TEST_BUILD } from './buildinfo';
import { MarketClient } from './market/client';
import type { IndexState, PluginUpdatesView } from '../shared/hostui';
import { appMarketDeps, marketDir } from './market/wire';
import { installNameGuard } from './nameguard';
import type { EsiGet } from './presence';
import esiScopes from './schemas/esi-scopes.json';
import { BOARD, MANY, copyFixture } from './testmode-home';
import { fakeBackend } from './testmode-hotkeys';
import type { StartProduct } from './testmode-tray';
import { startFake, type Fake } from './testmode-updater';
import type { Updater } from './updater/updater';
import { CID, PILOT_NUMBERS, booted, bounded, centerOf as centerOfPage, clearUninstallRecords, clearWindowSpots, click as clickPage, clickG as clickGPage, loaded, mouse, page, pageG, reporter, until } from './testmode-ui';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const FIX = (id: string): string => path.join(__dirname, '..', 'test', 'fixtures', 'plugins', id);
const onPrimary = (b: Rect): Rect => { const wa = screen.getPrimaryDisplay().workArea; return { ...b, x: wa.x + b.x, y: wa.y + b.y }; };
const TOGGLE = '.rail .ri.rail-toggle';
/** The window is as low as it goes, so the pages have something to scroll. */
const HEIGHT = 600;
/** What a page must still have after a switch, as the page itself shows it. Sorted: a mode may put the same slabs in another order. `dom` is the whole
 *  drawing, without the class `sc`, which follows a scroll event of its own. */
const PROBE = `(() => {
  const s = window.__sweep, a = document.activeElement;
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const roots = [...document.querySelectorAll('.main, .win > .scrim')];
  const all = sel => roots.flatMap(r => [...r.querySelectorAll(sel)]);
  return {
    route: document.querySelector('.main').dataset.route,
    values: all('input, textarea').map(i => (i.dataset.focus ?? i.getAttribute('aria-label') ?? i.placeholder) + '=' + (i.type === 'checkbox' || i.type === 'radio' ? i.checked : i.value)).sort(),
    ticks: all('.chk').map(c => (c.dataset.focus ?? '') + c.classList.contains('on')).sort(),
    open: all('.cfm, .cfm-in, .dlg, .relnotes').map(e => e.textContent.trim().replace(/\\s+/g, ' ')).sort(),
    heads: all('.spage h1').filter(shown).map(e => e.textContent),
    focus: a === document.querySelector('${TOGGLE}') ? 'toggle' : a && a !== document.body ? (s.el === a ? 'same' : 'other:' + (a.dataset.focus ?? a.className)) : 'none',
    caret: s.el && s.el.selectionStart !== undefined && s.el === a ? [s.el.selectionStart, s.el.selectionEnd] : null,
    text: !!s.el && s.el.matches('textarea, input') && !['number', 'checkbox', 'radio'].includes(s.el.type),
    alive: !!s.el && s.el.isConnected,
    blurs: s.blurs,
    dom: roots.flatMap(r => [...r.querySelectorAll('*')]).filter(e => !e.closest('svg') || e.tagName === 'svg').map(e => e.tagName.toLowerCase() + '.' + [...e.classList].filter(c => c !== 'sc').sort().join('.') + (e.hidden ? '[hidden]' : '') + (e.style.cssText ? '{' + e.style.cssText + '}' : '')
      + ' ' + [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.data.trim()).join('|').replace(/\\d+/g, '#')),
    top: s.box.isConnected ? s.box.scrollTop : -1, max: s.box.scrollHeight - s.box.clientHeight,
  };
})()`;
type Probe = { route: string; values: string[]; ticks: string[]; open: string[]; heads: string[]; focus: string; caret: (number | null)[] | null; text: boolean; alive: boolean; blurs: number; dom: string[]; top: number; max: number };

/** A drawing without the marks of the focused element, which gave its focus away: a field's ring, and the hint of the tile board that names the keys of a focused tile. */
const noRing = (dom: string[]): string[] => dom.filter(e => !/^span\.(hint (Move with|Drag tiles)|kbd Alt)/.test(e)).map(e => e.replace(/^(\w+)\.f\.inp\b/, '$1.inp'));

/** Where two drawings of a page differ (markup, classes, inline styles and text; numbers may move on), or null. */
function differ(a: string[], b: string[]): string | null {
  const off = Array.from({ length: Math.max(a.length, b.length) }, (_, n) => n).filter(n => a[n] !== b[n]);
  return off.length === 0 ? null : `${off.length} of ${a.length}/${b.length}: ${off.slice(0, 3).map(n => `${n} ${J(a[n])} -> ${J(b[n])}`).join(', ')}`;
}

/**
 * One page in the state a switch must not cost. `modal`: a dialog holds the rest inert, so the rail's toggle cannot be used (resize only).
 * `commits`: leaving the field saves it and the page draws the saved value, so where the switch takes the focus only the value must stay, not the node.
 * What the scene has before a switch, checked there: `typed` (these values stand in fields), `confirm` (a confirm, dialog or the notes are open), and
 * a page scrolled by 60 px or to its end, or `still`: too short to scroll in some width. `change`: real new data for the page (`undo` takes it back).
 */
interface Scene {
  name: string; open: () => Promise<boolean>; focus: string; scroller?: string; modal?: true; commits?: true; wide: string; narrow: string;
  typed?: () => string[]; confirm?: true; still?: true; change?: () => Promise<unknown>; undo?: () => Promise<unknown>;
}

/** What a scene lacks of the state its switch must keep, in words: a check on a page without it proves nothing. */
function missing(s: Scene, was: Probe): string[] {
  const out: string[] = [];
  if (was.focus !== 'same') out.push(`focus ${was.focus}`);
  for (const v of s.typed?.() ?? []) if (!was.values.some(x => x.endsWith(`=${v}`))) out.push(`not typed ${v}`);
  if (was.text && !(was.caret && (was.caret[1] ?? 0) > (was.caret[0] ?? 0))) out.push(`caret ${J(was.caret)}`);
  if (s.confirm && was.open.length === 0) out.push('nothing open');
  if (!(s.still && was.max < 60) && (was.top === 0 || was.top !== Math.min(60, was.max))) out.push(`scroll ${was.top} of ${was.max}`);
  return out;
}

export async function runUiRailTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const report = reporter(failed);
  const check = (name: string, ok: boolean, extra = ''): void => report(name, ok, extra.replace(/Pilot [A-Z][a-z]+|90{6}\d\d/g, '#'));
  const leaks = installNameGuard();
  // The steps of one run share the profile. What this one leaves would reach the next: ui-market serves an index older than the one seeded here, which is a rollback.
  const clean = (): void => { const dir = app.getPath('userData'); for (const f of [path.join(dir, 'ai'), path.join(dir, 'vault-settings.json'), marketDir(dir)]) fs.rmSync(f, { recursive: true, force: true }); };
  const end = (ok: boolean, why: string): void => { clearTimeout(timer); clean(); done(ok, why); };
  const timer = setTimeout(() => end(false, 'timeout'), 840_000);
  let index: Fake | null = null;
  let serve = async (_listing: string): Promise<void> => {};
  try {
    clearWindowSpots();
    clearUninstallRecords();
    clean();
    const run = Date.now().toString(36);
    // A verified Marketplace list, long enough to scroll: the rail shows the page's item only while the host holds one.
    const market = fs.existsSync(path.join(app.getAppPath(), 'test', 'fake-release', 'server.mjs')); // not in a packaged run
    if (market) {
      index = await startFake();
      const { base } = index, stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
      let age = 3_600_000;
      serve = async (listing: string): Promise<void> => {
        const generated = stamp(Date.now() - age); // each list is newer than the one before
        age -= 600_000;
        const plugins = Array.from({ length: 24 }, (_, n) => ({
          id: `dev.evecyno.test.sweep${n}`, type: 'plugin', name: `${listing} ${n + 1}`, author: 'Sweep Author', summary: 'A listing.', description: 'A listing.', categories: ['tools'], source: null,
          versions: [{ version: '1.0.0', released: '2026-10-01', changes: '', archive: { url: `${base}/v1/archives/s${n}.zip`, sha256: crypto.createHash('sha256').update(String(n)).digest('hex'), size: 1 }, engines: '^1.0.0', permissions: {} }],
        }));
        await index!.control({ index: { head: { schema: 1, generated, expires: stamp(Date.now() + 60 * 86_400_000) }, catalog: { schema: 1, generated, plugins, revoked: [] }, archives: {}, shots: {} } });
      };
      await serve('Typed listing');
      process.env.EVECYNO_TEST_INDEX_URL = `${base}/v1/index.json`;
      const seed = new MarketClient(appMarketDeps({ version: app.getVersion(), userData: app.getPath('userData'), testBuild: TEST_BUILD, env: process.env }));
      seed.load();
      const s = await seed.checkNow();
      seed.stop();
      check('SW-market-list', s.phase === 'ok', J(s));
    } else console.log('SKIP SW-market: the fake release server is not here (a packaged run)');
    const installed = mkTemp('evecyno-installed-');
    const install = (fixture: string, name: string, change: Record<string, unknown> = {}): string => {
      const id = `dev.evecyno.test.${name}${run}`, dir = path.join(installed, id), f = path.join(dir, 'plugin.json');
      fs.cpSync(FIX(fixture), dir, { recursive: true });
      fs.writeFileSync(f, J({ ...JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>, id, name: `Sweep ${name}`, ...change }));
      return id;
    };
    const PRIV = install('dev.evecyno.test.privacy', 'priv'), FORM = install('dev.evecyno.test.settings', 'form');
    const AI = install('dev.evecyno.test.ai', 'ai', { contributes: { services: [{ id: 'evecyno.aichat', version: '1.0.0', methods: { ask: { params: { type: 'object' }, result: { type: 'object' } } } }] } });
    const MC = 'dev.evecyno.test.multiclient';
    const stamp = { addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' };
    const pilots = PILOT_NUMBERS.map((_, i) => i + 1).map(n => ({ id: CID(n), name: `Pilot ${PILOT_NUMBERS[n - 1]}`, scopes: esiScopes.standard as string[], ...stamp }));
    const fake = new FakeCynod();
    fake.vaultFull = [...pilots];
    const secrets = new Map<string, string>();
    const at = (p: unknown): string => { const { ns, id } = p as { ns: string; id: string }; return `${ns}:${id}`; };
    fake.handlers['vault.secretGet'] = p => { const value = secrets.get(at(p)); return value === undefined ? null : { value }; };
    fake.handlers['vault.secretSet'] = p => { secrets.set(at(p), (p as { value: string }).value); return true; };
    fake.handlers['vault.secretDelete'] = p => { secrets.delete(at(p)); return true; };
    const esiGet: EsiGet = async () => ({ status: 404, body: null });
    const h = await start({
      hidden: false, dirs: [...[...BOARD, ...MANY].map(copyFixture), path.dirname(copyPlugin(FIX(MC), MC))], installedDir: installed, prompter: allowAll(), esiGet,
      vaultCall: (m, p) => fake.call(m, p), openExternal: async () => {}, characters: () => pilots.map(({ id, name }) => ({ id, name })),
      hotkeyBackend: fakeBackend(), trayWatcher: async () => false, portalConfigure: async () => true,
    });
    // A --test= run has no updater, and then the Updates page has no app block: a still one stands in, with a release and its notes.
    const handlers = (h.server as unknown as { handlers: Map<string, unknown> }).handlers;
    for (const m of [...handlers.keys()].filter(k => k.startsWith('updates.'))) handlers.delete(m);
    let told = (_s: ReturnType<Updater['state']>): void => {};
    const release: ReturnType<Updater['state']> = { phase: 'available', version: '99.0.0', notes: 'A release note.\n'.repeat(12), checkedAt: Date.now() };
    registerUpdatesUi(h.server, { quit: () => {}, updater: {
      state: () => release, info: () => ({ version: '1.0.0', kind: 'appimage', auto: false, check: true, latest: { version: '99.0.0', released: '2026-10-20T12:00:00Z' } }),
      onChange: cb => { told = cb; return () => {}; }, checkNow: async () => release, downloadNow: async () => release, restartNow: async () => false, setAuto: () => {}, setCheck: () => {},
    } });
    // The Updates page draws itself anew at each whole minute of its index's age. An index verified at the moment of the read keeps that a minute away from
    // every switch: one that came between two probes read as a page the switch had rebuilt.
    const updates = handlers.get('market.updates') as (...a: unknown[]) => PluginUpdatesView | Promise<PluginUpdatesView>;
    const dated = (st: IndexState): IndexState => (st.held ? { ...st, held: { ...st.held, verifiedAt: Date.now() } } as IndexState : st);
    handlers.set('market.updates', async (...a: unknown[]) => { const v = await updates(...a); return { ...v, index: dated(v.index), ...(v.sources ? { sources: v.sources.map(x => ({ ...x, state: dated(x.state) })) } : {}) }; });
    const host = h.host, wc = () => h.mainWindow.hostView()!.webContents;
    // A page that hangs (a redraw loop) ends the run here with the script it did not answer, not at the outer timer with nothing said.
    const answered = <T>(p: Promise<T>, what: string): Promise<T> => bounded(p, 15_000, what);
    const q = <T>(js: string) => answered(page<T>(h, js), `page script ${js.trim().slice(0, 80)}`);
    // The shared helpers have no bound of their own.
    const click = (_h: typeof h, sel: string) => answered(clickPage(h, sel), `click ${sel}`);
    const clickG = (_h: typeof h, sel: string) => answered(clickGPage(h, sel), `clickG ${sel}`);
    const centerOf = (_h: typeof h, sel: string) => answered(centerOfPage(h, sel), `centerOf ${sel}`);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const railOpen = () => exists('.rail.open');

    check('UI-load', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)));
    for (const f of [...BOARD, ...MANY]) await host.registry.setEnabled(f.id, true); // the test profile outlives a run
    for (const id of [PRIV, FORM, AI]) {
      if (!host.registry.dirOf(id)) host.registry.addPluginDir(path.join(installed, id));
      await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(id)!, {});
      await host.registry.activate(id);
    }
    const ovm = host.os.overlays;
    check('SW-fixture', await until(15_000, () => host.isReady(PRIV) && host.isReady(FORM)) && await until(15_000, () => host.grants.get(MC)?.granted.flags.overlays === true));
    { const g = host.grants.get(PRIV)!; host.grants.set({ ...g, granted: { ...g.granted, databaseMB: 32 } }); } // a plugin with a database: its Characters revoke has a box to tick
    ovm.forgetSaved(MC);
    for (const [key, y] of [['k1', 40], ['k2', 290]] as const) {
      const bounds = onPrimary({ x: 1610, y, width: 412, height: 232 });
      const o = await ovm.create(MC, { type: 'thumb', key, bounds });
      await ovm.setBounds(MC, [{ id: o.id, bounds }]);
    }
    ovm.closeAll(MC); // the spots are saved with the plugin's store
    for (const g of h.groups.list()) h.groups.remove(g.id);
    h.groups.setMembers(h.groups.create('Main').id, [1, 2, 3].map(CID));
    // The overview must overflow the window by construction. The profile keeps the view and the collapsed groups between runs, and by default
    // only the first group is open (three pilots), which fits: rows view, every group open, so all the pilots are drawn.
    h.charactersModel.setMode('rows');
    for (const g of h.charactersModel.view().groups) h.charactersModel.collapse(g.id, 'overview', false);
    await q(`window.evecyno.call('ai.provider.save', { entry: { kind: 'anthropic', name: 'Sweep provider', baseUrl: 'http://127.0.0.1:9', models: [], defaultModel: null, trusted: false }, key: null }).then(() => true, () => false)`);

    // ---- the window and the rail ------------------------------------------------------------------------------------------------------------------
    const width = async (w: number): Promise<void> => {
      h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: w, height: HEIGHT }));
      await until(5_000, async () => (await q<number>('innerWidth')) === w);
      await sleep(350);
    };
    const rail = async (open: boolean): Promise<void> => {
      if ((await railOpen()) !== open) await click(h, TOGGLE);
      await until(5_000, async () => (await railOpen()) === open);
      await sleep(250);
    };
    const key = async (keyCode: string): Promise<void> => {
      wc().sendInputEvent({ type: 'keyDown', keyCode });
      wc().sendInputEvent({ type: 'keyUp', keyCode });
      await sleep(350);
    };

    // ---- the scenes -------------------------------------------------------------------------------------------------------------------------------
    const F = (k: string): string => `.main [data-focus="${k}"]`;
    const goto = async (id: string): Promise<boolean> => {
      if (await exists('.scrim')) { await q(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`); await until(3_000, async () => !(await exists('.scrim'))); }
      // by way of Home: the page is mounted anew, with nothing left of the scene before
      return await click(h, '.rail .ri.host[title="Home"]') && await until(5_000, () => exists('.main .tile')) && await click(h, '.rail .ri.host[title="Settings"]')
        && await until(5_000, () => exists(`.main [data-page="${id}"]`)) && await click(h, `.main [data-page="${id}"]`)
        && await until(5_000, async () => (await q<string>(`document.querySelector('.main').dataset.route`)) === `settings:${id}` && await exists('.spage'));
    };
    const type = (sel: string, v: string) => q<boolean>(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.focus({ preventScroll: true }); i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const shows = (sel: string) => until(5_000, () => exists(sel));
    const SETTINGS = { wide: '.main .snav', narrow: '.main .stabs' };
    const set = (name: string, pg: string, focus: string, more: () => Promise<boolean> = async () => true, also: Partial<Scene> = {}): Scene =>
      ({ name, ...SETTINGS, focus, scroller: '.spage', ...also, open: async () => await goto(pg) && await more() && await shows(focus) });
    const slab = `.spage .slab[data-plugin="${PRIV}"]`;
    const cap = `.spage [data-plugin="${AI}"] [data-t="ai-cap"] input`, capSet = `.spage [data-plugin="${AI}"] [data-t="ai-cap-set"]`, turns = `.spage input[data-focus="turns-${AI}"]`;
    let typed = 0; // a saved field gets another value in each scene, so it is always dirty
    const call = (method: string, params: unknown) => q<boolean>(`window.evecyno.call(${J(method)}, ${J(params)}).then(() => true, () => false)`);
    const main = h.groups.list()[0]!.id;
    const regroup = { change: async () => h.groups.rename(main, 'Renamed'), undo: async () => h.groups.rename(main, 'Main') };
    const toggled = { change: () => host.registry.setEnabled(BOARD[0].id, false), undo: () => host.registry.setEnabled(BOARD[0].id, true) };
    const byCall = (method: string, on: unknown, off: unknown): Pick<Scene, 'change' | 'undo'> => ({ change: () => call(method, on), undo: () => call(method, off) });
    const renamed = (name: string) => q(`window.evecyno.call('ai.get', {}).then(v => { const { id, kind, baseUrl, models, defaultModel, trusted } = v.providers.find(p => p.name.startsWith('Sweep')); return window.evecyno.call('ai.provider.save', { entry: { id, kind, name: ${J(name)}, baseUrl, models, defaultModel, trusted } }); }).then(() => true, () => false)`);
    const noted = (notes: string) => async (): Promise<void> => { release.notes = notes; told(release); };
    const NOTES = release.notes!;
    const scenes: Scene[] = [
      // Each scene opens its page anew, from another one: Home clicked on Home keeps the drawing, and a fresh one is what the switches are measured against.
      { name: 'home', wide: '.main .tiles.g3', narrow: '.main .tiles.cmp', scroller: '.main .tscroll', focus: `.main .tile[data-id="${BOARD[2].id}"]`, open: async () => await click(h, '.rail .ri.host[title="Characters"]') && await until(5_000, () => exists('.main .orow')) && await click(h, '.rail .ri.host[title="Home"]') && await shows(`.main .tile[data-id="${BOARD[2].id}"]`), ...toggled },
      { name: 'overview', wide: '.main .orow.h > :nth-child(8)', narrow: '.main .orow.h > :nth-child(5):last-child', scroller: '.main .scroll', focus: `.main .orow[data-id="${CID(2)}"]`, open: async () => await click(h, '.rail .ri.host[title="Home"]') && await click(h, '.rail .ri.host[title="Characters"]') && await until(5_000, async () => (await q<string>(`document.querySelector('.main').dataset.route`)) === 'characters') && await shows(`.main .orow[data-id="${CID(2)}"]`), ...regroup },
      set('characters-group', 'characters', '.spage input[aria-label="Group name"]', async () => await shows(F('newgroup')) && await click(h, F('newgroup')) && await shows('.spage input[aria-label="Group name"]') && await type('.spage input[aria-label="Group name"]', 'Sweepers'), { typed: () => ['Sweepers'] }), // a redraw waits here until the name is given, so new data has a scene of its own
      set('characters', 'characters', F('newgroup'), undefined, regroup),
      set('ai-form', 'ai', F('url'), async () => await shows(F('add')) && await click(h, F('add')) && await shows('.menu .mi:nth-of-type(3)') && await click(h, '.menu .mi:nth-of-type(3)') && await shows(F('url')) && await type(F('name'), 'Typed name') && await type(F('url'), 'http://127.0.0.1:9/v1') && await type(F('key'), 'typed-key'), { typed: () => ['Typed name', 'http://127.0.0.1:9/v1', 'typed-key'] }), // an open form or a field being typed in waits with new data by design: scene `ai` takes the refresh
      set('ai-price', 'ai', '.spage [data-t="ai-price-in"] input', async () => await shows(F('price-add')) && await click(h, F('price-add')) && await shows('.spage [data-t="ai-price-in"] input') && await type('.spage [data-t="ai-price-prefix"] input', 'typed-model') && await type('.spage [data-t="ai-price-in"] input', '1.25'), { typed: () => ['typed-model', '1.25'] }),
      set('ai-turns', 'ai', turns, async () => await shows(turns) && await type(turns, String(10 + ++typed % 10)), { commits: true, typed: () => [String(10 + typed % 10)] }),
      set('ai', 'ai', F('add'), undefined, { change: () => renamed('Sweep renamed'), undo: () => renamed('Sweep provider') }),
      set('hotkeys-class', 'hotkeys', F('class-input'), async () => await shows(F('class-input')) && await type(F('class-input'), 'typed-class'), { typed: () => ['typed-class'], ...byCall('os.set', { closeToTray: false }, { closeToTray: true }) }),
      set('hotkeys-confirm', 'hotkeys', F('cfm-cancel'), async () => await shows(F(`reset-all-${MC}`)) && await click(h, F(`reset-all-${MC}`)), { confirm: true, ...byCall('os.set', { closeToTray: false }, { closeToTray: true }) }),
      set('notifications', 'notifications', F('test'), undefined, { still: true, ...byCall('toastpos.set', { corner: 'tl' }, { corner: 'br' }) }),
      set('privacy-confirm', 'privacy', F('cfm-own'), async () => await shows(`${slab} .pr2[data-kind="characters"] .lnk.bad`) && await click(h, `${slab} .pr2[data-kind="characters"] .lnk.bad`) && await shows(F('cfm-own')) && await click(h, F('cfm-own')) && await shows(`${F('cfm-own')}.on`), { confirm: true, ...byCall('itemImages.set', { on: false }, { on: true }) }),
      set('plugins-table', 'plugins', F(`more-${FORM}`), undefined, toggled),
      set('plugins-uninstall', 'plugins', '.scrim .dlg .btn', async () => await shows(F(`del-${FORM}`)) && await click(h, F(`del-${FORM}`)), { modal: true, confirm: true }),
      set('plugins-source', 'plugins', '.scrim .dlg input', async () => await shows(F('src-add')) && await clickG(h, F('src-add')) && await shows('.scrim .dlg input') && await type('.scrim .dlg input', 'https://typed.example/index.json'), { modal: true, confirm: true, typed: () => ['https://typed.example/index.json'] }),
      set('plugin-form', 'plugins', F('fld-name'), async () => await shows(F(`set-${FORM}`)) && await click(h, F(`set-${FORM}`)) && await shows(F('fld-name')) && await type(F('fld-nickname'), 'typed nick') && await type(F('fld-name'), 'Typed scout'), { typed: () => ['typed nick', 'Typed scout'] }),
      set('appearance', 'appearance', F('add'), undefined, byCall('appearance.set', { motion: 'reduced' }, { motion: null })),
      set('updates', 'updates', F('sw-check'), async () => await shows(F('notes')) && await click(h, F('notes')) && await shows('.spage .relnotes'), { confirm: true, change: noted('Another note.\n'.repeat(12)), undo: noted(NOTES) }),
      set('about', 'about', '.spage .btn, .spage a, .spage .lnk', undefined, { still: true }),
      ...(!index ? [] : [{ name: 'market', wide: '.main .tiles.g3', narrow: '.main .tiles.g2', scroller: '.main .tscroll', focus: '.main input', open: async () => await click(h, '.rail .ri.host[title="Home"]') && await click(h, '.rail .ri.host[title="Marketplace"]') && await shows('.main input') && await type('.main input', 'typed'), typed: () => ['typed'], change: async () => { await serve('Typed offer'); await pageG(h, `window.evecyno.call('market.check', { manual: true }).then(() => true, () => false)`); } }]),
      // Last: this scene once ran out of memory. The cap field saved and redrew itself on every blur, and the redraw blurred it: an endless loop (tests in
      // testmode-settings.ts). A page that hangs like that takes the run with it, so the other scenes come first.
      set('ai-cap', 'ai', cap, async () => await until(5_000, async () => await exists(cap) || await exists(capSet)) && (await exists(cap) || await clickG(h, capSet)) && await shows(cap) && await type(cap, String(500 + ++typed)), { commits: true, typed: () => [String(500 + typed)] }),
    ];

    // ---- open menus and hover cards ---------------------------------------------------------------------------------------------------------------
    // Both hang at a point of the drawing before the switch, so a mode change and the rail's toggle close them, a card that is still opening included.
    const gone = (sel: string) => until(1_500, async () => !(await exists(sel)));
    const away = async (): Promise<void> => { await mouse.move(h, 640, 520); await sleep(300); };
    const chip = `.top .chip[data-id="${CID(1)}"]`, tile = `.main .tile[data-id="${BOARD[2].id}"]`;
    const cardUp = async (): Promise<boolean> => { await away(); const c = await centerOf(h, chip); if (!c) return false; await mouse.move(h, c.x, c.y); return until(4_000, () => exists('.hcard')); };
    const popup = async (name: string, at: number, open: () => Promise<boolean>, sel: string, go: () => Promise<void>, focus: string): Promise<void> => {
      await width(at);
      await rail(false);
      if (!(await open())) { check(name, false, 'nothing opened'); await away(); return; }
      await go();
      const closed = await gone(sel), focused = await q<boolean>(`!!document.activeElement?.matches(${J(focus)})`);
      check(name, closed && focused, `closed ${closed} focus ${focused}`);
      if (!closed) await q(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await away();
    };
    await popup('SW-popup-menu-resize', 1200, async () => await click(h, '.rail .ri.host[title="Home"]') && await shows(tile)
      && await q<boolean>(`(() => { const t = document.querySelector(${J(tile)}); t.focus(); t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 400 })); return true; })()`) && await shows('.menu'), '.menu', () => width(1199), tile);
    await popup('SW-popup-menu-toggle', 1280, async () => await goto('ai') && await shows(F('add')) && await q<boolean>(`(document.querySelector(${J(F('add'))}).focus(), true)`) && await click(h, F('add')) && await shows('.menu'), '.menu', async () => { await click(h, TOGGLE); await sleep(350); }, F('add'));
    const row = `.main .orow[data-id="${CID(2)}"]`;
    // The top bar closes its chips' cards on a resize by itself; the card of an overview row would go on to the row's narrow form.
    await popup('SW-popup-card-resize', 1200, async () => await scenes.find(s => s.name === 'overview')!.open() && await q<boolean>(`(document.querySelector(${J(row)}).focus(), true)`) && await click(h, row) && await shows('.hcard'), '.hcard', () => width(1199), row);
    await popup('SW-popup-card-toggle', 1280, async () => await cardUp() && await q<boolean>(`(document.querySelector('${TOGGLE}').focus(), true)`) && await exists('.hcard'), '.hcard', () => key('Return'), TOGGLE);
    // The card of a chip that got the focus by keyboard opens at once, but two frames and a host call later: the toggle comes in between.
    await width(1280);
    await rail(false);
    await q(`document.querySelector('${TOGGLE}').focus()`);
    await key('Tab'); // the last input is a key now, so a focus by script shows as a keyboard focus
    const early = await q<string>(`(async () => {
      const c = document.querySelector(${J(chip)});
      document.activeElement.blur();
      c.focus();
      const kb = c.matches(':focus-visible'), before = !!document.querySelector('.hcard');
      document.querySelector('${TOGGLE}').click();
      await new Promise(r => setTimeout(r, 700));
      return [kb, before, !!document.querySelector('.hcard')].join(' ');
    })()`);
    check('SW-popup-card-opening', early === 'true false false', early);
    await q('document.activeElement.blur()');
    await away();
    // The palette and the notification panel hang at nothing in the page: a resize across the band keeps them, with what was typed and the focus.
    const kept = async (name: string, open: () => Promise<boolean>, focus: string, value: string): Promise<void> => {
      await width(1200);
      await rail(false);
      if (!(await click(h, '.rail .ri.host[title="Home"]') && await shows(tile) && await open())) { check(name, false, 'nothing opened'); return; }
      await sleep(300);
      const look = () => q<{ same: boolean; value: string }>(`(() => { const e = window.swKept; return { same: e.isConnected && document.activeElement === e, value: e.value ?? '' }; })()`);
      await q(`(window.swKept = document.querySelector(${J(focus)}), true)`);
      const was = await look();
      await width(1199);
      const now = await look(), mode = await q<string>(`document.querySelector('.main .tiles.cmp') ? 'narrow' : 'wide'`);
      check(name, was.same && was.value === value && now.same && now.value === value && mode === 'narrow', J({ was, now, mode }));
      await q(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await until(3_000, async () => !(await exists('.pal, .npanel')));
    };
    await kept('SW-popup-palette-resize', async () => await click(h, '.top .search') && await shows('.pal input') && await type('.pal input', 'sweep'), '.pal input', 'sweep');
    await kept('SW-popup-panel-resize', async () => await click(h, '.top .ib[title="Notifications"]') && await shows('.npanel'), '.npanel', '');
    await rail(false);

    // ---- the switches: each changes the page's mode and back --------------------------------------------------------------------------------------
    interface Switch { name: string; at: number; open: boolean; toggle?: true; focus: 'same' | 'toggle'; go: () => Promise<void>; back: () => Promise<void> }
    const byMouse = async (): Promise<void> => { const c = (await centerOf(h, TOGGLE))!; await mouse.move(h, c.x, c.y); await mouse.down(h, c.x, c.y); await mouse.up(h, c.x, c.y); await sleep(300); };
    const byKey = async (): Promise<void> => { await q(`document.querySelector('${TOGGLE}').focus()`); await key('Return'); };
    const byScript = async (): Promise<void> => { await click(h, TOGGLE); await sleep(350); };
    const SWITCHES: Switch[] = [
      { name: 'key', at: 1280, open: false, toggle: true, focus: 'toggle', go: byKey, back: () => key('Return') }, // the second Enter goes to whatever has the focus, as the user's does
      { name: 'mouse', at: 1280, open: false, toggle: true, focus: 'toggle', go: byMouse, back: byMouse },
      { name: 'field', at: 1280, open: false, toggle: true, focus: 'same', go: byScript, back: byScript },
      { name: 'resize', at: 1200, open: false, focus: 'same', go: () => width(1199), back: () => width(1200) },
      { name: 'resize-open', at: 1348, open: true, focus: 'same', go: () => width(1347), back: () => width(1348) },
    ];
    const WIDE: Switch = { name: 'resize-g4', at: 1600, open: false, focus: 'same', go: () => width(1599), back: () => width(1600) };

    const arm = (s: Scene): Promise<boolean> => q(`(() => {
      const el = document.querySelector(${J(s.focus)}), box = document.querySelector(${J(s.scroller ?? '.main')}) ?? document.querySelector('.main');
      if (!el) return false;
      const w = window.__sweep = { el, box, blurs: 0 };
      el.focus({ preventScroll: true });
      if (el.setSelectionRange && el.type !== 'number') el.setSelectionRange(1, 3);
      el.addEventListener('blur', () => { w.blurs++; });
      box.scrollTop = 60;
      return document.activeElement === el;
    })()`);
    /** What one step cost, in words. `reach`: how far the other mode's page scrolls; a shorter page cannot keep more than that. */
    const lost = (s: Scene, was: Probe, now: Probe, sw: Switch, back: boolean, reach = 0): string[] => {
      const out: string[] = [];
      const drawn = back && !(s.commits && sw.focus === 'toggle') ? (sw.focus === 'toggle' ? differ(noRing(was.dom), noRing(now.dom)) : differ(was.dom, now.dom)) : null;
      if (drawn !== null) out.push(`drawn ${drawn}`);
      for (const k of ['route', 'values', 'ticks', 'open', 'heads'] as const) if (J(was[k]) !== J(now[k])) out.push(`${k} ${J(was[k])} -> ${J(now[k])}`);
      if (now.focus !== sw.focus) out.push(`focus ${now.focus}`);
      if (sw.focus === 'same' && now.focus === 'same' && J(was.caret) !== J(now.caret)) out.push(`caret ${J(now.caret)}`);
      if (sw.focus === 'same' && now.blurs > 0) out.push('blurred');
      if (!now.alive && !(s.commits && sw.focus === 'toggle')) out.push('rebuilt');
      if (back ? Math.abs(now.top - Math.min(was.top, reach)) > 2 : was.top > 0 && now.max > 0 && now.top <= 0) out.push(`scroll ${was.top} -> ${now.top} of ${now.max}`);
      return out;
    };
    const mode = () => q<string>(`document.querySelector('.win').dataset.mode`);
    const sweep = async (s: Scene, sw: Switch): Promise<void> => {
      const name = `SW-${s.name}-${sw.name}`;
      await width(sw.at);
      if (s.modal) await goto('about'); // the scene before may hold the rail
      await rail(sw.open);
      if (!(await s.open()) || (await sleep(700), !(await arm(s)))) { check(name, false, `the scene did not open: ${await q<string>(`document.querySelector('.main').dataset.route`)}`); return; }
      const was = await q<Probe>(PROBE), wide = await exists(s.wide), no = missing(s, was), drawnFor = await mode();
      if (no.length) { check(name, false, `before the switch: ${no.join(', ')}`); return; }
      await sw.go();
      const mid = await q<Probe>(PROBE), narrow = sw === WIDE ? drawnFor === 'g4' && await mode() === 'g3' : wide && await exists(s.narrow);
      const there = lost(s, was, mid, sw, false);
      await sw.back();
      const end = await q<Probe>(PROBE), and = lost(s, was, end, sw, true, mid.max);
      check(name, narrow && there.length === 0 && and.length === 0, J({ ...(narrow ? {} : { mode: 'not switched' }), ...(there.length ? { there } : {}), ...(and.length ? { back: and } : {}) }));
    };
    /** Opens a scene at one width with the state its switch must keep, or says why not. */
    const ready = async (s: Scene, name: string, at: number): Promise<Probe | null> => {
      await width(at);
      if (s.modal) await goto('about');
      await rail(false);
      if (!(await s.open()) || (await sleep(700), !(await arm(s)))) { check(name, false, `the scene did not open at ${at}`); return null; }
      const was = await q<Probe>(PROBE), no = missing(s, was);
      if (no.length) { check(name, false, `at ${at}, before the switch: ${no.join(', ')}`); return null; }
      return was;
    };
    /** A page switched in place against the same page opened in that mode, both ways: mounted wide and narrowed, mounted narrow and widened. */
    const fresh = async (s: Scene, hi: number, tag = ''): Promise<void> => {
      const down = `SW-${s.name}-fresh${tag}`, up = `SW-${s.name}-narrow-first${tag}`;
      const wide = await ready(s, down, hi);
      if (!wide) return;
      await width(hi - 1);
      const narrowed = await q<Probe>(PROBE);
      const narrow = await ready(s, down, hi - 1);
      if (!narrow) return;
      const d = differ(narrow.dom, narrowed.dom);
      check(down, d === null, d ?? '');
      await width(hi);
      const widened = await q<Probe>(PROBE), off = differ(wide.dom, widened.dom), cost = lost(s, narrow, widened, WIDE, false);
      check(up, off === null && cost.length === 0, [...(off === null ? [] : [off]), ...cost].join('; '));
    };
    /** The page's data changes while it is in the other mode: that mode and the first one must both show the new data, as a page opened after the change does. */
    const refresh = async (s: Scene): Promise<void> => {
      const name = `SW-${s.name}-refresh`, out: string[] = [];
      await s.undo?.(); // the test profile outlives a run: start from the state the change is made to
      if (!(await ready(s, name, 1200))) return;
      await width(1199);
      const before = await q<Probe>(PROBE);
      await s.change!();
      const came = await until(5_000, async () => differ(before.dom, (await q<Probe>(PROBE)).dom) !== null);
      await sleep(400);
      const now = [await q<Probe>(PROBE)];
      await width(1200);
      now.push(await q<Probe>(PROBE));
      if (!came) out.push('the change did not reach the page');
      if (now[0]!.focus !== now[1]!.focus) out.push(`focus ${now[0]!.focus} -> ${now[1]!.focus}`);
      for (const [n, at] of [1199, 1200].entries()) {
        const want = await ready(s, name, at);
        if (!want) return;
        const got = now[n]!, d = differ(want.dom, got.dom);
        if (d !== null) out.push(`${at} drawn ${d}`);
        for (const k of ['route', 'values', 'ticks', 'open', 'heads'] as const) if (J(want[k]) !== J(got[k])) out.push(`${at} ${k} ${J(want[k])} -> ${J(got[k])}`);
      }
      await s.undo?.();
      check(name, out.length === 0, out.join('; '));
    };
    /** Holds every read of a page's data back while `during` runs. The number of reads that waited. */
    const held = async (during: () => Promise<void>): Promise<number> => {
      const reads = ['ai.get', 'appearance.view', 'characters.view', 'hotkeys.list', 'overlays.saved', 'os.get', 'toastpos.get', 'plugins.list', 'plugin.settingsForm', 'market.sources.list',
        'privacy.list', 'itemImages.get', 'updates.app', 'market.updates', 'market.view', 'about.info', 'dev.state'];
      const was = reads.map(m => [m, handlers.get(m) as (...a: unknown[]) => unknown] as const);
      let waited = 0, release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      for (const [m, fn] of was) { if (!fn) throw new Error(`no such read ${m}`); handlers.set(m, async (...a: unknown[]) => { waited++; await gate; return fn(...a); }); }
      try { await during(); } finally { for (const [m, fn] of was) handlers.set(m, fn); release(); }
      return waited;
    };
    /** A page whose first load is still under way at the switch: the data then lands in the new mode's drawing. */
    const loading = async (pg: string, before: () => Promise<boolean>, enter: () => Promise<boolean>): Promise<void> => {
      const name = `SW-${pg}-loading`, out: string[] = [];
      const look = async (): Promise<string[]> => { await q(`(window.__sweep = { el: null, box: document.querySelector('.main'), blurs: 0 }, 0)`); return (await q<Probe>(PROBE)).dom; };
      for (const [from, to] of [[1200, 1199], [1199, 1200]] as const) {
        let entered = false, waited = 0, empty: string[] = [], landed: string[] = [];
        // A push (`characters.changed`) is not a read: one that comes while the reads wait fills the page early, and the switch is tried again.
        for (let n = 0; n < 3 && differ(empty, landed) === null; n++) {
          await width(from);
          await rail(false);
          if (!(await before())) break;
          await sleep(300);
          waited = await held(async () => { entered = await enter(); await width(to); empty = await look(); });
          await sleep(900);
          landed = await look();
        }
        const again = await before() && await enter();
        await sleep(900);
        const d = differ(await look(), landed);
        if (!entered || !again) out.push(`${from}: not entered`);
        if (waited === 0) out.push(`${from}: no read was held`);
        if (differ(empty, landed) === null) out.push(`${from}: the data changed nothing`);
        if (d !== null) out.push(`${from} -> ${to} ${d}`);
      }
      check(name, out.length === 0, out.join('; '));
    };
    for (const s of scenes) {
      for (const sw of SWITCHES) if (!(s.modal && sw.toggle)) await sweep(s, sw);
      await fresh(s, 1200);
      if (s.name === 'home' || s.name === 'overview' || s.name === 'market') { await sweep(s, WIDE); await fresh(s, 1600, '-g4'); }
      if (s.change) await refresh(s);
    }
    const railItem = (title: string) => (): Promise<boolean> => click(h, `.rail .ri.host[title="${title}"]`);
    const home = async (): Promise<boolean> => await railItem('Home')() && await shows('.main .tile');
    for (const pg of ['characters', 'ai', 'hotkeys', 'notifications', 'privacy', 'plugins', 'appearance', 'updates', 'about']) {
      await loading(pg, () => goto(pg === 'about' ? 'updates' : 'about'), () => click(h, `.main [data-page="${pg}"]`));
    }
    await loading('plugin-form', async () => await goto('plugins') && await shows(F(`set-${FORM}`)), () => click(h, F(`set-${FORM}`)));
    await loading('overview', home, railItem('Characters'));
    if (index) await loading('market', home, railItem('Marketplace'));
    // The section list is another element per width: the focus goes on to the same section in it.
    await width(1200);
    await rail(false);
    const picked = (): Promise<string> => q(`(document.activeElement.closest('.snav, .stabs')?.className.split(' ')[0] ?? '') + ':' + (document.activeElement.dataset.page ?? '')`);
    const lists: string[] = [];
    if (await goto('about')) {
      await q(`document.querySelector('.main [data-page="privacy"]').focus()`);
      for (const w of [1200, 1199, 1200]) { await width(w); lists.push(await picked()); }
    }
    check('SW-section-list', lists.join(' ') === 'snav:privacy stabs:privacy snav:privacy', lists.join(' '));
    // A save draws the plugin's form anew. The user can be on the rail by then: the form's focus fallback must not take the focus from there.
    const form = scenes.find(s => s.name === 'plugin-form')!;
    let after = 'not opened';
    if (await form.open()) {
      await q(`(() => { window.swSave = document.querySelector(${J(F('save'))}); window.swSave.click(); document.querySelector('${TOGGLE}').focus(); })()`);
      const redrawn = await until(5_000, () => q<boolean>(`!window.swSave.isConnected && !!document.querySelector(${J(F('fld-name'))})`));
      await sleep(250);
      after = redrawn ? await q<string>(`document.activeElement === document.querySelector('${TOGGLE}') ? 'toggle' : 'other:' + document.activeElement.className`) : 'not redrawn';
    }
    check('SW-save-focus', after === 'toggle', after);
    await width(1280);
    await rail(false);
    check('SW-no-names', leaks().length === 0);
    end(failed.length === 0, failed.join(' '));
  } catch (e) {
    end(false, `threw ${(e as Error).stack ?? e}`);
  } finally { index?.stop(); }
}
