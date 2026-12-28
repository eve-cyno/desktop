// The Marketplace part of --test=ui-shots: the Marketplace (list, a plugin's page, the index failing, an install running and failing, a revoked
// plugin), Settings > Updates (current, ready, problems, the plugins block), Settings > Plugins with update rows, the Home tiles for an update and a
// revoked plugin, the update prompt with Keep and the one for a copy that is not signed, and the list, the Updates page and the prompt under Latte.
// It runs last in the gallery, on the same product, and draws from scripted host answers only (no fake release server, no archive, no network): the
// handlers `market.*`, `updates.app`, `home.list` and `plugins.list` answer from the state below, and the product's own emitters of the events the pages
// follow are dropped meanwhile (their real answers would overwrite the scripted state). The pages are the real renderer. Nothing here prints a name or an id.
import { click, page, pageG, until, SHOT_THEME, shotBaseTheme, shotRemoveCatppuccin } from './testmode-ui';
import { testPngUrl } from './testpng';
import type { ProductHandle } from './testmode-tray';
import type {
  AppUpdateView, HomeItem, IndexState, MarketCard, MarketGate, MarketInstallState, MarketPage, MarketView, PermLine, PluginRow, PluginUpdateRow, PluginUpdatesView, PromptView,
} from '../shared/hostui';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
const MB = 1_048_576;


export interface B5bShotCtx {
  h: ProductHandle;
  check: (name: string, ok: boolean, extra?: string) => void;
  setSize: (w: number, hh: number) => Promise<boolean>;
  /** A shot of the main page named `<name>-<size>`. */
  mainShot: (name: string) => Promise<void>;
}

type Handler = (p: unknown, w: number, s: number, meta: { gesture: boolean }) => unknown;

