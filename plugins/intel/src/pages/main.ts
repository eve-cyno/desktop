// The page: the one place that wires the real eveCyno global to the app and the views, and applies the host theme.
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { App } from '../app/app.js';
import { CampsController } from '../app/campsctl.js';
import { Live } from '../app/live.js';
import { playTone } from '../app/sound.js';
import { decodeUniverse } from '../data/universe.js';
import { loadShips } from '../data/ships.js';
import { getEveCyno } from '../host.js';
import { AlarmEngine } from '../logic/alarm.js';
import { DEFAULT_AVOID_STATES, DEFAULT_SHOW_STATES, parseStates } from '../logic/camps.js';
import { LocationTracker, type Reference } from '../logic/location.js';
import type { MapAreas, MapMarker, MapRoute } from '../logic/markers.js';
import { MAP_SWITCHES, campsLayer, parseSwitch } from '../logic/mapswitch.js';
import { MapWriter } from '../logic/mapwriter.js';
import { roamLayerState, supportsAreas } from '../logic/mapservice.js';
import { parseBands, parseJumpsPref, parseSortPref } from '../logic/roam.js';
import { ChannelRegions } from '../logic/regions.js';
import { SystemState } from '../logic/state.js';
import { applyMotion, themeVars } from '../logic/theme.js';
import { channelsBand, referencesBand } from './bandview.js';
import { el } from './dom.js';
import { mountCamps } from './campsview.js';
import { mountRoam } from './roamview.js';
import { mountRoute } from './routeview.js';
import { mountFeed } from './feedview.js';
import { withLegal } from './legal.js';
import { mountPaste } from './pasteview.js';
import { mountTabs, openOnly } from './tabs.js';

const EXPIRY_MS = 15 * 60_000;
const CLEAR_MS = 5 * 60_000;
const FLUSH_MS = 500;
const TICK_MS = 1000;
const LOCATION_POLL_MS = 1000;
const CHANNELS_POLL_MS = 30_000;
const ALARM_LIMIT_MS = 5 * 60_000;
const SWITCH_CHECK_MS = 15_000;   // the host has no event for its clipboard switch
const MAP_CHECK_MS = 15_000;      // nor for a map that restarted
const REGIONS_KEY = 'regions';
const CAMPS_STATES_KEY = 'camps-states', ROUTE_AVOID_KEY = 'route-avoid-states', ROAM_AVOID_KEY = 'roam-avoid-states';
const ROAM_BANDS_KEY = 'roam-bands', ROAM_JUMPS_KEY = 'roam-jumps', ROAM_SORT_KEY = 'roam-sort';

const eve = getEveCyno();
const root = document.getElementById('in-root');
const now = (): number => Date.now();

function applyTheme(t: ThemeInfo): void {
  for (const [k, v] of Object.entries(themeVars(t))) document.documentElement.style.setProperty(k, v);
  document.documentElement.style.setProperty('color-scheme', t.scheme);
  root?.setAttribute('data-scheme', t.scheme);
  applyMotion(root, t);
}

const json = async (file: string): Promise<unknown> => {
  const r = await fetch(file);
  if (!r.ok) throw new Error(`${file}: ${r.status}`);
  return r.json();
};

