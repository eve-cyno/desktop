// The route panel (board: Route button, `.map-side` with From/To, the mode switch, the avoid list, Find route, the jump count and rows, "No route"). Glue only: the path
// is logic/route.ts, the rows and the avoid rules are logic/routerows.ts. The result is stored as the user's own `route` layer (shown in the layer list as "Your route",
// drawn blue by the overlay); a new search replaces it, "No route" removes it. System names are SDE text and go in through textContent.
import type { MapApp } from '../app/app.js';
import { LIMITS } from '../logic/limits.js';
import type { UiPrefs } from '../app/prefs.js';
import type { RouteMode } from '../contract/types.js';
import { findByName, indexOf } from '../data/universe.js';
import { USER } from '../logic/layers.js';
import { noRouteHead, propose, ProposalState, type Proposal } from '../logic/proposal.js';
import { addAvoid, bridgeNote, bridgeSummary, drawnPath, routeRows } from '../logic/routerows.js';
import { ZARZAKH_ID } from '../logic/route.js';
import { legAfterJump } from '../logic/waypoints.js';
import { buildWhRow, buildWhSource } from './wh-row.js';
import { buildProposal, buildSendNext, buildSteps } from './proposal-view.js';
import { secKey } from '../render/style.js';
import type { RouteSnapshot } from '../logic/sendflow.js';
import { attachTypeahead, isImeKey } from './typeahead.js';

export type RouteState = UiPrefs['route'];
export interface RouteView { set(r: RouteState): void; /** The ends and options of a stored route are put in the form and the route is found (Use route of X). */ use(s: { from: number; to: number; mode: RouteMode; avoid: number[]; useJb: boolean }): void; /** The followed character's system fills "From" until the user types one (index into the universe, or null). */ setFollowedFrom(idx: number | null): void; /** What the panel would search with now (read-only): From as it resolves (typed, else the followed system; a system index or null), the mode, the avoid list (system ids) and the bridge switch. */ inputs(): { from: number | null; mode: RouteMode; avoid: number[]; useJb: boolean; throughZarzakh: boolean }; /** Fills To with system `idx` and finds and draws the route as Find route does (the menu's "Route to X"); From stays as it resolves (typed, else the followed system). Returns the route on show, or null (no start, no universe, no route). */ routeTo(idx: number): RouteSnapshot | null; /** Puts system `id` on the avoid list, or takes it off (the menu's row); saves, and finds the shown route again. */ toggleAvoid(id: number): string | null; dispose(): void }

const SVG = 'http://www.w3.org/2000/svg';
const ROUTE_LAYER = 'route';
function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'map-ico');
  const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `#map-i-${name}`); svg.appendChild(use);
  return svg;
}

