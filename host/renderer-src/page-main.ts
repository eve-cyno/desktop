// Entry of the main window page: the title bar, the rail, and Home or one plugin's full view in `.main`.
import './theme.js';
import { call, on } from './bridge.js';
import { $ } from './dom.js';
import { initChrome } from './chrome.js';
import { initBusy } from './busy.js';
import { cancelDrag, dragging, refreshAsOf, renderHome, setReorderHooks } from './home.js';
import type { Mode } from './home.js';
import { renderRail } from './rail.js';
import { mainModeFor } from './widthmode.gen.js';
import { openMoreMenu, openTileMenu } from './menus.js';
import type { MenuNav } from './menus.js';
import { requestUninstall } from './settings-plugins.js';
import { requestAgain } from './settings-sources.js';
import { openPalette } from './palette.js';
import { closeAllPopups, closeAnchored } from './layer.js';
import { closeCard } from './hovercard.js';
import { guardDrops, isHostChord, isOn } from './common.js';
import { initMarketGate, marketVisible, onMarketChange } from './marketgate.js';
import { FullView, bodyOf } from './fullview.js';
import { initNotify } from './notify.js';
import { initStatus } from './status.js';
import { initChips } from './chips.js';
import { mountOverview } from './overview.js';
import type { Overview } from './overview.js';
import { initPrompt } from './prompt.js';
import { initWizard } from './wizard.js';
import { initOnboarding } from './onboarding.js';
import { mountSettings } from './settings.js';
import type { Settings } from './settings.js';
import { mountMarket, requestSearch } from './market.js';
import type { MarketHandle } from './market.js';
import { AfterBoot, charactersAfter } from './afterboot.js';
import type { HomeItem } from '../shared/hostui';

guardDrops();
const win = $(document.body, '.win');
const wizard = initWizard(win); // the dialog follows round.state and wizard.open from the start
const main = $(win, '.main');
const rail = $(win, '.rail');
const legalFoot = $(win, '.legal-foot'); // the FC disclaimer: hidden while a running plugin's full view is open (its own footer shows the text), shown on Home, Settings and every host page

// The expandable rail. The start state is the `data-rail` attribute the host put on <html>, applied here, before any await,
// so the first paint has the rail's width; after that this page alone keeps it (the attribute goes stale).
let railOpen = document.documentElement.dataset.rail === 'open';
const railToggle = $(rail, '.ri.host.rail-toggle');
function showRail(open: boolean): void {
  railOpen = open;
  rail.classList.toggle('open', open);
  const label = open ? 'Collapse sidebar' : 'Expand sidebar';
  railToggle.title = label;
  railToggle.setAttribute('aria-label', label);
  $(railToggle, '.rname').textContent = label;
  $(railToggle, 'use').setAttribute('href', `#${open ? 'i-chl' : 'i-chr'}`);
}
showRail(railOpen);
// The width mode `.main` is drawn for: the window's own (`.win[data-mode]`), or with the rail open that of the width left beside it.
const mainMode = (): Mode => mainModeFor((win.dataset.mode as Mode | undefined) ?? 'g3', railOpen, window.innerWidth);
// A menu or card hangs at a point of the drawing that is about to move; `closeCard` also stops one that is still opening (not on the stack yet).
const closeHanging = (): void => { closeAllPopups(); closeCard(); };
const redrawOnMode = (): void => { if (current === null && mainMode() !== drawnMode) { cancelDrag(); closeAnchored(); closeCard(); render(); } }; // only a width mode change redraws; the palette and the notification panel stay

let items: HomeItem[] = [];
let known: HomeItem[] = []; // main's last list (home.list or home.changed): where a refused reorder returns to
let current: string | null = null; // the plugin whose view is open; null is Home
let drawnMode: Mode | undefined;   // the width mode the home page was drawn for
let route: 'home' | 'characters' | 'market' | `market:${string}` | `settings:${string}` = 'home'; // what `.main` shows while no plugin view is open: Home, the character overview, the Marketplace (`market`, or `market:<listing id>`) or a Settings page
let overview: Overview | undefined;         // the overview while `.main` shows it
let settings: Settings | undefined;         // Settings while `.main` shows it
let marketPage: MarketHandle | undefined;   // the Marketplace while `.main` shows it