/** `legalLast` moves the disclaimer footer to the end of the root again: the views append their parts after it. */
async function boot(page: HTMLElement, legalLast: () => void): Promise<void> {
  if (eve.data === undefined) throw new Error('no data');
  const read = (key: string): Promise<unknown> => eve.storage.get({ key }).catch(() => null);
  // The Roam heat needs Map 1.2 (areas). The host manifest takes a major range only, so the installed version is read here; an older Map reads as missing for that layer.
  let mapVersion: string | undefined;
  const readMapVersion = async (): Promise<boolean> => { try { const was = supportsAreas(mapVersion); mapVersion = (await eve.host.capabilities()).services['evecyno.map']; return supportsAreas(mapVersion) !== was; } catch { return false; /* unchanged: the next check asks again */ } };
  const [pack, table, aliases, saved, roamBands, roamJumps, roamSort, campsStates, routeAvoid, roamAvoid, campsMap, routeMap, roamMap] = await Promise.all([eve.data.getPack({ id: 'sde.universe' }), json('ships.json'), json('ship-aliases.json'), read(REGIONS_KEY), read(ROAM_BANDS_KEY), read(ROAM_JUMPS_KEY), read(ROAM_SORT_KEY), read(CAMPS_STATES_KEY), read(ROUTE_AVOID_KEY), read(ROAM_AVOID_KEY), read(MAP_SWITCHES.camps.key), read(MAP_SWITCHES.route.key), read(MAP_SWITCHES.roam.key), readMapVersion()]);
  const universe = decodeUniverse(pack.bytes, pack.version);
  const map = async (method: string, params: unknown): Promise<any> => {
    if (eve.services === undefined) throw { code: 'not_permitted' };
    return eve.services.call({ interface: 'evecyno.map', method, params });
  };
  const schedule = (fn: () => void, ms: number): void => { setTimeout(fn, ms); };
  const writer = new MapWriter({ call: map, schedule, flushMs: FLUSH_MS });
  const killsLayer = new MapWriter({ call: map, schedule, flushMs: FLUSH_MS, layer: 'kills', label: 'Kills' });
  const state = new SystemState({ expiryMs: EXPIRY_MS, clearMs: CLEAR_MS, now });
  const app = new App({
    universe, ships: loadShips(table, aliases), writer, now, state,
    regions: ChannelRegions.from(universe, saved),
    saveRegions: value => { void eve.storage.set({ key: REGIONS_KEY, value }).catch(() => undefined); },
    killsLayer,
    demand: {
      tools: async () => (eve.dataapi === undefined ? [] : eve.dataapi.tools()),
      call: async p => {
        if (eve.dataapi === undefined) throw { code: 'not_permitted' };
        return eve.dataapi.call(p);
      },
      map,
      setWaypoint: async p => {
        if (eve.esi === undefined) throw { code: 'unavailable' };
        return eve.esi.setWaypoint(p);
      },
      characters: () => tracker.characters(),
    },
  });
  let live: Live | undefined;
  const esi = eve.esi, characters = eve.characters;
  const tracker = new LocationTracker({
    esiGet: async (id, path) => {
      if (esi === undefined) throw { code: 'not_permitted' };
      return esi.get({ characterId: id, path });
    },
    characters: async () => (characters === undefined ? [] : characters.list()),
    u: universe, now,
    onChange: (moved: Reference[]) => live?.onMoved(moved),
  });
  let clipboard: 'on' | 'off' = 'off';
  const feed = mountFeed(page, app, universe, now, {
    band: () => {
      const c = live?.channelStates() ?? null;
      return {
        channels: c === null ? null : channelsBand(c.picks, c.states, now()),
        references: referencesBand(tracker.references(), tracker.problems(), live?.unknownHomes() ?? []),
        map: writer.state(), clipboard,
      };
    },
    pickChannels: () => { void live?.pick().catch(() => undefined); },
    demand: { characters: () => app.characters(), kills: s => app.kills(s), route: s => app.route(s), waypoint: (s, c) => app.waypoint(s, c), openLink: url => eve.host.openLink({ url }) },
  });
  const paste = mountPaste(page, app, universe, now);
  legalLast();

  // The tab bar: Feed is the page as it was; the Gate camps view replaces the feed's parts while its tab is open. Nothing is fetched until a view is open or its *Show on map* switch is on (Gate camps is on until the user turns it off).
  const feedParts = [...page.children].filter(c => !c.classList.contains('in-legal')) as HTMLElement[];
  // The host has no query for "is the Map installed", so a view's writer asks once, with an empty update (ping), on the first open of that view (`layer.wake`), never at mount:
  // the ping would start a Map for a view nobody looked at. The camps layer is sent from the start (the Map is running then anyway, the reports layer is sent at every start), so the
  // Map's Layers list names it whether the switch is on or off. A switch reads disabled and unchecked while the Map cannot be reached; the 15 s check() probes again only while it is
  // missing (or while the layer holds markers), and the stored switch applies again on an answer.
  let redraw: () => void = () => undefined;
  const campsWriter = new MapWriter({ call: map, schedule, flushMs: FLUSH_MS, layer: 'camps', label: 'Gate camps', changed: () => { redraw(); } });
  const camps = new CampsController({ dataset: n => (eve.dataapi === undefined ? Promise.reject({ code: 'not_permitted' }) : eve.dataapi.dataset({ name: n })), now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: h => { clearTimeout(h as ReturnType<typeof setTimeout>); } });
  const campsView = mountCamps(page, {
    ctl: camps, states: parseStates(campsStates, DEFAULT_SHOW_STATES), saveStates: v => { store(CAMPS_STATES_KEY, v); }, u: universe, now, origins: () => tracker.references(),
    layer: campsLayer(campsWriter, () => eve.services !== undefined),
    mapOn: parseSwitch(campsMap, MAP_SWITCHES.camps.def), saveMapOn: on => { store(MAP_SWITCHES.camps.key, on); },
  });
  // The Route danger view: the route and the systems go to the Map plugin and nowhere else.
  const dangerWriter = new MapWriter({ call: map, schedule, flushMs: FLUSH_MS, layer: 'danger', label: 'Route danger', changed: () => { redraw(); } });
  let dangerMarks: MapMarker[] = [], dangerRoutes: MapRoute[] = [];
  const routeView = mountRoute(page, {
    ctl: camps, avoidStates: parseStates(routeAvoid, DEFAULT_AVOID_STATES), saveAvoidStates: v => { store(ROUTE_AVOID_KEY, v); }, u: universe, now, origins: () => tracker.references(),
    route: p => map('route', p),
    mapOn: parseSwitch(routeMap, MAP_SWITCHES.route.def), saveMapOn: on => { store(MAP_SWITCHES.route.key, on); },
    layer: {
      set: (m, r) => { dangerMarks = m; dangerRoutes = r; dangerWriter.setAll(() => dangerMarks, () => dangerRoutes); },
      clear: () => { dangerMarks = []; dangerRoutes = []; dangerWriter.clear(); },
      wake: () => { dangerWriter.ping(); },
      state: () => (eve.services === undefined ? 'missing' : dangerWriter.state()),
    },
  });
  // The Roam targets view: a heat area per system in the `roam` sub-layer. Areas only: a Map older than 1.2.0 reads as missing for this layer (see `roamLayerState`), so there is no marker stand-in.
  const roamWriter = new MapWriter({ call: map, schedule, flushMs: FLUSH_MS, layer: 'roam', label: 'Roam targets', changed: () => { redraw(); } });
  let roamAreas: MapAreas | null = null;
  const store = (key: string, value: unknown): void => { void eve.storage.set({ key, value }).catch(() => undefined); };
  const roamView = mountRoam(page, {
    ctl: camps, u: universe, now, origins: () => tracker.references(),
    layer: {
      set: a => { roamAreas = a; roamWriter.setAll(() => [], undefined, () => roamAreas!); },
      clear: () => { roamAreas = null; roamWriter.clear(); },
      wake: () => { roamWriter.ping(); },
      state: () => roamLayerState(eve.services !== undefined, mapVersion, roamWriter.state()),
    },
    bands: parseBands(roamBands), saveBands: b => { store(ROAM_BANDS_KEY, b); },
    avoidStates: parseStates(roamAvoid, DEFAULT_AVOID_STATES), saveAvoidStates: v => { store(ROAM_AVOID_KEY, v); },
    jumps: parseJumpsPref(roamJumps), saveJumps: j => { store(ROAM_JUMPS_KEY, j); },
    sort: parseSortPref(roamSort), saveSort: s => { store(ROAM_SORT_KEY, s); },
    mapOn: parseSwitch(roamMap, MAP_SWITCHES.roam.def), saveMapOn: on => { store(MAP_SWITCHES.roam.key, on); },
  });
  const views = { camps: campsView, route: routeView, roam: roamView };
  redraw = () => { for (const v of Object.values(views)) v.refresh(); };
  // The views stay in the page for good; a tab switch toggles `data-off` on their bodies (the board's `.in-view-body[data-off]` keeps their render state and gives them no size), so the
  // browser never rebuilds the layout of a long list on return. The app starts on Feed: every view is off. The feed parts are the ones that come and go, in front of the view bodies.
  openOnly(views, 'feed');
  campsView.refresh();   // the remembered switch draws (or names the layer as off) without the tab ever being opened
  legalLast();
  const tabs = mountTabs([{ id: 'feed', label: 'Feed' }, { id: 'camps', label: 'Gate camps' }, { id: 'route', label: 'Route danger' }, { id: 'roam', label: 'Roam targets' }], id => {
    openOnly(views, id);
    if (id === 'feed') { feed.refresh(); for (const p of feedParts) page.insertBefore(p, campsView.el); }
    else { for (const p of feedParts) p.remove(); views[id].refresh(); }
    legalLast();
  });
  page.prepend(tabs.bar);
  const notes = eve.notifications;
  live = new Live({
    app, state, tracker, chat: eve.chat, settings: eve.settings,
    alarm: new AlarmEngine({ u: universe, now, limitMs: ALARM_LIMIT_MS }),
    show: async p => {
      if (notes === undefined) throw { code: 'not_permitted' };
      return notes.show(p);
    },
    tone: playTone,
    tile: p => { void eve.tile.setSummary(p).catch(() => undefined); },
    showSystem: system => feed.showSystem(system),
  });
  notes?.onOpened(e => live?.onOpened(e.id));
  app.onChange(() => feed.refresh());
  await app.start();
  await live.start();
  setInterval(() => { app.tick(); live?.tick(); }, TICK_MS);
  setInterval(() => { writer.check(); killsLayer.check(); campsWriter.check(); dangerWriter.check(); roamWriter.check(); void readMapVersion().then(changed => { if (changed) redraw(); }); }, MAP_CHECK_MS);
  setInterval(() => { void tracker.poll().catch(() => undefined); }, LOCATION_POLL_MS);
  setInterval(() => { void live?.pollChannels(); }, CHANNELS_POLL_MS);

  const clip = eve.clipboard;
  if (clip === undefined) return;
  const check = (): void => { void clip.subscribe().then(s => { clipboard = s.enabled ? 'on' : 'off'; feed.refresh(); }, () => undefined); };
  clip.onChanged(c => {
    clipboard = 'on';
    const r = app.intake(c.text, { channel: null, speaker: '', at: now() });
    if (r.kind === 'local' || (r.kind === 'read' && r.reports > 0)) paste.show(r);   // the user copies all sorts of things: only what was used is worth a word
    else feed.refresh();
  });
  check();
  setInterval(check, SWITCH_CHECK_MS);
}

if (root !== null) {
  eve.theme.onChanged(applyTheme);
  void eve.theme.get().then(applyTheme, () => undefined);
  void withLegal(root, legalLast => boot(root, legalLast), (e: unknown) => {
    console.warn(`intel: start failed (${String((e as { code?: unknown } | null)?.code ?? 'error')})`);
    const msg = el('div', { cls: 'in-msg', t: 'state-empty' });
    msg.append(el('b', { text: 'Intel could not start' }), el('span', { text: 'The system data did not load. Restart the plugin in Settings, Plugins.' }));
    return msg;
  });
}