export function mountRoute(app: MapApp, root: HTMLElement, init: RouteState, hooks: { onState(r: RouteState): void; onFromByHand?(idx: number | null): void; /** The systems a route goes around (indexes), for the canvas mark: the avoid list, and Zarzakh while its switch is off. */ onBarred?(idx: number[]): void; /** The route on show (null when there is none), for Send to EVE. */ onResult?(r: RouteSnapshot | null): void; /** [Send next leg] under the step list of a shown proposal: the route snapshot with `leg` set to the leg to send. The caller decides what is sent; the panel never sends by itself. */ onSetDestination?(r: RouteSnapshot): void }): RouteView {
  const q = <T extends HTMLElement>(t: string): T => root.querySelector<T>(`[data-t="${t}"]`)!;
  const btn = q<HTMLButtonElement>('btn-route'), layersBtn = q<HTMLButtonElement>('btn-layers');
  const side = root.querySelectorAll<HTMLElement>('.map-side')[1], layersSide = root.querySelectorAll<HTMLElement>('.map-side')[0];
  const fromEl = q<HTMLInputElement>('route-from'), toEl = q<HTMLInputElement>('route-to'), swap = q<HTMLButtonElement>('route-swap');
  const modeBox = q('route-mode'), modes = [...modeBox.querySelectorAll<HTMLButtonElement>('[data-mode]')];
  const avoidBox = q('route-avoid'), avoidIn = q<HTMLInputElement>('route-avoid-add'), go = q<HTMLButtonElement>('route-go'), clearBtn = q<HTMLButtonElement>('route-clear');
  const jbBtn = q<HTMLButtonElement>('route-jb'), jbCount = q('route-jb-count'), jbHint = q('route-jb-hint'), jbSkip = q<HTMLButtonElement>('route-jb-skipped'), jbDetail = q('route-jb-detail'), bridgesEl = q('route-bridges');
  const sum = root.querySelector<HTMLElement>('.map-sum')!, jumpsEl = q('route-jumps'), rowsEl = q<HTMLOListElement>('route-rows'), none = q('route-none');

  let handFrom = init.from !== null, followedFrom: number | null = null;   // a start the user typed (or saved) is kept; the followed system fills the box only while there is none
  let barredFor: MapApp['universe'] = null, mode: RouteMode = init.mode, avoid: number[] = [...init.avoid], useJb = init.useJb, throughZarzakh = init.throughZarzakh === true, filled = false, saved: RouteState = init;
  let whSrc: HTMLElement = document.createElement('p');   // the credit line of the wormhole data, under the list while a leg is on show
  const pstate = new ProposalState();   // [Show] and [Not now] of the proposal, kept until from, to or mode change
  let propEl: HTMLElement | null = null, stepsEl: HTMLElement | null = null, sendEls: HTMLElement[] = [];   // the step list and, under it, [Send next leg] with its reason line
  let stepsAt: ((leg: number) => { list: HTMLOListElement; send: HTMLElement[] }) | null = null;   // builds the step list and the send action of the route on show for a leg (null: no step list)
  let lastSnap: RouteSnapshot | null = null;   // the route `run` put on show last (null: none)
  let shown = false, shownEnds: [number, number] | null = null, seenBridges = app.bridges;   // shown: a route is listed (it is found again when the bridges change)

  /** The system a box names (exact name, any case), or -1. */
  const resolve = (el: HTMLInputElement): number => { const u = app.universe; const t = el.value.trim(); return u && t ? findByName(u, t) : -1; };
  const idOf = (i: number): number | null => (app.universe && i >= 0 ? app.universe.ids[i] : null);
  function persist(): void {
    // An empty box clears its id; a name the pack does not know keeps nothing.
    const u = app.universe;
    saved = { from: fromEl.value.trim() === '' ? null : u ? idOf(resolve(fromEl)) : saved.from, to: toEl.value.trim() === '' ? null : u ? idOf(resolve(toEl)) : saved.to, mode, avoid: [...avoid], useJb, throughZarzakh };
    hooks.onState(saved);
  }

  // ---- render ---------------------------------------------------------------------------------------------------------------------------------------------------
  const zzBtn = q<HTMLButtonElement>('route-zarzakh');
  const renderZarzakh = (): void => { zzBtn.setAttribute('aria-checked', String(throughZarzakh)); renderBarred(); };
  function renderMode(): void { for (const b of modes) b.setAttribute('aria-checked', String(b.dataset.mode === mode)); }
  /** Tells the canvas what to bar: the avoid list, and Zarzakh while its switch is off (a rule, not a list entry). */
  function renderBarred(): void {
    const u = app.universe; barredFor = u;
    if (!u) return;
    hooks.onBarred?.([...new Set(throughZarzakh ? avoid : [...avoid, ZARZAKH_ID])].map(id => indexOf(u, id)).filter(i => i >= 0));
  }
  function renderAvoid(): void {
    renderBarred();
    avoidBox.querySelector('.map-chips')?.remove();
    avoidBox.querySelector('.map-hint2')?.remove();
    const u = app.universe;
    if (!u || avoid.length === 0) return;
    const chips = document.createElement('div'); chips.className = 'map-chips';
    for (const id of avoid) {
      const i = indexOf(u, id); if (i < 0) continue;
      const name = u.names[i];
      const chip = document.createElement('span'); chip.className = 'map-chip'; chip.setAttribute('data-t', 'route-avoid-chip'); chip.append(document.createTextNode(name));
      const x = document.createElement('button'); x.setAttribute('data-t', 'route-avoid-remove'); x.setAttribute('aria-label', `Remove ${name} from the avoid list`); x.append(icon('x'));
      x.addEventListener('click', () => { avoid = avoid.filter(a => a !== id); renderAvoid(); persist(); rerun(); });
      chip.append(x); chips.append(chip);
    }
    avoidBox.insertBefore(chips, avoidIn);
  }
  /** The switch, the "N loaded" count, the hint when there are none, and the skipped-lines note. The switch is off and disabled with no bridge loaded. */
  function renderBridges(): void {
    const n = app.bridges.edges.length, note = bridgeNote(n, app.bridges.skipped);
    jbCount.textContent = note.loaded;
    jbBtn.setAttribute('aria-checked', String(useJb && n > 0)); jbBtn.setAttribute('aria-disabled', String(n === 0));
    jbHint.hidden = note.hint === null; jbHint.textContent = note.hint ?? '';
    jbSkip.hidden = note.skipped === null; jbSkip.textContent = note.skipped?.text ?? '';
    if (note.skipped) { jbSkip.title = note.skipped.title; jbDetail.textContent = note.skipped.title; } else { jbSkip.removeAttribute('title'); jbDetail.textContent = ''; jbSkip.setAttribute('aria-expanded', 'false'); }
    jbDetail.hidden = !note.skipped || jbSkip.getAttribute('aria-expanded') !== 'true';
  }
  function clearResult(): void {
    shown = false; lastSnap = null; app.routeBridges = null; app.routeWormholes = null; app.routeVias = []; whSrc.remove(); propEl?.remove(); stepsEl?.remove(); for (const e of sendEls) e.remove(); propEl = stepsEl = null; sendEls = []; stepsAt = null;
    sum.hidden = true; bridgesEl.hidden = true; rowsEl.hidden = true; rowsEl.replaceChildren(); none.hidden = true; clearBtn.hidden = true;
    app.store?.clearLayer(USER, { layerId: ROUTE_LAYER });
    hooks.onResult?.(null);
  }
  function showNone(why: string, head = 'No route'): void {
    clearResult();
    none.querySelector('b')!.textContent = head;
    none.querySelector('span')!.textContent = why;
    none.hidden = false;
  }

  // ---- find ---------------------------------------------------------------------------------------------------------------------------------------------------
  /** `again`: the ends of the route on show (system ids), for a new search of the same route when the bridges change; the boxes may hold half a new name by then and are left alone. */
  function run(again?: readonly [number, number]): void {
    const u = app.universe, store = app.store;
    if (!u || !store) return;
    const f = again ? indexOf(u, again[0]) : resolve(fromEl), t = again ? indexOf(u, again[1]) : resolve(toEl);
    if (!again) { fromEl.setAttribute('aria-invalid', String(f < 0)); toEl.setAttribute('aria-invalid', String(t < 0)); persist(); }
    if (f < 0 || t < 0) return showNone('Check the system names');
    const avoidIdx = new Set<number>(); for (const id of avoid) { const i = indexOf(u, id); if (i >= 0) avoidIdx.add(i); }
    avoidIdx.delete(f); avoidIdx.delete(t);   // From and To are never avoided: the shown route stays, the rings still show
    const jb = useJb && app.bridges.edges.length > 0 ? app.bridges.adj : undefined;
    // The gate route is the result; a connection route only ever comes as a proposal and is drawn after [Show].
    const out = propose(u, app.connections ?? null, { from: f, to: t, mode, avoid: avoidIdx, jb, hidden: app.hiddenSources, through: throughZarzakh });   // no route when an end is not drawn (Pochven, the Jove regions)
    pstate.sync(`${f}|${t}|${mode}`);
    const proposal: Proposal | null = out.proposal, view = pstate.view(proposal);
    if (!out.gate && !proposal) return showNone(avoid.length ? 'with these systems avoided' : 'between these systems');
    const found = view === 'showing' ? proposal!.cx : out.gate;
    if (!found) {   // no gate route, only the connection route: the proposal line (or, once put away, "No gate route") stands in for the list
      showNone(view === 'dismissed' ? (avoid.length ? 'with these systems avoided' : 'between these systems') : '', noRouteHead(view, proposal));
      none.hidden = view !== 'dismissed'; clearBtn.hidden = false; shown = true; shownEnds = [u.ids[f], u.ids[t]];
      propEl = buildProposal(view, proposal, { show: () => { pstate.show(); rerun(); }, notNow: () => { pstate.notNow(); rerun(); }, undo: () => { pstate.undo(); rerun(); } });
      if (propEl) sum.before(propEl);
      return;
    }
    const path = found.path;
    const prev = lastSnap;   // the route on show before this search: the same route keeps the leg the pilot is on
    clearResult();
    const conns = app.connections, whops = found.wormholeHops?.some(Boolean) ? found.wormholeHops : undefined;
    const sources = conns?.sources() ?? [];
    const rows = routeRows(u, path, found.bridgeHops, whops && conns ? { hops: whops, edges: found.wormholeEdges ?? [], now: conns.time(), asOf: c => sources.find(s => s.consumer === c)?.asOf } : undefined);
    const sums = bridgeSummary(found.bridgeHops);
    jumpsEl.textContent = String(sums.jumps);
    const via = whops ? (rows.some(r => r.wh?.eol) ? ' \u00b7 via Thera, end of life' : rows.some(r => r.wh?.hub === 'Thera') ? ' \u00b7 via Thera' : ' \u00b7 via Turnur') : '';
    const note = (sums.bridges ? ` \u00b7 ${sums.bridges} by bridge` : '') + via;
    bridgesEl.hidden = note === ''; bridgesEl.textContent = note;
    rowsEl.replaceChildren(...rows.map(r => {
      if (r.wh) return buildWhRow(r.n, r.wh, { copy: copySig, later: (fn, ms) => { setTimeout(fn, ms); } });
      const li = document.createElement('li'), n = document.createElement('i'), name = document.createElement('span'), sec = document.createElement('span');
      li.className = 'map-row'; li.setAttribute('data-t', 'route-row');
      n.textContent = String(r.n); name.textContent = r.name;
      sec.className = 'map-sec'; sec.setAttribute('data-s', secKey(u.security[path[r.pi]])); sec.textContent = r.security;
      li.append(n, name);
      if (r.bridge) { const b = document.createElement('b'); b.className = 'map-jb'; b.setAttribute('data-t', 'route-jb-badge'); b.textContent = 'JB'; b.title = 'Jump bridge'; li.setAttribute('data-jb', ''); li.append(b); }
      li.append(sec);
      return li;
    }));
    sum.hidden = false; rowsEl.hidden = false; clearBtn.hidden = false; shown = true; shownEnds = [u.ids[f], u.ids[t]];
    const drawn = drawnPath(path, found.bridgeHops, whops, u.count);
    app.routeBridges = drawn.bridges; app.routeWormholes = whops ? drawn.wormholes : null; app.routeVias = drawn.vias;   // before the layer: the overlay reads them when the store reports the change
    const first = rows.find(r => r.wh)?.wh;
    const keepLeg = whops && prev?.wormholeHops && sameRoute(prev, path, whops) ? prev.leg ?? 0 : 0;
    if (view === 'showing') {
      rowsEl.hidden = true;
      stepsAt = leg => ({ list: buildSteps(u, found, rows, leg, { copy: copySig }), send: buildSendNext(u, found, leg, { sendNext: j => { if (lastSnap) hooks.onSetDestination?.({ ...lastSnap, leg: j }); } }) });
      placeSteps(keepLeg);   // the source stays on the proposal, the list does not repeat it
    } else if (first) { whSrc = buildWhSource(sources.find(s => s.consumer === first.consumer)?.credit ?? first.consumer, first.consumer); rowsEl.after(whSrc); }
    if (drawn.path.length >= 2) store.setLayer(USER, { layerId: ROUTE_LAYER, label: 'Your route', routes: [{ id: ROUTE_LAYER, type: 'gate', legs: drawn.path.map(i => u.ids[i]) }] });
    lastSnap = { path: [...path], from: u.ids[f], to: u.ids[t], mode, avoid: [...avoid], useJb, ...(whops ? { wormholeHops: [...whops], leg: keepLeg } : {}) };
    propEl = buildProposal(view, proposal, { show: () => { pstate.show(); rerun(); }, notNow: () => { pstate.notNow(); rerun(); }, undo: () => { pstate.undo(); rerun(); } });
    if (propEl) sum.before(propEl);
    hooks.onResult?.(lastSnap);
  }
  /** The same systems with the same wormhole hops: a new search that finds this route again is not a new route. */
  const sameRoute = (a: RouteSnapshot, path: readonly number[], hops: readonly boolean[]): boolean => a.path.length === path.length && a.path.every((n, k) => n === path[k]) && (a.wormholeHops ?? []).length === hops.length && (a.wormholeHops ?? []).every((h, k) => h === hops[k]);
  /** (Re)puts the step list and [Send next leg] for `leg` after the rows, replacing the ones there. */
  function placeSteps(leg: number): void {
    if (!stepsAt) return;
    const { list, send } = stepsAt(leg);
    stepsEl?.remove(); for (const e of sendEls) e.remove();
    rowsEl.after(list); let at: HTMLElement = list; for (const e of send) { at.after(e); at = e; }
    stepsEl = list; sendEls = send;
  }
  /** The route on show is searched again (the proposal's state changed, or the jump bridges changed). */
  function rerun(): void { if (shown && shownEnds) run(shownEnds); }
  /** The signature goes to the clipboard through the document, which works where the async clipboard is refused. */
  function copySig(sig: string): void {
    const t = document.createElement('textarea'); t.value = sig; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.append(t); t.select();
    try { document.execCommand('copy'); } catch { /* no clipboard: the signature stays on screen */ }
    t.remove();
  }

  // ---- actions ------------------------------------------------------------------------------------------------------------------------------------------------
  const refusedFull = (id: number): boolean => avoid.length >= LIMITS.avoid && !avoid.includes(id);
  /** Says under the box that the add was refused; gone at the next change of the list. */
  function sayFull(): string {
    const text = `The avoid list is full: ${LIMITS.avoid} systems.`;
    renderAvoid();
    const p = document.createElement('p'); p.className = 'map-hint2'; p.setAttribute('role', 'status'); p.textContent = text; avoidBox.append(p);
    return text;
  }
  function addToAvoid(): void {
    const u = app.universe; const name = avoidIn.value.trim();
    if (!u || name === '') return;
    const i = findByName(u, name);
    avoidIn.setAttribute('aria-invalid', String(i < 0));
    if (i < 0) return;
    const keep = [resolve(fromEl), resolve(toEl)].filter(x => x >= 0).map(x => u.ids[x]);
    if (refusedFull(u.ids[i]) && !keep.includes(u.ids[i])) { avoidTa.close(); sayFull(); return; }
    avoid = addAvoid(avoid, u.ids[i], keep);
    avoidIn.value = ''; avoidTa.close(); renderAvoid(); persist(); rerun();
  }
  // The dropdowns come first so their Enter (a highlighted row) runs before the boxes' own Enter (the exact name).
  const picked = (el: HTMLInputElement) => (): void => { el.removeAttribute('aria-invalid'); persist(); };
  attachTypeahead(app, fromEl, { optionHook: 'route-option', onPick: picked(fromEl) });
  attachTypeahead(app, toEl, { optionHook: 'route-option', onPick: picked(toEl) });
  const avoidTa = attachTypeahead(app, avoidIn, { optionHook: 'route-option', onPick: () => addToAvoid() });
  avoidIn.addEventListener('keydown', e => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); addToAvoid(); } });
  avoidIn.addEventListener('input', () => avoidIn.removeAttribute('aria-invalid'));
  for (const el of [fromEl, toEl]) {
    el.addEventListener('input', () => el.removeAttribute('aria-invalid'));
    el.addEventListener('change', persist);
    el.addEventListener('keydown', e => { if (e.key === 'Enter' && !isImeKey(e)) { e.preventDefault(); run(); } });
  }
  jbSkip.addEventListener('click', () => { const open = jbSkip.getAttribute('aria-expanded') !== 'true'; jbSkip.setAttribute('aria-expanded', String(open)); jbDetail.hidden = !open; });   // the same lines as the tooltip, for the keyboard and screen readers
  jbBtn.addEventListener('click', () => { if (app.bridges.edges.length === 0) return; useJb = !useJb; renderBridges(); persist(); if (shown && shownEnds) run(shownEnds); });
  zzBtn.addEventListener('click', () => { throughZarzakh = !throughZarzakh; renderZarzakh(); persist(); rerun(); });
  for (const b of modes) b.addEventListener('click', () => { mode = b.dataset.mode === 'safest' ? 'safest' : 'fastest'; renderMode(); persist(); });
  swap.addEventListener('click', () => { const a = fromEl.value; fromEl.value = toEl.value; toEl.value = a; persist(); });
  go.addEventListener('click', () => run());
  clearBtn.addEventListener('click', () => { clearResult(); go.focus(); });   // the route leaves the list and the map; the ends and the avoid list stay for the next search

  // Layers and Route share the side: opening one closes the other (the layer button's own handler has already run).
  const setOpen = (open: boolean): void => { btn.setAttribute('aria-pressed', String(open)); side.hidden = !open; };
  btn.addEventListener('click', () => {
    const open = btn.getAttribute('aria-pressed') !== 'true';
    setOpen(open);
    if (open) { layersBtn.setAttribute('aria-pressed', 'false'); layersSide.hidden = true; }
  });
  layersBtn.addEventListener('click', () => { if (layersBtn.getAttribute('aria-pressed') === 'true') setOpen(false); });
  setOpen(false);

  // The saved form comes back once a universe is there to name the ids.
  function fill(r: RouteState): void {
    const u = app.universe; if (!u) return;
    const name = (id: number | null): string => { const i = id === null ? -1 : indexOf(u, id); return i >= 0 ? u.names[i] : ''; };
    fromEl.value = name(r.from); toEl.value = name(r.to);
    mode = r.mode; avoid = [...r.avoid]; useJb = r.useJb; throughZarzakh = r.throughZarzakh === true; saved = r;
    renderMode(); renderAvoid(); renderBridges(); renderZarzakh(); filled = true;
  }
  renderMode(); renderBridges(); renderZarzakh();
  app.onChange(() => {
    if (!filled && app.universe) fill(saved);
    else if (app.universe !== barredFor) renderBarred();   // another pack: the indexes changed
    if (app.bridges !== seenBridges) { seenBridges = app.bridges; renderBridges(); if (shown && shownEnds) run(shownEnds); }   // the network changed: the listed route is found again
  });
  if (app.universe) fill(init);
  const byHand = (refill: boolean): void => {
    handFrom = fromEl.value.trim() !== '';
    hooks.onFromByHand?.(handFrom ? (() => { const i = resolve(fromEl); return i >= 0 ? i : null; })() : null);
    // an emptied field gets the followed system back only when the edit ends (change), never mid-typing (input)
    if (refill && !handFrom && followedFrom !== null && app.universe) fromEl.value = app.universe.names[followedFrom];
  };
  fromEl.addEventListener('input', () => byHand(false)); fromEl.addEventListener('change', () => byHand(true));
  return {
    setFollowedFrom(idx: number | null): void {
      followedFrom = idx; if (!handFrom && idx !== null && app.universe) fromEl.value = app.universe.names[idx];
      // After a wormhole jump the next leg is the one that holds the pilot: the send flow is told again.
      if (lastSnap?.wormholeHops && idx !== null) {
        const leg = legAfterJump(lastSnap.path, lastSnap.wormholeHops, idx, lastSnap.leg ?? 0);
        if (leg !== (lastSnap.leg ?? 0)) {
          lastSnap = { ...lastSnap, leg }; hooks.onResult?.(lastSnap);
          if (stepsEl && stepsAt) placeSteps(leg);   // done, next and to-do follow the pilot
        }
      }
    },
    use(s): void {
      const u = app.universe; if (!u) return;
      const name = (id: number): string => { const i = indexOf(u, id); return i >= 0 ? u.names[i] : ''; };
      fromEl.value = name(s.from); toEl.value = name(s.to); mode = s.mode; avoid = [...s.avoid]; useJb = s.useJb;
      fromEl.removeAttribute('aria-invalid'); toEl.removeAttribute('aria-invalid');
      renderMode(); renderAvoid(); renderBridges(); byHand(false); persist(); run();
    },
    routeTo(idx: number): RouteSnapshot | null {
      const u = app.universe; if (!u || !Number.isInteger(idx) || idx < 0 || idx >= u.names.length) return null;
      const start = this.inputs().from; if (start === null) return null;
      if (fromEl.value.trim() === '') fromEl.value = u.names[start];   // the followed system fills a box the user left empty, so the form shows what was searched
      toEl.value = u.names[idx];
      fromEl.removeAttribute('aria-invalid'); toEl.removeAttribute('aria-invalid');
      lastSnap = null; run();
      return lastSnap;
    },
    inputs() { return { from: fromEl.value.trim() !== '' ? (resolve(fromEl) >= 0 ? resolve(fromEl) : null) : followedFrom, mode, avoid: [...avoid], useJb, throughZarzakh }; },
    toggleAvoid(id: number): string | null {
      if (refusedFull(id)) return sayFull();
      avoid = avoid.includes(id) ? avoid.filter(a => a !== id) : addAvoid(avoid, id);   // no `keep`: an explicit menu choice, the panel then says why there is no route
      renderAvoid(); persist(); rerun();
      return null;
    },
    set(r: RouteState): void { if (!app.universe) { saved = r; mode = r.mode; avoid = [...r.avoid]; useJb = r.useJb; throughZarzakh = r.throughZarzakh === true; renderMode(); renderBridges(); renderZarzakh(); return; } fill(r); },
    dispose(): void { /* the app drops its listeners on dispose */ },
  };
}