export async function b5bShots(c: B5bShotCtx): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
  const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
  const click0 = (sel: string, nth = 0) => q<boolean>(`(() => { const e = document.querySelectorAll(${J(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
  const cardJs = (name: string) => `[...document.querySelectorAll('.main .tscroll .pc')].find(x => x.querySelector('.pn').textContent.trim() === ${J(name)})`;

  // ---- the scripted host --------------------------------------------------------------------------------------------------------------------------
  const server = h.server as unknown as { handlers: Map<string, Handler>; emit: (event: string, data: unknown, to?: unknown) => void };
  const saved = new Map<string, Handler | undefined>();
  const answer = (m: string, fn: Handler): void => { if (!saved.has(m)) saved.set(m, server.handlers.get(m)); server.handlers.set(m, fn); };
  let scripted = 0;
  const realEmit = server.emit.bind(server);
  const SCRIPTED_ONLY = new Set<string>(['market.changed', 'market.updates.changed', 'market.install.state', 'updates.app.changed', 'home.changed', 'plugins.changed']);
  server.emit = (event, data, to) => { if (scripted > 0 || !SCRIPTED_ONLY.has(event)) realEmit(event, data, to); };
  const emit = (event: string, data: unknown): void => { scripted++; try { server.emit(event, data, 'main'); } finally { scripted--; } };

  const NOW = Date.now();
  const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
  const held = { generated: iso(NOW - 3 * 3_600_000), expires: iso(NOW + 60 * 86_400_000), verifiedAt: NOW - 2 * 60_000 };
  const OK: IndexState = { phase: 'ok', held, checkedAt: NOW - 2 * 60_000 };
  const card = (o: Partial<MarketCard> & Pick<MarketCard, 'id' | 'name' | 'author' | 'summary' | 'categories'>): MarketCard => ({
    type: 'plugin', firstParty: false, version: '1.0.0', permSummary: '', builtIn: false, installed: null, update: null, revoked: false, permTags: [], ...o,
  });
  const CARDS: MarketCard[] = [
    card({ id: 'x.intel', name: 'Intel Watch', author: 'Vael Industries', summary: 'Hostile reports for the systems you fly through.', categories: ['intel'], version: '1.2.0', permTags: ['all characters', '2 scopes', '1 host'] }),
    card({ id: 'x.route', name: 'Route Planner', author: 'Orla Brennick', summary: 'Jump routes with the fuel and the safest systems.', categories: ['logistics'], version: '1.3.0', installed: '1.2.0', update: '1.3.0', permTags: ['1 character', '1 host'] }),
    card({ id: 'x.fit', name: 'Fit Checker', author: 'Tomas Reyes', summary: 'Checks a fit against the fleet doctrine.', categories: ['fitting'], version: '0.9.4', permTags: ['2 hosts', 'AI'] }),
    card({ id: 'x.market', name: 'Market Watch', author: 'Lena Vorstadt', summary: 'Tracks prices for the items you pick.', categories: ['industry', 'tools'], version: '2.0.1', permTags: [] }),
    card({ id: 'x.worm', name: 'Wormhole Log', author: 'Kessa Doran', summary: 'A log of the holes you scan down.', categories: ['intel'], version: '0.9.0', installed: '0.9.0', revoked: true, permTags: ['1 character'] }),
    card({ id: 'x.loot', name: 'Lootsplit', author: 'Hale Ardent', summary: 'Splits loot between a fleet.', categories: ['fleet'], version: '1.0.3', permTags: ['notifications'] }),
    card({ id: 'x.clock', name: 'Jump Clock', author: 'EVE-Cyno', firstParty: true, summary: 'Comes with the app.', categories: ['tools'], version: '1.0.0', builtIn: true, permTags: [] }),
    card({ id: 'x.night', name: 'Night Colors', author: 'Halvard Quill', summary: 'Four soft colour sets.', categories: ['themes'], type: 'theme', version: '2.1.0', permTags: [] }),
  ];
  const LINES: PermLine[] = [
    { kind: 'characters', title: 'See all your characters', detail: 'Names and portraits of every character you added.', mono: [] },
    { kind: 'esi', title: 'Read data from EVE for your characters', detail: 'The ESI scopes the plugin asks for.', mono: ['esi-location.read_location.v1', 'esi-ui.write_waypoint.v1'] },
    { kind: 'network', title: 'Contact 1 server', detail: 'The plugin may send requests to this server.', mono: ['api.example.com'] },
    // The Latte gallery (EVECYNO_SHOT_THEME) also draws a listing's optional items (a row each with the Optional tag), so the light pass sees the tag on the page
    ...(SHOT_THEME ? [
      { kind: 'network', title: 'Contact images.example.com', detail: 'The plugin can send data to this server, and it sees what the plugin sends.', mono: [], optional: { key: 'network:https://images.example.com' } },
      { kind: 'clipboard', title: 'Read the clipboard when you turn it on', detail: 'The plugin sees what you copy, only while you have clipboard watching on. The host shows an indicator.', mono: [], optional: { key: 'clipboard:read' } },
    ] satisfies PermLine[] : []),
  ];
  const pageOf = (cd: MarketCard, o: Partial<MarketPage> = {}): MarketPage => ({
    ...cd, description: `${cd.summary} It runs inside EVE-Cyno and shows its tile on Home.`, source: 'https://github.com/example/' + cd.id.replace(/^x\./, ''), released: '2026-10-12',
    changes: 'Fixed the tile when a character logs out. Smaller fixes.', lines: LINES, shots: [], shotsOff: false, ...o,
  });
  const base = (): MarketView => ({ visible: true, state: OK, gate: 'open', checksOn: true, categories: ['intel', 'industry', 'fleet', 'fitting', 'logistics', 'tools', 'themes'], cards: CARDS });
  let mv: MarketView = base();
  // the gallery: Intel Watch loads three, Fit Checker has update checks off, Market Watch has one that fails (the third is another size)
  const cap = (n: number) => ['The watch list with the systems you fly through', 'A report from the last hour', 'Settings for the intel channels'][n]!;
  const GAL: Record<string, { page: Partial<MarketPage>; state: Array<'ok' | 'off' | 'failed'> }> = {
    'x.intel': { page: { shots: [0, 1, 2].map(n => ({ caption: cap(n), width: 1280, height: 720 })) }, state: ['ok', 'ok', 'ok'] },
    'x.fit': { page: { shotsOff: true, shots: [0, 1].map(n => ({ caption: cap(n), width: 1280, height: 720 })) }, state: ['off', 'off'] },
    'x.market': { page: { shots: [{ caption: cap(0), width: 1280, height: 720 }, { caption: cap(1), width: 1280, height: 720 }, { caption: cap(2), width: 960, height: 960 }] }, state: ['ok', 'failed', 'ok'] },
  };
  const PICS = [testPngUrl(640, 360, [40, 70, 110]), testPngUrl(640, 360, [90, 60, 100]), testPngUrl(480, 480, [50, 100, 80])];
  const entryOf = (id: string): MarketPage => {
    const cd = mv.cards.find(x => x.id === id);
    if (!cd) throw Object.assign(new Error('not_found'), { code: 'not_found' });
    return pageOf(cd, id === 'x.worm' ? { revokedReason: 'It asked for scopes it did not use.', revokedDate: '2026-10-19' } : (GAL[id]?.page ?? {}));
  };
  const row = (id: string, name: string, o: Partial<PluginUpdateRow> = {}): PluginUpdateRow =>
    ({ id, type: 'plugin', name, colorClass: 'c-fleets', from: '1.1.0', to: '1.2.0', review: false, skipped: false, phase: 'available', ...o });
  let pu: PluginUpdatesView = { index: OK, auto: true, rows: [], upToDate: 5 };
  let app: AppUpdateView = { version: '0.9.0', kind: 'appimage', auto: true, check: true, latest: { version: '0.9.0', released: '2026-10-20T12:00:00Z' }, state: { phase: 'current', checkedAt: NOW - 12 * 60_000 - 5_000 }, channel: 'stable' };
  const summary = (title: string, lines: string[], badge?: string) => ({ title, lines, severity: 'normal' as const, ...(badge ? { badge } : {}), asOf: iso(NOW - 120_000) });
  const item = (id: string, name: string, color: string, icon: string, o: Partial<HomeItem> = {}): HomeItem =>
    ({ id, name, version: '1.0.0', colorClass: color, icon, state: 'running', popped: false, permCount: 2, muted: false, canNotify: false, ...o });
  let items: HomeItem[] = [];
  let rows: PluginRow[] = [];
  let release: ((s: MarketInstallState) => void) | null = null;

  answer('market.view', () => mv);
  answer('market.entry', p => entryOf(String((p as { id?: unknown })?.id)));
  answer('market.updates', () => pu);
  answer('market.check', () => mv.state);
  answer('market.install', () => new Promise<MarketInstallState>(res => { release = res; }));
  answer('market.shot', p => {
    const { id, index } = p as { id: string; index: number };
    const st = GAL[id]?.state[index] ?? 'failed';
    return st === 'ok' ? { state: 'ok', url: PICS[index % PICS.length] } : { state: st };
  });
  answer('market.shotsAllow', p => {
    const g = GAL[String((p as { id?: unknown })?.id)];
    if (g) { g.page = { ...g.page, shotsOff: false }; g.state = g.state.map(x => (x === 'off' ? 'ok' : x)); }
    return undefined;
  });
  answer('market.openSource', () => undefined);
  answer('market.report', () => undefined);
  answer('updates.app', () => app);
  answer('home.list', () => items);
  answer('plugins.list', () => rows);

  const setMarket = (v: MarketView): void => { mv = v; emit('market.changed', mv); };
  const setPu = (v: Partial<PluginUpdatesView>): void => { pu = { ...pu, ...v }; emit('market.updates.changed', pu); };
  const setApp = (v: Partial<AppUpdateView>): void => { app = { ...app, ...v }; emit('updates.app.changed', app); };
  const setItems = (v: HomeItem[]): void => { items = v; emit('home.changed', items); };
  const setRows = (v: PluginRow[]): void => { rows = v; emit('plugins.changed', rows); };
  const gate = (g: MarketGate, state: IndexState): MarketView => ({ ...base(), gate: g, state });

  // Home again: after the scripted host is gone too
  const home = async (): Promise<boolean> => {
    await click(h, '.rail .ri.host[title="Home"]');
    return until(5_000, async () => (await route()) === 'home' && (await exists('.tscroll .tiles')));
  };
  try {
    // ---- navigation ---------------------------------------------------------------------------------------------------------------------------------
    const settingsPage = async (name: string): Promise<boolean> => {
      if (!(await route())?.startsWith('settings:')) await click(h, '.rail .ri.host[title="Settings"]');
      if (!(await until(5_000, () => exists(`.snav .si[data-page="${name}"], .stabs span[data-page="${name}"]`)))) return false;
      await click(h, `.snav .si[data-page="${name}"], .stabs span[data-page="${name}"]`);
      return until(5_000, async () => (await route()) === `settings:${name}`);
    };
    const openList = async (): Promise<boolean> => {
      if (!(await until(5_000, () => exists('.rail .ri.host[title="Marketplace"]')))) return false;
      await click(h, '.rail .ri.host[title="Marketplace"]');
      return until(8_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0);
    };
    const openEntry = async (name: string, id: string): Promise<boolean> => {
      await q<boolean>(`(() => { const e = ${cardJs(name)}; if (!e) return false; e.click(); return true; })()`);
      return until(8_000, async () => (await route()) === `market:${id}` && (await exists('.pg h1')));
    };
    const backToList = async (): Promise<boolean> => { await click0('.pg .crumb span'); return until(5_000, async () => (await route()) === 'market' && (await count('.main .tscroll .pc')) > 0); };
    const tilesDrawn = (n: number) => until(5_000, async () => (await count('.tile[data-id]')) === n);

    // ---- the Marketplace ----------------------------------------------------------------------------------------------------------------------------
    check('SHOT-b5b-wide', await c.setSize(1280, 800));
    setMarket(base());
    check('SHOT-b5b-mp-list-open', await openList());
    await c.mainShot('b5b-mp-list');
    check('SHOT-b5b-mp-page-open', await openEntry('Intel Watch', 'x.intel'));
    await c.mainShot('b5b-mp-page');
    check('SHOT-b5b-mp-back', await backToList());
    // an install running: the card's own Install opens the page and starts it; the scripted host reports the steps
    check('SHOT-b5b-mp-install-click', await q<boolean>(`(() => { const e = ${cardJs('Intel Watch')}?.querySelector('.ft .btn'); if (!e) return false; e.click(); return true; })()`)
      && await until(5_000, async () => (await route()) === 'market:x.intel' && (await exists('.pg h1'))));
    emit('market.install.state', { id: 'x.intel', phase: 'downloading', received: Math.round(1.2 * MB), total: Math.round(3.4 * MB) } satisfies MarketInstallState);
    // The click alone draws a meter at 0 of 0: the shot waits for the scripted event's numbers (1.2 of 3.4 MB, 35 %), so it shows the installing state.
    check('SHOT-b5b-mp-installing', await until(5_000, () => q<boolean>(`(document.querySelector('.pg .inst-r')?.textContent ?? '').trim() === 'Downloading 1.2 of 3.4 MB' && document.querySelector('.pg .meter i')?.style.width === '35%'`)));
    await sleep(300);
    await c.mainShot('b5b-mp-installing');
    emit('market.install.state', { id: 'x.intel', phase: 'failed', error: 'hash_mismatch' } satisfies MarketInstallState);
    check('SHOT-b5b-mp-failed', await until(5_000, () => exists('.pg .err')));
    await c.mainShot('b5b-mp-install-failed');
    (release as ((s: MarketInstallState) => void) | null)?.({ id: 'x.intel', phase: 'failed', error: 'hash_mismatch' });
    release = null;
    await sleep(300);
    check('SHOT-b5b-mp-back2', await backToList());
    // a revoked plugin: its page, wide and narrow
    check('SHOT-b5b-mp-revoked-open', await openEntry('Wormhole Log', 'x.worm') && await until(3_000, () => exists('.pg .inst')));
    await c.mainShot('b5b-mp-revoked');
    await backToList();
    // the index failing: not reachable (the list stays, Install off), then not verified (the banner)
    setMarket({ ...base(), state: { phase: 'error', reason: 'offline', held, checkedAt: NOW - 30_000 } });
    check('SHOT-b5b-mp-offline', await until(5_000, async () => (await count('.mp-bar .tag')) > 0));
    await c.mainShot('b5b-mp-not-reachable');
    setMarket(gate('verify_failed', { phase: 'error', reason: 'verify_failed', held, checkedAt: NOW - 30_000 }));
    check('SHOT-b5b-mp-unverified', await until(5_000, () => exists('.main .banner')));
    await sleep(300);
    await c.mainShot('b5b-mp-not-verified');
    setMarket(base());
    await sleep(300);
    // the screenshot gallery: loaded, no shots, off with the Load button, one failed, and the larger view (also on a failed one), at this size
    const gallery = async (): Promise<void> => {
      const tiles = '.pg .mp-shots-l .mp-shot';
      check('SHOT-b5b-gal-open', await openEntry('Intel Watch', 'x.intel') && await until(5_000, async () => (await count(`${tiles} img`)) === 3 && (await q<boolean>(`[...document.querySelectorAll('${tiles} img')].every(i => i.complete && i.naturalWidth > 0)`))));
      await c.mainShot('b5b-mp-gallery');
      check('SHOT-b5b-gal-view', (await click0(`${tiles}:not(.ld):not(.off):not(.failed)`, 1)) && await until(3_000, () => exists('.mp-shotv .mp-shotv-im[src^="data:image/"]')));
      await c.mainShot('b5b-mp-gallery-view');
      await click0('.mp-shotv-x');
      check('SHOT-b5b-gal-view-closed', await until(3_000, async () => !(await exists('.mp-shotv'))));
      await backToList();
      check('SHOT-b5b-gal-none', await openEntry('Lootsplit', 'x.loot') && !(await exists('.pg .mp-shots')));
      await c.mainShot('b5b-mp-gallery-none');
      await backToList();
      check('SHOT-b5b-gal-off', await openEntry('Fit Checker', 'x.fit') && await until(5_000, () => exists('.pg .mp-shots-load')));
      await c.mainShot('b5b-mp-gallery-off');
      await backToList();
      check('SHOT-b5b-gal-failed', await openEntry('Market Watch', 'x.market') && await until(5_000, async () => (await count(`${tiles}.failed`)) === 1 && (await count(`${tiles} img`)) === 2));
      await c.mainShot('b5b-mp-gallery-failed');
      check('SHOT-b5b-gal-view-failed', (await click0(`${tiles}:not(.ld):not(.off):not(.failed)`, 0)) && await until(3_000, () => exists('.mp-shotv')));
      await click0('.mp-shotv-nx');
      check('SHOT-b5b-gal-view-failed-state', await until(3_000, () => exists('.mp-shotv .mp-shotv-b .mp-shot.failed')));
      {
        const fit = await q<{ vh: number; r: Record<string, [number, number] | null> }>(`(() => { const r = {}; for (const [k, s] of [['dlg', '.dlg.mp-shotv'], ['foot', '.mp-shotv .dlg-f'], ['cap', '.mp-shotv-c'], ['prev', '.mp-shotv-p'], ['next', '.mp-shotv-nx']]) { const e = document.querySelector(s); const b = e && e.getBoundingClientRect(); r[k] = b ? [Math.round(b.top), Math.round(b.bottom)] : null; } return { vh: window.innerHeight, r }; })()`);
        const boxes = Object.values(fit.r);
        check('SHOT-b5b-gal-view-failed-fits', boxes.every(b => b !== null && b[0] >= 0 && b[1] <= fit.vh), `viewport ${fit.vh}, [top, bottom] ${JSON.stringify(fit.r)}`);
      }
      await c.mainShot('b5b-mp-gallery-view-failed');
      await click0('.mp-shotv-x');
      await until(3_000, async () => !(await exists('.mp-shotv')));
      await backToList();
    };
    await gallery();
    // narrow: the list, a page and the revoked page
    check('SHOT-b5b-narrow', await c.setSize(960, 600));
    check('SHOT-b5b-mp-narrow-list', await until(5_000, async () => (await count('.main .tscroll .pc')) > 0));
    await c.mainShot('b5b-mp-list');
    check('SHOT-b5b-mp-narrow-page', await openEntry('Intel Watch', 'x.intel'));
    await c.mainShot('b5b-mp-page');
    await backToList();
    check('SHOT-b5b-mp-narrow-revoked', await openEntry('Wormhole Log', 'x.worm'));
    await c.mainShot('b5b-mp-revoked');
    await backToList();
    await gallery();

    // ---- Settings > Updates -------------------------------------------------------------------------------------------------------------------------
    setApp({ state: { phase: 'current', checkedAt: NOW - 12 * 60_000 - 5_000 } });
    check('SHOT-b5b-up-open-narrow', await settingsPage('updates') && await until(5_000, () => exists('.g2c .slab, .spage .slab')));
    await c.mainShot('b5b-updates-current');
    check('SHOT-b5b-up-wide', await c.setSize(1280, 800));
    check('SHOT-b5b-up-current', await until(5_000, () => exists('.g2c .slab')));
    await c.mainShot('b5b-updates-current');
    setApp({ latest: { version: '0.9.1', released: '2026-10-26T12:00:00Z' }, state: { phase: 'ready', version: '0.9.1' } });
    check('SHOT-b5b-up-ready', await until(5_000, () => q<boolean>(`[...document.querySelectorAll('.spage .btn')].some(b => b.textContent.trim() === 'Restart now')`)));
    await c.mainShot('b5b-updates-ready');
    // a release waits and "Update automatically" is off: Download now, with What's new open (the notes of a release, five lines)
    const notes = ['- Plugin updates now show on this page.', '- A plugin that asks for new permissions waits for your review.', '- Install is switched off with a reason when the plugin list is not trusted.', '- The Marketplace has Check now and Uninstall.', '- Smaller fixes.'].join('\n');
    setApp({ auto: false, state: { phase: 'available', version: '0.9.1', notes, checkedAt: NOW - 60_000 } });
    check('SHOT-b5b-up-available', await until(5_000, () => q<boolean>(`[...document.querySelectorAll('.spage .btn')].some(b => b.textContent.trim() === 'Download now')`)));
    await q(`(() => { const l = document.querySelector('.spage .lnk'); if (l && l.getAttribute('aria-expanded') !== 'true') l.click(); return true; })()`);
    await sleep(400);
    await c.mainShot('b5b-updates-available');
    setApp({ auto: true });
    // problems: the app's check failed the trust chain and the plugin list is not trusted either
    const rowsBlock: PluginUpdateRow[] = [
      row('x.route', 'Route Planner', { colorClass: 'c-jf', from: '1.2.0', to: '1.3.0' }),
      row('x.fleet', 'Fleet Board', { colorClass: 'c-fleets', from: '0.9.4', to: '1.0.0', review: true, newPermissions: true }),
      row('x.intel2', 'Intel Watch', { colorClass: 'c-intel', from: '1.1.0', to: '1.2.0', review: true, identity: { manual: false, author: { from: 'Review Author', to: 'Revіew Author', lookalike: true } } }),
      row('x.loot', 'Lootsplit', { colorClass: 'c-abyss', from: '1.0.2', to: '1.0.3', phase: 'downloading', progress: { received: Math.round(1.2 * MB), total: Math.round(3.4 * MB) } }),
      row('x.market', 'Market Watch', { colorClass: 'c-fit', from: '1.0.2', to: '2.0.1', phase: 'staged' }),
      row('x.fit', 'Fit Checker', { colorClass: 'c-multi', from: '0.9.0', to: '0.9.4', phase: 'failed', error: 'hash_mismatch' }),
    ];
    setApp({ state: { phase: 'error', reason: 'verify_failed', checkedAt: NOW - 30 * 60_000 } });
    setMarket(gate('verify_failed', { phase: 'error', reason: 'verify_failed', held, checkedAt: NOW - 30_000 }));
    setPu({ index: { phase: 'error', reason: 'verify_failed', held, checkedAt: NOW - 30_000 }, rows: rowsBlock.slice(0, 2), upToDate: 4 });
    await sleep(500);
    check('SHOT-b5b-up-problems', await exists('.spage .stl.bad'));
    await c.mainShot('b5b-updates-problems');
    // the plugins block: everything open, rows of every kind
    setApp({ latest: { version: '0.9.0', released: '2026-10-20T12:00:00Z' }, state: { phase: 'current', checkedAt: NOW - 2 * 60_000 } });
    setMarket(base());
    setPu({ index: OK, auto: true, rows: rowsBlock, upToDate: 3 });
    await sleep(500);
    await q<boolean>(`(() => { const e = document.querySelector('.spage .g2c > .slab:nth-child(2)'); if (e) e.scrollIntoView({ block: 'start' }); return true; })()`);
    check('SHOT-b5b-up-plugins', await until(5_000, async () => (await count('.spage .g2c > .slab:nth-child(2) .hr')) >= 6));
    await c.mainShot('b5b-updates-plugins');

    // ---- Settings > Plugins with update rows --------------------------------------------------------------------------------------------------------
    const prow = (id: string, name: string, color: string, icon: string, o: Partial<PluginRow> = {}): PluginRow =>
      ({ id, name, version: '1.0.0', colorClass: color, icon, on: true, muted: false, canNotify: false, tag: null, removable: true, popped: false, hasSettings: false, ...o });
    setRows([
      prow('x.route', 'Route Planner', 'c-jf', 'truck', { version: '1.2.0', update: { version: '1.3.0', review: false } }),
      prow('x.fleet', 'Fleet Board', 'c-fleets', 'grid', { version: '0.9.4', update: { version: '1.0.0', review: true } }),
      prow('x.intel2', 'Intel Watch', 'c-intel', 'radar', { version: '1.1.0', update: { version: '1.2.0', review: true } }),
      prow('x.market', 'Market Watch', 'c-fit', 'spark', { version: '1.0.2', update: { version: '2.0.1', review: false } }),
      prow('x.worm', 'Wormhole Log', 'c-multi', 'vortex', { version: '0.9.0', revoked: true, update: { version: '0.9.1', review: false } }),
      prow('x.fit', 'Fit Checker', 'c-abyss', 'cpu'),
    ]);
    for (const [w, hh] of [[1280, 800], [960, 600]] as const) {
      await c.setSize(w, hh);
      const open = await settingsPage('plugins') && await until(5_000, () => exists('.spage .tbl > div[data-plugin]'));
      check(`SHOT-b5b-plugins-${w}x${hh}`, open);
      await sleep(300);
      await c.mainShot('b5b-plugins-updates');
    }

    // ---- Home: the update tiles and the revoked tiles -----------------------------------------------------------------------------------------------
    const running = (id: string, name: string, color: string, icon: string, title: string, lines: string[], o: Partial<HomeItem> = {}): HomeItem =>
      item(id, name, color, icon, { version: '1.2.0', tile: summary(title, lines), ...o });
    const updateItems: HomeItem[] = [
      running('x.route', 'Route Planner', 'c-jf', 'truck', 'Jita to Amarr', ['9 jumps, all safe'], { update: { version: '1.3.0', review: false } }),
      running('x.intel2', 'Intel Watch', 'c-intel', 'radar', 'Hostile x3', ['1DQ1-A, 4 Loki'], { update: { version: '1.2.0', review: true } }),
      running('x.market', 'Market Watch', 'c-fit', 'spark', 'Prices', ['3 items moved'], { update: { version: '2.0.1', review: false } }),
      running('x.fleet', 'Fleet Board', 'c-fleets', 'grid', 'Fleet', ['12 pilots, 2 ships']),
    ];
    const revokedItems: HomeItem[] = [
      running('x.route', 'Route Planner', 'c-jf', 'truck', 'Jita to Amarr', ['9 jumps, all safe']),
      item('x.worm', 'Wormhole Log', 'c-multi', 'vortex', { version: '0.9.0', state: 'revoked', tile: summary('Holes', ['4 open', 'last scan 2 h ago'], '2') }),
      item('x.worm2', 'Old Intel', 'c-intel', 'radar', { version: '1.0.0', state: 'revoked', update: { version: '1.0.1', review: false }, tile: summary('Hostile', ['Jita'], '3') }),
      item('x.worm3', 'Fit Checker', 'c-abyss', 'cpu', { version: '0.9.0', state: 'revoked', update: { version: '0.9.4', review: true } }),
    ];
    setPu({ rows: [row('x.market', 'Market Watch', { colorClass: 'c-fit', from: '1.0.2', to: '2.0.1', phase: 'staged' })] });
    for (const [w, hh] of [[1280, 800], [960, 600]] as const) {
      await c.setSize(w, hh);
      setItems(updateItems);
      const ok = await home() && await tilesDrawn(updateItems.length);
      check(`SHOT-b5b-tile-update-${w}x${hh}`, ok);
      await sleep(500);
      await c.mainShot('b5b-tile-update');
      setItems(revokedItems);
      check(`SHOT-b5b-tile-revoked-${w}x${hh}`, await tilesDrawn(revokedItems.length));
      await sleep(500);
      await c.mainShot('b5b-tile-revoked');
    }

    // ---- the update prompt: with Keep, and for a copy that is not signed ----------------------------------------------------------------------------
    const PM = 'x.prompt';
    const NEW: PermLine[] = [
      { kind: 'network', title: 'Contact 1 more server', detail: 'The plugin may send requests to this server.', mono: ['api.example.com'], new: true },
      { kind: 'hotkeys', title: 'Register hotkeys', detail: 'Keys that work while EVE is in front.', mono: [], new: true },
    ];
    const KEPT: PermLine[] = [{ kind: 'notifications', title: 'Show notifications', detail: 'Toasts and the notification list.', mono: [] }];
    const view = (o: Partial<PromptView>): PromptView => ({
      id: h.prompts.reserve(), pluginId: PM, name: 'Market Watch Pro', author: 'Vael Industries', version: '1.1.0', colorClass: 'c-intel', kind: 'update',
      lines: NEW, unchanged: KEPT, previousVersion: '1.0.3', charactersAsked: false, ...o,
    });
    const dialogUp = () => until(10_000, async () => h.prompts.current()?.pluginId === PM && await exists('.scrim .dlg'));
    const answerBtn = (label: string) => pageG<boolean>(h, `(() => { const b = [...document.querySelectorAll('.dlg-f .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
    const gone = () => until(10_000, async () => h.prompts.current() === null && !(await exists('.scrim')));
    const prompt = async (name: string, v: PromptView, button: string): Promise<boolean> => {
      void h.prompts.enqueue(PM, v, v.id).catch(() => undefined);
      const up = await dialogUp();
      await sleep(650); // a new dialog ignores its buttons for 500 ms
      check(`SHOT-${name}-shown`, up);
      if (up) await c.mainShot(name);
      const ok = (await answerBtn(button)) && await gone();
      check(`SHOT-${name}-answered`, ok);
      return up && ok;
    };
    for (const [w, hh] of [[1280, 800], [960, 600]] as const) {
      await c.setSize(w, hh);
      await home();
      await prompt('b5b-prompt-keep', view({ source: 'market', keepVersion: '1.0.3' }), 'Keep 1.0.3');
      await prompt('b5b-prompt-not-signed', view({ source: 'manual', kind: 'install', previousVersion: undefined, lines: NEW.map(l => ({ ...l, new: undefined })), unchanged: [] }), 'Deny');
    }

    // ---- Latte: the marketplace list, the Updates page and the prompt ------------------------------------------------------------------------------
    {
      const CAT = 'dev.evecyno.theme.catppuccin';
      await c.setSize(1280, 800);
      const added = !h.themes.list().some(p => p.id === CAT);
      if (added) await h.appearance.addBundled(CAT);
      const t = `pkg:${CAT}/latte`;
      await h.appearance.set({ theme: t });
      const themed = await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === t);
      await sleep(500);
      check('SHOT-b5b-latte', themed);
      setMarket(base());
      check('SHOT-b5b-latte-list', await openList());
      await c.mainShot('b5b-latte-mp-list');
      setPu({ rows: rowsBlock });
      check('SHOT-b5b-latte-updates', await settingsPage('updates') && await until(5_000, () => exists('.g2c .slab')));
      await sleep(400);
      await c.mainShot('b5b-latte-updates');
      await home();
      await prompt('b5b-latte-prompt', view({ source: 'market', keepVersion: '1.0.3' }), 'Keep 1.0.3');
      await shotBaseTheme(h);
      if (added) await shotRemoveCatppuccin(h);
      if (!SHOT_THEME) await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) !== t);
    }
  } finally {
    // the scripted host goes whatever happened above: the product's handlers and emitters are back, so a failed check cannot leave a later mode on stand-ins
    server.emit = realEmit as typeof server.emit;
    for (const [m, fn] of saved) { if (fn) server.handlers.set(m, fn); else server.handlers.delete(m); }
  }
  await c.setSize(1280, 800);
  await home();
}
