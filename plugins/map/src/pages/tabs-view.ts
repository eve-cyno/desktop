// The tab strip, the Regions picker (a list or a graph), the Distance bar and the hover card, wired to the canvas engine. Glue only: the scenes come from render/views.ts, the card from
// logic/card.ts. Pick rules: a pick in New Eden opens that system's region (the fourth tab) and pins the system; a pick in Region or Distance pins the card; a pick on
// empty ground unpins. The Distance tab uses the pinned system, else the one it had.
import { Visibility } from '../logic/visibility.js';
import type { MapMotion } from '../render/motion.js';
import { LinkNav } from '../logic/nav.js';
import type { NavEntry } from '../logic/nav.js';
import type { LinkGate, LinkGroup } from '../logic/linkrows.js';
import type { MapApp } from '../app/app.js';
import { displaySecurity } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import { areaRows, cardModel } from '../logic/card.js';
import { adoptLateRegion, startView } from '../logic/startview.js';
import type { RegionsMode, ViewKind } from '../app/prefs.js';
import { graphInput } from '../logic/regiongraph.js';
import { mountRegionGraph, mountRegionsSwitch } from './regiongraph-view.js';
import { MapCanvas } from '../render/engine.js';
import type { Link, LinkRoom, Overlay } from '../render/engine.js';
import { secKey } from '../render/style.js';
import type { MapStyle } from '../render/style.js';
import { distanceScene, regionScene, sceneHas, universeScene } from '../render/views.js';
import type { Scene } from '../render/views.js';
import { placeCard, renderCard } from './card-view.js';
import { whoEl } from './thumbs.js';
import { charactersByRegion } from '../logic/whereabouts.js';
import type { CharRow } from '../app/characters.js';
import { decidePick } from '../logic/shortcuts.js';
import { ENTRIES } from '../logic/menu.js';
import type { MenuActions } from '../logic/menu.js';
import { mountMenu } from './menu-view.js';
import { isMenuKey, menuKeyTarget } from '../logic/menukeys.js';
import type { MenuSource } from './menu-view.js';

export type View = ViewKind;
/** The part of the saved state this view owns: which view, which region, the distance centre (a system id) and jumps, list or graph on the Regions tab. */
export interface ViewState { view: View; regionId: number | null; distance: { center: number | null; jumps: number }; regionsMode: RegionsMode }
export const JUMPS_MIN = 1, JUMPS_MAX = 10, JUMPS_DEFAULT = 5;
const CARD_TICK_MS = 1000;
const EMPTY: Scene = { kind: 'distance', nodes: new Int32Array(0), edges: new Int32Array(0), stubs: new Int32Array(0), jumps: null, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, medianNN: 0, regionId: null, center: null };

export interface Views { restyle(): void; setOverlay(ov: Overlay): void; /** The systems a route goes around, marked on the canvas. */ setBarred(idx: readonly number[]): void; setVisibility(v: Visibility): void; region(): number | null; backDepth(): number; screenOf(i: number): [number, number] | null; inScene(i: number): boolean; nameBoxes(): [number, number, number, number][]; linkRoom(): LinkRoom; setLinks(links: readonly Link[]): void; onFrame(fn: () => void): void; onScene(fn: () => void): void; setFollowMark(idx: number | null, state: 'online' | 'paused' | 'offline'): void; setWhere(rows: readonly CharRow[], followedId: number | null, h: WhereHandlers): void; showFollow(idx: number, switchRegion: boolean, regionId: number, ring: boolean): void; onUserMove(fn: () => void): void; openLink(group: LinkGroup): void; openGate(g: LinkGate): void; back(): boolean; highlight(): number; onLinkClick(fn: () => void): void; focus(i: number): void; restoreRegion(id: number | null): void; restoreRegionsMode(mode: RegionsMode): RegionsMode; suspend(): void; resume(): void; dispose(): void;
  /** The route menu's controller (main.ts makes it after the views). Until then a right-click shows no menu. */
  setMenu(c: (MenuSource & MenuActions) | null): void;
  /** Shift+F10 or the ContextMenu key (canvas or search box): opens the menu for the pinned, else the highlighted system. False: no system, nothing shown. */
  menuKey(): boolean }
