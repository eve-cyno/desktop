import { api } from '../host.js';
import { MapApp } from '../app/app.js';
import { wireSuspend } from '../app/suspend.js';
import { readStyle } from '../render/style.js';
import { mapMotion } from '../render/motion.js';
import { applyTheme, loadTheme, motionOf, type MotionLevel } from './theme-view.js';
import { mountViews } from './tabs-view.js';
import { mountLinks } from './links-view.js';
import { mountCharacters } from './characters-view.js';
import { exclusiveTools } from './panels.js';
import { mountLayers } from './layers-view.js';
import { mountSearch } from './search-view.js';
import { mountRoute } from './route-view.js';
import { mountSend } from './send-view.js';
import { SendModel, type RouteSnapshot } from '../logic/sendflow.js';
import { MenuController } from '../app/menuactions.js';
import { mountToast } from './toast-view.js';
import { NOTHING_PINNED } from '../logic/menukeys.js';
import { defaultPrefs, mergeLate, Prefs } from '../app/prefs.js';
import type { UiPrefs } from '../app/prefs.js';

const root = document.querySelector<HTMLElement>('[data-t="map"]')!;
const canvas = root.querySelector<HTMLCanvasElement>('[data-t="canvas"]')!;
const eve = api();

// The canvas look is read from the computed style of the canvas (the design's canvas tokens), so the theme goes on first.
const style = () => {
  const st = readStyle(name => getComputedStyle(canvas).getPropertyValue(name));
  root.style.setProperty('--map-ring-shown', st.colors['--map-ring']);   // the ring colour as drawn (lifted for contrast): the list's ring mark uses it too (static/main.css, extension block)
  return st;
};
// The app starts first: the theme must not gate the service handlers (a held call is dropped after the host's hold time).
export const app = new MapApp({ api: eve, root });
void app.start();
const THEME_MS = 1000;
let restyle: (() => void) | null = null;   // set once the views exist: a theme that arrives after the wait must repaint the canvas too
let motion: MotionLevel | null = null;   // the host's motion level, null while the host sends none (theme-view.ts motionOf)
const useTheme = (t: Parameters<typeof applyTheme>[2]): void => { motion = motionOf(t); applyTheme(document, root, t); try { restyle?.(); } catch { /* a missing token keeps the old look */ } };
let newer = false;   // a theme.changed arrived: an older theme.get answer must not overwrite it
eve.theme?.onChanged(t => { newer = true; useTheme(t); });
await loadTheme(eve.theme ? () => eve.theme!.get() : undefined, useTheme, THEME_MS, setTimeout, () => newer);   // an answer after the wait is applied when it arrives

// The saved state comes first (a slow or failing storage gives the defaults after the same wait as the theme); the view and the layer panel start from it and
// report every change back, which is written 500 ms later (and at once when the page goes away).
const prefs = new Prefs(eve.storage);
const loading = prefs.load();
let ui: UiPrefs = await Promise.race([loading, new Promise<UiPrefs>(r => setTimeout(() => r(defaultPrefs()), THEME_MS))]);
// Nothing is written until the stored state has been read (Prefs drops saves until then), so a slow storage cannot be overwritten by the defaults the page started on.
const update = (patch: Partial<UiPrefs>): void => { ui = { ...ui, ...patch }; prefs.save(ui); };
// A deliberate change (a layer hidden, a filter, the view) is written at once: the app can quit inside the 500 ms delay and the page gets no chance to flush then.
const updateNow = (patch: Partial<UiPrefs>): void => { ui = { ...ui, ...patch }; prefs.saveNow(ui); };

let menu: MenuController | null = null;   // made below, once the route panel, the send model and the characters exist; a click shortcut before that does nothing
const views = mountViews(app, root, canvas, style, { initial: { view: ui.view, regionId: ui.regionId, distance: ui.distance, regionsMode: ui.regionsMode }, onState: s => updateNow(s),
  onShortcut: (i, entryId) => menu?.runShortcut(i, entryId),
  onMenuKeyEmpty: () => toast?.message(NOTHING_PINNED, 'info'),
  shortcutsOn: () => app.shortcutsOn(),
  motion: () => mapMotion(motion, () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches, app.animateMapOn()) });