const showHome = (): void => { closeAllPopups(); current = null; route = 'home'; render(); };
const showCharactersHere = (): void => { closeAllPopups(); current = null; route = 'characters'; render(); };
const showSettings = (pg = 'characters'): void => { closeAllPopups(); current = null; route = `settings:${pg}`; render(); };
// The Marketplace: the list (`id` null) or one listing's page. The entry points call this (the top bar button, the rail item, the Add plugin tile, the palette).
const showMarket = (id: string | null = null): void => { closeAllPopups(); current = null; route = id === null ? 'market' : `market:${id}`; render(); };
// While the overview has its own window, the rail's Characters item, a chip and the palette bring that window forward instead.
// `focus`: the character whose row the overview shows; sent again once the overview is drawn here (a later change event may have dropped it meanwhile).
const showCharacters = (focus?: number): void => {
  const here = (): void => { showCharactersHere(); if (focus !== undefined) void call('characters.focus', { characterId: focus }).catch(() => {}); };
  void call('characters.focusWindow', {}).then(focused => { if (!focused) here(); }, here);
};
// A plugin's characters.open (API 1.17.0): the focus reaches the model first, as a chip's does, so the overview shows the pilot in its own window too.
const showFromPlugin = (focus?: number): void => {
  if (focus !== undefined) void call('characters.focus', { characterId: focus }).catch(() => {});
  showCharacters(focus);
};
// "Open in its own window": the overview opens there and the main window shows Home.
const popoutOverview = (): void => { void call('characters.popout', {}).then(() => showHome(), () => {}); };
const open = (id: string): void => {
  closeAllPopups(); // a popup never outlives the view it was opened over
  // A popped-out plugin has no view here: the host brings its own window to the front and this window keeps what it shows.
  if (!items.find(i => i.id === id)?.popped) { current = id; route = 'home'; }
  void call('plugin.open', { id }).catch(() => {});
  render();
};
const popout = (id: string): void => { closeAllPopups(); void call('plugin.popout', { id }).catch(() => {}); };
// The menus' entries that leave for Settings: the plugin's form, its Privacy slab, the Plugins page with the uninstall question.
const menuNav: MenuNav = { settings: id => showSettings(`plugins/${id}`), permissions: id => showSettings(`privacy/${id}`), uninstall: id => { requestUninstall(id); showSettings('plugins'); } };
const view = new FullView(main, { home: showHome, manage: id => showSettings(`privacy/${id}`), nav: menuNav });
const palette = { home: showHome, open, popout, characters: (focus?: number) => showCharacters(focus), add: () => wizard.open('add'), reauth: () => wizard.open('reauth'), current: (): string | null => current,
  market: (q: string): void => { requestSearch(q); showMarket(); }, settings: (pg: string): void => showSettings(pg) };
const railActions = { open, more: (hidden: HomeItem[], opener: HTMLElement): void => { void openMoreMenu(hidden, opener, open).catch(() => {}); } };
const tileActions = {
  open, market: (): void => showMarket(), uninstall: menuNav.uninstall,
  again: (address: string): void => { requestAgain(address); showSettings('plugins'); },
  menu: (it: HomeItem, x: number, y: number, opener: HTMLElement): void => { void openTileMenu(it, x, y, opener, menuNav).catch(() => {}); },
};

// Page and tab changes: each page draws into one `div.mo-page` child of `.main`; a rail click makes a new one (it fades in and rises, the old
// one goes at once), a redraw of the same page keeps it, so nothing replays. Title bar, top bar and rail are not in it and never move.
let pageEl: HTMLElement | undefined;
let pageKey = '';
function pageFor(key: string): HTMLElement {
  if (pageEl && pageKey === key && pageEl.parentElement === main) return pageEl;
  pageEl = document.createElement('div');
  pageEl.className = 'mo-page';
  pageKey = key;
  main.replaceChildren(pageEl);
  return pageEl;
}

function render(): void {
  try { draw(); } catch (e) { console.error('render failed', String((e as Error)?.stack ?? e).slice(0, 400)); }
}

function leaveOverview(): void { overview?.destroy(); overview = undefined; }
function leaveSettings(): void { settings?.destroy(); settings = undefined; }
function leaveMarket(): void { marketPage?.destroy(); marketPage = undefined; }

// The Marketplace's entry points: the top bar button and the rail item stay `hidden` in the markup and show while the host holds a verified list.
// Set before the rail is drawn: its More rule counts a host item only while it is shown.
function syncMarketEntry(): void {
  const on = marketVisible();
  for (const sel of ['.top .ib[title="Marketplace"]', '.rail .ri.host[title="Marketplace"]']) $(win, sel).hidden = !on;
}