/** What a click on a thumbnail or on "+N" in a Regions card does. */
export interface WhereHandlers { pick(id: number): void; more(): void }
const NO_OVERLAY: Overlay = { badges: new Map(), routes: [], userRoute: null, hover: -1 };

export function mountViews(app: MapApp, root: HTMLElement, canvasEl: HTMLCanvasElement, style: () => MapStyle,
  opts: { initial?: ViewState; onState?: (s: ViewState) => void;
    /** A Shift/Ctrl/Ctrl+Shift click on system `i` runs menu entry `entryId` (the menu actions connect it; it never navigates or pins). */
    onShortcut?: (i: number, entryId: string) => void;
    /** The clickShortcuts setting (the settings supply it); on by default. */
    shortcutsOn?: () => boolean;
    /** The Map's motion mode (render/motion.ts mapMotion: the host's level with the "Animate the map" switch folded in); asked when a move, a fade or a ring would start. Absent: Off (cuts, no ring). */
    motion?: () => MapMotion;
    /** The menu key was pressed on the canvas with no system to open the menu for. */
    onMenuKeyEmpty?: () => void } = {}): Views {
  const q = <T extends HTMLElement>(t: string): T => root.querySelector<T>(`[data-t="${t}"]`)!;
  const tabs: Record<View, HTMLElement> = { universe: q('tab-universe'), regions: q('tab-regions'), distance: q('tab-distance'), region: q('tab-region') };
  const list = q<HTMLUListElement>('region-list'), loading = q('state-loading'), errorBox = q('state-error'), card = q('card');
  const distBar = root.querySelector<HTMLElement>('.map-dist')!, hint = root.querySelector<HTMLElement>('.map-hint')!;
  const centreEl = q('distance-centre'), jumpsEl = q<HTMLInputElement>('distance-jumps');
  const modeBar = q('regions-mode'), graphEl = q('region-graph');

  let asleep = false;   // idle suspension: a canvas built while the page sleeps (the pack changed) is released at once
  let u: Universe | null = null, mc: MapCanvas | null = null, uniScene: Scene | null = null;
  let view: View = 'universe', regionId: number | null = null, curScene: Scene | null = null;
  let nav: LinkNav | null = null, navigating = false, linkClick: (() => void) | null = null;
  let followMark: { idx: number; state: 'online' | 'paused' | 'offline' } | null = null, userMoveFn: (() => void) | null = null;
  let barred: readonly number[] = [];   // what the route goes around (route-view's onBarred), marked on the canvas
  let shownBridges = app.bridges;   // the network the canvas shows now
  const withFollow = (): Overlay => ({ ...overlay, follow: followMark, bridges: app.bridges.edges, barred });
  const frameFns: (() => void)[] = [], sceneFns: (() => void)[] = [];
  const manual = (): void => { if (!navigating && nav) nav.manual(); };   // a tab change or a hand-picked region drops the highlight and pushes nothing
  let pinned = -1, centre = -1, jumps = opts.initial ? Math.min(JUMPS_MAX, Math.max(JUMPS_MIN, opts.initial.distance.jumps)) : JUMPS_DEFAULT;
  let vis = new Visibility({ hidden: [], kinds: null, tags: null });
  let overlay: Overlay = NO_OVERLAY, restore: ViewState | null = opts.initial ?? null;   // restore: the saved state, used once when the first universe arrives
  let cardMode: 'none' | 'hover' | 'pinned' = 'none', cardNode = -1, cardTimer: ReturnType<typeof setInterval> | null = null;
  // The Regions tab shows the list or the graph (pages/regiongraph-view.ts); the choice is saved with the view. modeTouched: the user switched by hand (a late prefs load keeps that).
  let regionsMode: RegionsMode = opts.initial?.regionsMode === 'graph' ? 'graph' : 'list', modeTouched = false;
  const graph = mountRegionGraph(graphEl, id => openRegion(id));   // a pill opens its region exactly as a list row does
  const modeSwitch = mountRegionsSwitch(modeBar, regionsMode, m => setMode(m));

  // ---- the route menu (menu-view.ts): a right-click on a system; the hover card gives way while it is open -------------------------------------
  let menuSrc: (MenuSource & MenuActions) | null = null;
  const stageEl = canvasEl.parentElement!;
  const menuView = mountMenu(stageEl, { source: () => menuSrc, universe: () => u, fallbackFocus: () => canvasEl, onClose: () => { mc?.holdHover(null); if (view !== 'regions') showPinned(); } });
  const onCtx = (e: MouseEvent): void => {
    e.preventDefault();
    if (e.button === 0) return;   // the ContextMenu key makes a contextmenu event too (button 0): the keydown handler has opened the menu already
    if (view === 'regions' || !mc) { menuView.close(); return; }
    // The system under the press itself: the tracked hover is stale when the press comes with no pointer move first (a touch, a pen, a warped pointer).
    const cr = canvasEl.getBoundingClientRect(), idx = mc.hitTest(e.clientX - cr.left, e.clientY - cr.top);
    if (idx < 0) { menuView.close(); return; }
    const r = stageEl.getBoundingClientRect();
    hideCard();
    if (menuView.open(idx, 'pointer', { x: e.clientX - r.left, y: e.clientY - r.top })) mc.holdHover(idx); else showPinned();
  };
  function openMenuAt(i: number, via: 'pointer' | 'keyboard'): boolean {
    const p = mc && view !== 'regions' ? mc.screenOf(i) : null;
    if (!p) return false;
    hideCard();
    const ok = menuView.open(i, via, { x: p[0], y: p[1] });
    if (ok) mc?.holdHover(i); else showPinned();
    return ok;
  }
  const onWheel = (): void => { if (menuView.isOpen()) menuView.close(); };
  canvasEl.setAttribute('tabindex', '0');   // the canvas takes the keyboard (static/main.html is board-ported, so the attribute is made here)
  const openForKey = (): boolean => {
    const i = menuKeyTarget(pinned, nav ? nav.highlight() : -1);
    if (i < 0 || view === 'regions' || menuView.isOpen()) return false;
    return openMenuAt(i, 'keyboard');
  };
  const onCanvasKey = (e: KeyboardEvent): void => {
    if (!isMenuKey(e)) return;
    e.preventDefault();
    if (menuView.isOpen()) return;
    if (!openForKey() && menuKeyTarget(pinned, nav ? nav.highlight() : -1) < 0) opts.onMenuKeyEmpty?.();
  };
  canvasEl.addEventListener('keydown', onCanvasKey);
  canvasEl.addEventListener('contextmenu', onCtx);
  canvasEl.addEventListener('wheel', onWheel, { passive: true });

  // ---- the card ------------------------------------------------------------------------------------------------------------
  const hideCard = (): void => { cardMode = 'none'; cardNode = -1; card.hidden = true; if (cardTimer) { clearInterval(cardTimer); cardTimer = null; } };
  function showCard(i: number, mode: 'hover' | 'pinned', sx: number, sy: number): void {
    if (!u || !mc) return;
    if (!card.hidden && cardNode === i && cardMode === mode) { placeCard(card, mc.size, sx, sy); return; }   // the same node: only the place changes
    cardMode = mode; cardNode = i;
    renderCard(card, cardModel(u, i, app.store ? vis.markersAt(app.store, i) : [], Date.now(), app.store ? areaRows(u, vis.areasShown(app.store), i) : []));
    card.hidden = false;
    placeCard(card, mc.size, sx, sy);
    if (!cardTimer) cardTimer = setInterval(refreshCard, CARD_TICK_MS);
  }
  function refreshCard(): void {
    if (cardNode >= 0 && u && mc && !card.hidden) renderCard(card, cardModel(u, cardNode, app.store ? vis.markersAt(app.store, cardNode) : [], Date.now(), app.store ? areaRows(u, vis.areasShown(app.store), cardNode) : []));
  }
  function showPinned(): void {
    // A pin belongs to the scene it was made in: in a scene without that system there is nothing to point at, so the pin goes.
    if (pinned >= 0 && curScene && !sceneHas(curScene, pinned)) pinned = -1;
    const p = pinned >= 0 && mc ? mc.screenOf(pinned) : null;
    if (p) showCard(pinned, 'pinned', p[0], p[1]); else hideCard();
  }

  // ---- views ---------------------------------------------------------------------------------------------------------------
  function setView(v: View, s: Scene | null): void {
    view = v; curScene = s;
    queueMicrotask(() => { for (const f of sceneFns) f(); });   // after this call has finished the scene change
    for (const k of Object.keys(tabs) as View[]) tabs[k].setAttribute('aria-selected', String(k === v));
    tabs.region.hidden = regionId === null;
    showRegions(v === 'regions');
    canvasEl.hidden = v === 'regions';
    distBar.hidden = v !== 'distance';
    hint.hidden = !(v === 'distance' && centre < 0);
    root.dataset.view = v;
    root.dataset.nodes = String(s ? s.nodes.length : 0);
    menuView.close();
    hideCard();
    if (s && mc) mc.show(s);
    if (v !== 'regions') showPinned();
    emit();
  }
  function emit(): void {
    if (restore || !u) return;   // nothing is reported before the saved state has been applied
    opts.onState?.({ view, regionId,   /* the last region viewed, kept on the other tabs: the map opens on it */ distance: { center: centre >= 0 ? u.ids[centre] : null, jumps }, regionsMode });
  }
  // The Regions tab: the List | Graph switch over the stage, and the list or the graph under it.
  function showRegions(on: boolean): void {
    modeBar.hidden = !on;
    list.hidden = !(on && regionsMode === 'list');
    graphEl.hidden = !(on && regionsMode === 'graph');
    if (on && regionsMode === 'graph') { graph.setSelected(regionId); graph.show(); } else graph.hide();
  }
  function setMode(m: RegionsMode): void {
    modeTouched = true;
    if (m === regionsMode) return;
    regionsMode = m;
    if (view === 'regions') showRegions(true);
    emit();
  }
  const regionScenes = new Map<number, Scene>();
  function openUniverse(): void { manual(); if (u) setView('universe', uniScene ??= universeScene(u)); }
  function openRegions(): void { manual(); if (u) setView('regions', null); }
  function openRegion(id: number): void {
    manual();
    if (!u) return;
    const info = u.regions.get(id); if (!info) return;
    regionId = id; tabs.region.textContent = info.name;
    let s = regionScenes.get(id); if (!s) { s = regionScene(u, id); regionScenes.set(id, s); }
    setView('region', s);
  }
  function openDistance(): void {
    manual();
    if (!u) return;
    if (pinned >= 0) centre = pinned;
    setView('distance', distanceNow());
    renderCentre();
  }
  function distanceNow(): Scene { return u && centre >= 0 ? distanceScene(u, centre, jumps) : EMPTY; }
  function renderCentre(): void {
    centreEl.replaceChildren('Centre ');
    const b = document.createElement('b'); b.textContent = u && centre >= 0 ? u.names[centre] : 'none'; centreEl.append(b);
    if (u && centre >= 0) {
      const sec = document.createElement('span'); sec.className = 'map-sec'; sec.textContent = displaySecurity(u.security[centre]).toFixed(1);
      sec.setAttribute('data-s', secKey(u.security[centre])); centreEl.append(sec);
    }
    jumpsEl.value = String(jumps);
  }
  // The saved view comes back once, with the first universe (logic/startview.ts decides: the last viewed region wins over New Eden, an id the pack no longer has or does not draw is forgotten).
  function applySaved(r: ViewState, universe: Universe): void {
    restore = null;
    const start = startView(r, universe);
    if (start.regionId !== null && start.view !== 'region') { regionId = start.regionId; tabs.region.textContent = universe.regions.get(start.regionId)!.name; }
    if (start.view === 'region') return openRegion(start.regionId!);
    if (start.view === 'regions') return openRegions();
    if (start.view === 'distance') { centre = start.centre; return openDistance(); }
    openUniverse();
  }

  tabs.universe.addEventListener('click', openUniverse);
  tabs.regions.addEventListener('click', openRegions);
  tabs.distance.addEventListener('click', openDistance);
  tabs.region.addEventListener('click', () => { if (regionId !== null) openRegion(regionId); });
  const applyJumps = (): void => {
    if (jumpsEl.value.trim() === '') return;   // cleared mid-edit: Number('') is 0, wait for the next value or the change event
    const n = Math.round(Number(jumpsEl.value));
    if (!Number.isFinite(n)) return;
    jumps = Math.min(JUMPS_MAX, Math.max(JUMPS_MIN, n));
    if (view !== 'distance') return;
    const s = distanceNow(); curScene = s; root.dataset.nodes = String(s.nodes.length); mc?.show(s); hideCard(); showPinned(); emit();
  };
  jumpsEl.addEventListener('input', applyJumps);
  jumpsEl.addEventListener('change', () => { applyJumps(); jumpsEl.value = String(jumps); });
  const onKey = (e: KeyboardEvent): void => { if (menuView.isOpen()) return; if (e.key === 'Escape' && pinned >= 0) { pinned = -1; hideCard(); } };
  root.ownerDocument.addEventListener('keydown', onKey);

  // ---- data ----------------------------------------------------------------------------------------------------------------
  function buildRegions(universe: Universe): void {
    const rows: { id: number; name: string; n: number }[] = [];
    for (const r of universe.regions.values()) {
      let n = 0; for (const i of r.systems) if (universe.drawn[i]) n++;
      if (n > 0) rows.push({ id: r.id, name: r.name, n });
    }
    rows.sort((a, b) => a.name.localeCompare(b.name));
    list.replaceChildren(...rows.map(r => {
      const li = document.createElement('li'), btn = document.createElement('button'), b = document.createElement('b'), span = document.createElement('span');
      li.className = 'map-region-w'; li.setAttribute('data-region', String(r.id)); li.setAttribute('data-sel', regionId === r.id ? '1' : '0');
      btn.className = 'map-region'; btn.setAttribute('data-t', 'region-item'); btn.setAttribute('data-region', String(r.id));
      b.textContent = r.name; span.textContent = String(r.n);
      btn.append(b, span); li.append(btn);
      btn.addEventListener('click', () => openRegion(r.id));
      return li;
    }));
  }

  // The character thumbnails under each Regions card: up to three and "+N", at the last known system of each character that has a usable sign-in.
  let where: { rows: readonly CharRow[]; followedId: number | null; h: WhereHandlers } | null = null;
  let whereSig = '';
  function renderWhere(force = false): void {
    const universe = u;
    // The poll answers every few seconds; a redraw that changes nothing would drop the keyboard focus from a thumbnail.
    const sig = where ? JSON.stringify([where.followedId, view === 'region' ? regionId : null, where.rows.map(r => [r.id, r.name, r.online, r.systemIdx, r.drawn, r.location.kind, r.portrait === undefined ? -1 : r.portrait === null ? 0 : r.portrait.length])]) : '';
    if (!force && sig === whereSig) return;
    whereSig = sig;
    for (const li of list.querySelectorAll('li.map-region-w')) li.querySelector('.map-who')?.remove();
    if (!where || !universe) { graph.setWho(null); return; }
    const by = charactersByRegion(where.rows, universe, where.followedId), { h, followedId } = where;
    const sysName = (r: { systemIdx: number | null }): string => (r.systemIdx !== null ? universe.names[r.systemIdx] : '');
    for (const li of list.querySelectorAll<HTMLElement>('li.map-region-w')) {
      const rid = Number(li.getAttribute('data-region')), e = by.get(rid);
      li.setAttribute('data-sel', regionId === rid && view === 'region' ? '1' : '0');
      if (!e) continue;
      const name = universe.regions.get(rid)?.name ?? '';
      li.append(whoEl(name, e.shown, e.more, followedId, sysName, h.pick, h.more));
    }
    // The same characters on the graph's pills.
    graph.setWho(rid => { const e = by.get(rid); return e ? whoEl(universe.regions.get(rid)?.name ?? '', e.shown, e.more, followedId, sysName, h.pick, h.more) : null; });
  }

  function fail(code: string): void {
    mc?.dispose(); mc = null; u = null; uniScene = null; regionScenes.clear(); regionId = null; pinned = -1; centre = -1; hideCard();
    loading.hidden = true; errorBox.hidden = false; errorBox.querySelector('code')!.textContent = code;
    for (const k of Object.keys(tabs) as View[]) if (k !== 'region') (tabs[k] as HTMLButtonElement).disabled = true;
    tabs.region.hidden = true; list.hidden = true; canvasEl.hidden = true; distBar.hidden = true; hint.hidden = true;
    modeBar.hidden = true; graphEl.hidden = true; graph.hide(); graph.setInput(null);
    root.dataset.view = 'error';
  }
  function sync(): void {
    const universe = app.universe;
    menuView.sync();
    if (!universe) {
      if (root.dataset.state === 'error') fail(root.dataset.error ?? 'internal');
      return;
    }
    if (universe === u) { refreshCard(); if (mc && shownBridges !== app.bridges) { shownBridges = app.bridges; mc.setOverlay(withFollow()); } return; }   // a store change: marker counts and ages on an open card
    // A new universe (first load, or the pack changed): everything keyed to the old one goes.
    mc?.dispose(); mc = null; regionScenes.clear(); uniScene = null; regionId = null; pinned = -1; centre = -1; hideCard(); overlay = NO_OVERLAY;
    u = universe;
    if (app.borders) {
      if (nav) nav.reset(universe, app.borders);
      else {
        nav = new LinkNav(universe, app.borders, {
          current: (): NavEntry => ({ view, regionId, highlightId: nav && nav.highlight() >= 0 ? nav.highlight() : null }),
          go: (e): void => {
            navigating = true;
            try {
              if (e.view === 'region' && e.regionId !== null) openRegion(e.regionId); else if (e.view === 'regions') openRegions(); else if (e.view === 'distance') openDistance(); else openUniverse();
            } finally { navigating = false; }
          },
        });
        if (linkClick) nav.onLinkClick(linkClick);
      }
    }
    try {
      mc = new MapCanvas(canvasEl, universe, style());
    } catch (e) { fail(e instanceof Error && e.message.startsWith('style token') ? 'style_unavailable' : 'canvas_unavailable'); return; }
    mc.setMotion(() => (opts.motion ? opts.motion() : 'off'));
    if (asleep) mc.suspend();
    mc.onHover((i, sx, sy) => {
      if (view === 'regions' || menuView.isOpen()) return;
      if (i >= 0) showCard(i, 'hover', sx, sy); else showPinned();
    });
    mc.onPick((i, mods) => {
      const d = decidePick(mods, i >= 0, ENTRIES, opts.shortcutsOn ? opts.shortcutsOn() : true);
      if (d.kind === 'none') return;
      if (d.kind === 'entry') { opts.onShortcut?.(i, d.entryId); return; }
      if (i < 0) { pinned = -1; hideCard(); return; }
      pinned = i;
      if (view === 'universe') openRegion(universe.region[i]); else showPinned();
    });
    if (userMoveFn) mc.onUserMove(userMoveFn);
    mc.onCamera(() => { if (cardMode === 'pinned') showPinned(); for (const f of frameFns) f(); });
    buildRegions(universe); renderWhere(true);
    graph.setInput(app.borders ? graphInput(universe, app.borders) : null);
    errorBox.hidden = true; loading.hidden = true;
    for (const k of Object.keys(tabs) as View[]) if (k !== 'region') (tabs[k] as HTMLButtonElement).disabled = false;
    mc.setOverlay(withFollow());
    if (restore) applySaved(restore, universe); else openUniverse();
  }
  app.onChange(sync);
  sync();

  return {
    restyle(): void { if (mc) mc.restyle(style()); graph.restyle(); requestAnimationFrame(() => { for (const f of frameFns) f(); }); },   // the border labels measure the new fonts and label size a frame later
    // A new overlay can put a badge or a follow mark where a region link label stands: the labels are placed again (as on a frame).
    setOverlay(ov: Overlay): void { overlay = ov; mc?.setOverlay(withFollow()); for (const f of frameFns) f(); },
    setBarred(idx: readonly number[]): void { barred = idx; mc?.setOverlay(withFollow()); for (const f of frameFns) f(); },
    setVisibility(v: Visibility): void { vis = v; refreshCard(); },
    region(): number | null { return view === 'region' ? regionId : null; },
    backDepth(): number { return nav ? nav.stack.size : 0; },
    screenOf(i: number): [number, number] | null { return mc ? mc.screenOf(i) : null; },
    inScene(i: number): boolean { return mc ? mc.inScene(i) : false; },
    nameBoxes(): [number, number, number, number][] { return mc ? mc.nameBoxes() : []; },
    linkRoom(): LinkRoom { return mc ? mc.linkRoom() : { boxes: [], names: [], lines: [], labels: false }; },
    setLinks(links: readonly Link[]): void { mc?.setLinks(links); },
    onFrame(fn: () => void): void { frameFns.push(fn); },
    onScene(fn: () => void): void { sceneFns.push(fn); },
    setWhere(rows: readonly CharRow[], followedId: number | null, h: WhereHandlers): void { where = { rows, followedId, h }; renderWhere(); },
    setFollowMark(idx: number | null, state: 'online' | 'paused' | 'offline'): void { followMark = idx === null ? null : { idx, state }; mc?.setOverlay(withFollow()); for (const f of frameFns) f(); },
    // The followed character moved: switch to its region when asked (a follow jump pushes nothing and keeps the highlight rules of a tab change), then centre on it.
    showFollow(idx: number, switchRegion: boolean, rid: number, ring: boolean): void {
      if (!u || !mc) return;
      if (switchRegion && (view !== 'region' || regionId !== rid)) { navigating = true; try { openRegion(rid); } finally { navigating = false; } }
      else if (!curScene || !sceneHas(curScene, idx)) { navigating = true; try { openUniverse(); } finally { navigating = false; } }
      mc.centreOn(idx, { ring });   // the camera eases or cross-fades (one fade covers a scene change too); the ring starts when it lands, or with the fade
    },
    onUserMove(fn: () => void): void { userMoveFn = fn; mc?.onUserMove(fn); },
    openLink(g: LinkGroup): void { nav?.openLink(g); },
    openGate(g: LinkGate): void { nav?.openGate(g); },
    back(): boolean { return nav ? nav.back() : false; },
    highlight(): number { return nav ? nav.highlight() : -1; },
    onLinkClick(fn: () => void): void { linkClick = fn; nav?.onLinkClick(fn); },
    // Search: centre the canvas on system `i` and pin its card. A scene that does not hold the system (or the Regions list) gives way to New Eden, which holds every drawn one.
    focus(i: number): void {
      if (!u || !mc || !(i >= 0 && i < u.count) || !u.drawn[i]) return;
      if (view === 'regions' || !curScene || !sceneHas(curScene, i)) openUniverse();
      pinned = i;
      mc.centreOn(i);
      showPinned();
    },
    // The saved state arrived after the page had started on the defaults: the remembered region comes back as the fourth tab (the view is not moved under the user's hands),
    // so the next write does not forget it.
    restoreRegion(id: number | null): void {
      const info = id === null || !u ? undefined : u.regions.get(id);
      const valid = !!info && info.systems.some(i => u!.drawn[i]);
      const r = adoptLateRegion<ViewState>({ restore, regionId }, id, valid);
      restore = r.hold.restore; regionId = r.hold.regionId ?? regionId;
      if (!r.report || !info) return;
      tabs.region.textContent = info.name; tabs.region.hidden = false;
      emit();   // the stored record learns the region now, not at some later change
    },
    // The saved state arrived late: its List | Graph choice is taken unless the user has switched by hand meanwhile. Answers the choice in force, which the caller keeps.
    restoreRegionsMode(m: RegionsMode): RegionsMode {
      if (!modeTouched && m !== regionsMode) { regionsMode = m; modeSwitch.set(m); if (view === 'regions') showRegions(true); }
      return regionsMode;
    },
    // Idle suspension (app/suspend.ts): the drawing resources go (canvas store, cache, hit grid, hover, the card and its timer, the cached scenes); the view, the region, the centre and
    // the pin are kept, and resume() draws them again.
    suspend(): void { asleep = true; mc?.suspend(); hideCard(); regionScenes.clear(); uniScene = null; },
    resume(): void { asleep = false; mc?.resume(); if (view !== 'regions') showPinned(); },
    setMenu(c): void { menuSrc = c; },
    menuKey(): boolean { return openForKey(); },
    dispose(): void { menuView.dispose(); canvasEl.removeEventListener('contextmenu', onCtx); canvasEl.removeEventListener('keydown', onCanvasKey); canvasEl.removeEventListener('wheel', onWheel); mc?.dispose(); mc = null; hideCard(); graph.dispose(); root.ownerDocument.removeEventListener('keydown', onKey); },
  };
}