restyle = () => views.restyle();
// Hidden for 30 minutes: the drawing resources go, the layers and the expiry stay (app/suspend.ts). data-draw tells the host's probes which state the page is in.
let suspendFeed: { suspend(): void; resume(): void } = { suspend() {}, resume() {} };   // the characters feed stops polling while the page sleeps
wireSuspend(document, root, { suspend: () => { views.suspend(); suspendFeed.suspend(); }, resume: () => { views.resume(); suspendFeed.resume(); } });
const layers = mountLayers(app, root, { hidden: ui.hidden, kinds: ui.kinds, tags: ui.tags }, { setVisibility: v => views.setVisibility(v), setOverlay: ov => views.setOverlay({ ...ov, userBridges: ov.userRoute ? app.routeBridges : null, userWormholes: ov.userRoute ? app.routeWormholes : null, ...(ov.connections || app.routeVias.length ? { connections: { exits: [], lines: [], turnur: null, ...ov.connections, vias: app.routeVias } } : {}) }), onState: s => updateNow(s) });
mountLinks(app, root, views);
mountSearch(app, root, { focus: i => views.focus(i), menuKey: () => { if (!views.menuKey()) toast?.message(NOTHING_PINNED, 'info'); } });
let fromHand: (i: number | null) => void = () => {};
// Send to EVE: the model is made first (the route panel reports its route to the view, which exists only after the panel).
const sendModel = new SendModel({ characters: eve.characters, esi: eve.esi, storage: eve.storage, universe: () => app.universe, rules: () => route.inputs(), bridges: () => bridgesNow() }, ui.send);   // both are called only once the panel below exists
sendModel.onPrefs(p => update({ send: p }));
let send: ReturnType<typeof mountSend> | null = null;
let shownRoute: RouteSnapshot | null = null;   // the route the Route panel reports (for the menu send's result lines)
let toast: ReturnType<typeof mountToast> | null = null;   // made below, with the menu controller
const bridgesNow = () => (app.bridges.edges.length > 0 ? app.bridges.adj : undefined);
const route = mountRoute(app, root, ui.route, { onState: r => updateNow({ route: r }), onFromByHand: i => fromHand(i), onBarred: b => views.setBarred(b), onResult: r => { shownRoute = r; send?.setRoute(r); }, onSetDestination: r => { void sendModel.send(r); } });
const sysNames = (s: { from: number; to: number }): string => { const u = app.universe; const n = (id: number): string => (u ? u.names[u.byId.get(id) ?? -1] : undefined) ?? '?'; return `${n(s.from)} \u2192 ${n(s.to)}`; };
send = mountSend(root, sendModel, { use: s => route.use(s), names: sysNames, undo: () => toast?.undo(), undoable: () => sendModel.canUndo() });
const chars = mountCharacters(app, root, views, route, { api: api() as never, initial: ui.follow, onState: f => updateNow({ follow: f }) });
fromHand = i => chars.follow.setFromByHand(i);
suspendFeed = chars.feed;
// The result toast and the menu's actions: every outcome of a menu or shortcut send is drawn by the toast, at the bottom left of the stage.
toast = mountToast(canvas.parentElement!, { resend: r => menu?.resend(r), undo: seq => sendModel.undo(bridgesNow(), seq), undoButton: (b, seq) => sendModel.undoButton(b, bridgesNow(), seq), undoOptions: seq => sendModel.undoOptions(bridgesNow(), seq),
  showList: () => { const b = root.querySelector<HTMLElement>('[data-t="btn-route"]'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); }, focusBack: () => canvas.focus() });
menu = new MenuController({ model: sendModel, route, shownRoute: () => shownRoute, routePanelOpen: () => root.querySelector('[data-t="btn-route"]')?.getAttribute('aria-pressed') === 'true', universe: () => app.universe, rows: () => chars.feed.rows(), follow: () => chars.follow.view(), grants: () => chars.feed.grants(),
  bridges: bridgesNow, view: () => ui.view, shortcutsOn: () => app.shortcutsOn(), refreshFeed: () => chars.feed.refresh(), onOutcome: o => toast?.show(o) });
views.setMenu(menu);   // the right-click menu draws what the controller offers
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void menu?.refresh(); });   // the map is shown again
exclusiveTools(root);
// A late load: the filters and hidden layers come back (the view is not moved under the user's hands; the Regions tab's List | Graph choice comes back unless switched meanwhile).
if (!prefs.loaded) void loading.then(late => { const t = layers.touched(), merged = mergeLate(layers.state(), late, t); ui = { ...ui, ...merged, route: late.route, regionsMode: views.restoreRegionsMode(late.regionsMode) }; layers.set(merged); if (t.hidden || t.kinds || t.tags) updateNow(merged); route.set(late.route); views.restoreRegion(late.regionId); });
addEventListener('pagehide', () => { void prefs.flush(); });