function draw(): void {
  if (dragging()) return; // a drag in progress keeps its tiles; the drop redraws with the newest list (home.ts endDrag -> hooks.settle = render, entries included)
  syncMarketEntry();
  const it = current === null ? undefined : items.find(i => i.id === current);
  if (current !== null && (!it || !isOn(it) || it.popped)) { current = null; closeAllPopups(); } // the plugin went away, off (disabled, without consent, revoked) or into its own window: no popup stays over a view that is gone
  const hostRoute = route.startsWith('settings:') ? 'settings' : route.startsWith('market') ? 'market' : (route as 'home' | 'characters');
  // The FC disclaimer: hidden only while a running plugin's view fills the window (its own footer shows the text); the starting and crashed panels are the host's, so the host footer stays. Set before the rail is sized, which reads the height left for it.
  legalFoot.hidden = current !== null && !!it && bodyOf(it) === 'live';
  renderRail(rail, items, current, railActions, hostRoute);
  const onSettings = current === null && hostRoute === 'settings';
  $(win, '.top .ib[title="Settings"]').classList.toggle('on', onSettings);
  const onMarket = current === null && hostRoute === 'market';
  $(win, '.top .ib[title="Marketplace"]').classList.toggle('on', onMarket);
  if (current !== null && it) {
    leaveOverview();
    leaveSettings();
    leaveMarket();
    main.dataset.route = 'plugin';
    if (view.open === it.id) view.update(it); else view.show(it);
    return;
  }
  view.close();
  if (route === 'market' || route.startsWith('market:')) { // the Marketplace draws into `.main` itself and follows the host's events
    drawnMode = mainMode();
    leaveOverview();
    leaveSettings();
    const id = route === 'market' ? null : route.slice('market:'.length);
    const mp = pageFor('market');
    if (!marketPage) {
      mp.replaceChildren();
      marketPage = mountMarket(mp, {
        narrow: () => mainMode() === 'narrow', open: showMarket, openPlugin: open, uninstall: menuNav.uninstall, appearance: () => showSettings('appearance'), leave: showHome, sources: () => showSettings('plugins'),
      }, id);
    } else { marketPage.show(id); marketPage.relayout(); }
    main.dataset.route = route;
    return;
  }
  leaveMarket();
  if (route.startsWith('settings:')) { // Settings draws into `.main` itself: the shell, then the page of the route
    drawnMode = mainMode();
    leaveOverview();
    const pg = route.slice('settings:'.length);
    const sp = pageFor('settings');
    if (!settings) {
      sp.replaceChildren();
      settings = mountSettings(sp, { narrow: () => mainMode() === 'narrow', reauth: id => wizard.open('reauth', id), add: () => wizard.open('add'), navigate: showSettings }, pg);
    } else { settings.show(pg); settings.refresh(); }
    route = `settings:${settings.page()}`; // an unknown page falls back to the first shown one
    main.dataset.route = route;
    return;
  }
  leaveSettings();
  if (route === 'characters') { // the overview draws into `.main` itself and follows the host's events; opening it asks for fresh values once
    drawnMode = mainMode();
    const cp = pageFor('characters');
    if (!overview || main.dataset.route !== 'characters') {
      overview?.destroy();
      main.dataset.route = 'characters';
      cp.replaceChildren();
      overview = mountOverview(cp, { compact: () => mainMode() === 'narrow', home: showHome, popout: popoutOverview, add: () => wizard.open('add'), settings: () => showSettings('characters') });
    } else overview.relayout(); // the rail or the window changed the mode under it
    return;
  }
  leaveOverview();
  main.dataset.route = 'home';
  drawnMode = mainMode();
  renderHome(pageFor('home'), items, drawnMode, tileActions);
}

let booted = false;
// What the host asked this page to show while it was starting (overview.show, view.show, a plugin's characters.show): the last request wins.
const afterBoot = new AfterBoot();

async function boot(): Promise<void> {
  // The Marketplace's entry points and Update buttons follow the host's word (market.changed): redrawn when they change, once the page is up.
  onMarketChange(() => { if (booted) render(); });
  // The palette opens on the host's word (Ctrl+K in a plugin view): the listener is up before anything is awaited, like view.show.
  on('palette.open', () => { void openPalette(palette).catch(() => {}); });
  // "Back to main window" in a pop-out: this page shows the plugin's full view. The listener is up before anything is awaited, so an
  // event that arrives while the page is still starting is kept until the plugin list is in.
  // The plugin list may still say `popped` (home.changed follows a moment later): the pop-out is closed by now, so the page drops the flag itself.
  on('overview.show', () => { if (booted) showCharactersHere(); else afterBoot.set({ kind: 'overview' }); });
  // A plugin's characters.open (API 1.17.0): the Characters page, focused on the character the host names, as a chip click shows it (its own window when it has one).
  on('characters.show', d => { if (booted) showFromPlugin(d.focus); else afterBoot.set(charactersAfter(d.focus)); });
  on('view.show', d => {
    items = items.map(i => (i.id === d.pluginId ? { ...i, popped: false } : i));
    if (booted) open(d.pluginId); else afterBoot.set({ kind: 'view', id: d.pluginId });
  });
  await initChrome(win);
  await initBusy(win);
  initPrompt(win);
  // A chip shows the overview with its character focused, and so does the palette's character row (its own navigation). `characters.changed` only carries the focus to the overview; it never navigates, or a late event would pull a user who has moved on back.
  const chips = initChips(win, { focus: id => { void call('characters.focus', { characterId: id }).catch(() => {}); showCharacters(id); }, overview: () => showCharacters(), add: () => wizard.open('add') });
  await Promise.all([initNotify(win, showSettings), initStatus(win), chips.ready, initMarketGate()]);
  const railHome = $(rail, '.ri.host[title="Home"]');
  railHome.tabIndex = 0; // focusable like the other rail items: the focus falls back here when the last plugin item goes
  railHome.setAttribute('role', 'button');
  railHome.addEventListener('click', showHome);
  railHome.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showHome(); } });
  const railChars = $(rail, '.ri.host[title="Characters"]');
  railChars.tabIndex = 0;
  railChars.setAttribute('role', 'button');
  railChars.addEventListener('click', () => showCharacters());
  railChars.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showCharacters(); } });
  // Settings: the top bar's button and the rail's item open the Characters page; in Settings they stay where they are.
  for (const sel of ['.top .ib[title="Settings"]', '.rail .ri.host[title="Settings"]']) {
    const el = $(win, sel);
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.addEventListener('click', () => { if (!(current === null && route.startsWith('settings:'))) showSettings(); });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } });
  }
  // The Marketplace: the top bar's button and the rail's item open the list. Both stay `hidden` in the markup and show while a verified list is held (syncMarketEntry).
  for (const sel of ['.top .ib[title="Marketplace"]', '.rail .ri.host[title="Marketplace"]']) {
    const el = $(win, sel);
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.addEventListener('click', () => { if (!(current === null && route.startsWith('market'))) showMarket(); });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } });
  }
  for (const el of rail.querySelectorAll<HTMLElement>('.ri.host')) el.setAttribute('aria-label', el.title); // set here, not in the markup (the parity test pins the static tags)
  on('home.changed', list => { items = list; known = list; render(); });
  on('window.state', redrawOnMode);
  window.addEventListener('resize', redrawOnMode); // with the rail open the main mode also changes inside one window mode
  railToggle.tabIndex = 0;
  railToggle.setAttribute('role', 'button');
  const flip = (): void => {
    closeHanging(); // the rail's width moves the whole page, with or without a mode change
    showRail(!railOpen);
    render(); // refits the rail and redraws the page if its mode changed
    void call('home.rail', { open: railOpen }).catch(e => { console.warn('rail state not saved', e); }); // a failed call keeps what is shown
  };
  railToggle.addEventListener('click', flip);
  railToggle.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
  setReorderHooks({ order: ids => { const by = new Map(items.map(i => [i.id, i])); items = [...ids.map(id => by.get(id)).filter((i): i is HomeItem => i !== undefined), ...items.filter(i => !ids.includes(i.id))]; }, settle: render, rollback: () => { items = known; render(); } });
  // Ctrl+K opens the command palette: here, from the search field, and from a plugin view (the host sends `palette.open`).
  const openPal = (): void => { void openPalette(palette).catch(() => {}); };
  document.addEventListener('keydown', e => { if (isHostChord(e)) { e.preventDefault(); openPal(); } });
  const search = $(win, '.top .search');
  search.tabIndex = 0;
  search.setAttribute('role', 'button');
  search.addEventListener('click', openPal);
  search.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPal(); } });
  setInterval(() => refreshAsOf(main), 60_000); // relative times move once a minute
  try { items = await call('home.list', {}); } catch { items = []; }
  known = items;
  booted = true;
  const a = afterBoot.take();
  if (a?.kind === 'overview') showCharactersHere(); // the overview window went back to the main window while this page was starting
  else if (a?.kind === 'view') { items = items.map(i => (i.id === a.id ? { ...i, popped: false } : i)); open(a.id); }
  else { render(); if (a?.kind === 'characters') showFromPlugin(a.focus); } // Home first: with the overview in its own window that window comes forward and this one keeps Home
}

void boot().then(() => { document.body.dataset.booted = 'true'; void initOnboarding(); }); // the first-run wizard rises once the page is up
