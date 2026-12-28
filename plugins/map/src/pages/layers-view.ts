// The Layers panel: the Layers button, the kind and tag chips and one row per layer (board: `.map-side`, `.map-chip`, `.map-layer`), wired to the layer store and the
// canvas overlay. Glue only: what is shown is decided by logic/visibility.ts. A hidden layer is remembered by key (owner + layer id), so it stays hidden when the
// consumer sends the layer again and after a reload (the state goes out through `onState` to the saved prefs).
import type { MapApp } from '../app/app.js';
import { HIDDEN_MAX, TAGS_MAX } from '../app/prefs.js';
import type { Touched } from '../app/prefs.js';
import type { MarkerKind } from '../contract/types.js';
import { USER } from '../logic/layers.js';
import type { LayerStore, LayerView, StoredAreas } from '../logic/layers.js';
import { layerKey, sourceKey, Visibility } from '../logic/visibility.js';
import { buildSourceNote, buildSourceRow, patchSourceRow } from './source-row.js';
import { domainOf, formatValue, shadesOf } from '../render/areas.js';
import type { Overlay } from '../render/engine.js';
import type { Universe } from '../data/universe.js';

export interface FilterState { hidden: string[]; kinds: MarkerKind[] | null; tags: string[] | null }
export interface LayersView { touched(): Touched; state(): FilterState; set(s: FilterState): void; dispose(): void }

const SVG = 'http://www.w3.org/2000/svg';
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'map-ico');
  const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `#map-i-${name}`); svg.appendChild(use);
  return svg;
}
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const SCALE_NAME = { heat: 'Heat', cool: 'Cool', diverging: 'Diverging' } as const;

/** What a legend box was built from: it is rebuilt only when either changed. A WeakMap, so no property rides on a DOM node. */
const built = new WeakMap<HTMLElement, { areas: StoredAreas; u: Universe | null }>();

/** "{n} systems shaded" for the row's meta line; n counts the known, drawn systems. Before the universe has loaded there is no honest count: null, nothing is claimed. */
export function shadedLabel(u: Universe | null, a: StoredAreas): string | null {
  if (!u) return null;
  const n = shadesOf(u, a).shades.length;
  return `${n} system${n === 1 ? '' : 's'} shaded`;
}
/** The legend of a sub-layer with areas: the consumer's text (textContent only), the five-swatch scale and its ends (board-map-areas-2026-11-14b). */
export function buildLegend(a: StoredAreas, u: Universe | null): HTMLElement {
  const [lo, hi] = u ? shadesOf(u, a).domain : domainOf(a.scale, a.items.map(i => i.value), a.min, a.max);
  const div = a.scale === 'diverging';
  const box = el('div', 'map-legend'); box.setAttribute('data-t', 'layer-legend');
  const name = el('span', 'map-legend-name', a.legend); name.setAttribute('data-t', 'legend-name');
  const scale = el('span', 'map-scale'); scale.setAttribute('data-t', 'legend-scale'); scale.setAttribute('data-scale', a.scale); scale.setAttribute('role', 'img');
  scale.setAttribute('aria-label', `${SCALE_NAME[a.scale]} scale from ${formatValue(lo, a.scale)} to ${formatValue(hi, a.scale)}${div ? ', midpoint 0' : ''}`);
  for (let n = 1; n <= 5; n++) { const sw = el('i', 'map-sw'); sw.setAttribute('data-scale', a.scale); sw.setAttribute('data-step', String(n)); scale.append(sw); }
  const ends = el('span', 'map-scale-ends');
  const end = (t: string, text: string): HTMLElement => { const e = el('span', undefined, text); e.setAttribute('data-t', t); return e; };
  ends.append(end('legend-min', formatValue(lo, a.scale)), ...(div ? [end('legend-mid', '0')] : []), end('legend-max', formatValue(hi, a.scale)));
  box.append(name, scale, ends);
  return box;
}

export function mountLayers(app: MapApp, root: HTMLElement, init: FilterState, hooks: { setOverlay(ov: Overlay): void; setVisibility(v: Visibility): void; onState(s: FilterState): void }): LayersView {
  const q = <T extends HTMLElement>(sel: string): T => root.querySelector<T>(sel)!;
  const btn = q<HTMLButtonElement>('[data-t="btn-layers"]'), side = q<HTMLElement>('.map-side'), list = q<HTMLUListElement>('ul[data-t="layers"]'), none = q<HTMLElement>('p.map-empty');
  const kindChips = [...root.querySelectorAll<HTMLButtonElement>('[data-t="filter-kind"]')];
  const tagBox = root.querySelectorAll<HTMLElement>('.map-chips')[1];

  const srcNote = buildSourceNote();
  let clearedBy: { label: string; owner: string } | null = null;
  const touch: Touched = { hidden: false, kinds: false, tags: false };
  let hidden: string[] = init.hidden.slice(-HIDDEN_MAX);
  let kinds: MarkerKind[] | null = init.kinds && init.kinds.length ? [...init.kinds] : null;
  let tags: string[] | null = init.tags && init.tags.length ? [...init.tags] : null;
  const state = (): FilterState => ({ hidden: [...hidden], kinds: kinds ? [...kinds] : null, tags: tags ? [...tags] : null });
  const visibility = (): Visibility => new Visibility(state());
  const filtering = (): boolean => kinds !== null || tags !== null;

  // ---- the legend under a row that has areas (board-map-areas: .map-legend) --------------------------------------------------------------------------------------------
  /** The legend is the row's last child; it is rebuilt only when the areas object changed (the store keeps one per sub-layer) or the universe arrived. */
  function syncLegend(li: HTMLLIElement, a: StoredAreas | undefined): void {
    const old = li.querySelector(':scope > .map-legend') as HTMLElement | null, was = old ? built.get(old) : undefined;
    if (old && was && was.areas === a && was.u === app.universe) return;   // the scale's ends come from the universe once it has loaded
    old?.remove();
    if (!a) return;
    const box = buildLegend(a, app.universe); built.set(box, { areas: a, u: app.universe }); li.append(box);
  }

  // ---- render ---------------------------------------------------------------------------------------------------------------------------------------------------
  function rowMeta(store: LayerStore, l: LayerView, v: Visibility, isHidden: boolean): HTMLElement {
    const meta = el('span', 'map-layer-meta');
    const areas = store.areasOf(l.owner, l.layerId);
    if (l.owner === USER) {
      const r = [...store.routes()].find(x => x.owner === l.owner && x.layerId === l.layerId);
      const u = app.universe;
      meta.textContent = r && u && r.idxs.length > 1 ? `${u.names[r.idxs[0]]} to ${u.names[r.idxs[r.idxs.length - 1]]}, ${plural(r.idxs.length - 1, 'jump')}` : plural(l.routes, 'route');
    } else {
      let shown = 0; for (const m of store.markers()) if (m.owner === l.owner && m.layerId === l.layerId && v.matches(m)) shown++;
      const parts: string[] = [];
      const shaded = areas ? shadedLabel(app.universe, areas) : null;
      if (shaded) parts.push(shaded);
      if (!areas || l.markers > 0) {   // an area layer without markers says only what it shades
        if (!isHidden && shown < l.markers) parts.push(`${shown} of ${plural(l.markers, 'marker')} shown`); else parts.push(plural(l.markers, 'marker'));
      }
      if (l.routes) parts.push(plural(l.routes, 'route'));
      meta.textContent = parts.join(', ');
      if (areas && areas.ignored > 0) {
        const skip = el('span', 'map-layer-skip', `, ${plural(areas.ignored, 'area')} not drawn`);
        skip.setAttribute('data-t', 'layer-areas-ignored'); skip.title = 'Constellation and region areas are not drawn yet.'; meta.append(skip);
      }
    }
    if (isHidden) {
      const note = el('span', 'map-layer-hidden', ' - hidden'); note.setAttribute('data-t', 'layer-hidden-note'); meta.append(note);
    }
    return meta;
  }
  // One <li> per layer key, kept across renders: an update patches the row in place, so a button the user is about to click or has focused is never replaced.
  const rowEls = new Map<string, HTMLLIElement>();
  const srcEls = new Map<string, HTMLLIElement>();   // the same for the connections source rows, by consumer
  function patch(li: HTMLLIElement, store: LayerStore, l: LayerView, v: Visibility): void {
    const isHidden = !v.isLayerShown(l.owner, l.layerId);
    li.setAttribute('data-hidden', isHidden ? '1' : '0');
    const main = li.firstElementChild as HTMLElement;
    (main.children[0] as HTMLElement).textContent = l.label;
    main.children[2].replaceWith(rowMeta(store, l, v, isHidden));
    const hide = li.children[1] as HTMLButtonElement, clear = li.children[2] as HTMLButtonElement;
    const wasHidden = hide.getAttribute('aria-pressed') === 'true';
    hide.setAttribute('aria-pressed', String(isHidden)); hide.setAttribute('aria-label', `Hide ${l.label}`);
    if (wasHidden !== isHidden || !hide.firstElementChild) hide.replaceChildren(icon(isHidden ? 'eye-off' : 'eye'));
    clear.setAttribute('aria-label', l.owner === USER ? `Clear ${l.label}` : `Clear ${l.label}. ${l.owner} may send it again`); if (l.owner !== USER) clear.title = `${l.owner} may send this layer again`;
    syncLegend(li, store.areasOf(l.owner, l.layerId));
  }
  function row(store: LayerStore, l: LayerView, v: Visibility): HTMLLIElement {
    const key = layerKey(l.owner, l.layerId);
    let li = rowEls.get(key);
    if (li) { patch(li, store, l, v); return li; }
    const isHidden = !v.isLayerShown(l.owner, l.layerId);
    li = el('li', 'map-layer'); li.setAttribute('data-t', 'layer-row'); li.setAttribute('data-hidden', isHidden ? '1' : '0');
    li.setAttribute('data-owner', l.owner); li.setAttribute('data-layer', l.layerId);
    const main = el('div', 'map-layer-main');
    main.append(el('span', 'map-layer-name', l.label), el('code', 'map-layer-id', l.owner === USER ? 'you' : l.owner), rowMeta(store, l, v, isHidden));
    const hide = el('button', 'map-ib'); hide.setAttribute('data-t', 'layer-hide'); hide.setAttribute('aria-pressed', String(isHidden));
    hide.setAttribute('aria-label', `Hide ${l.label}`); hide.append(icon(isHidden ? 'eye-off' : 'eye'));
    const clear = el('button', 'map-ib'); clear.setAttribute('data-t', 'layer-clear'); clear.setAttribute('aria-label', `Clear ${l.label}`); clear.append(icon('trash'));
    hide.addEventListener('click', () => toggleLayer(l.owner, l.layerId));
    clear.addEventListener('click', () => { if (l.owner !== USER) clearedBy = { label: l.label, owner: l.owner }; app.store?.clearLayer(l.owner, { layerId: l.layerId }); });
    li.append(main, hide, clear);
    syncLegend(li, store.areasOf(l.owner, l.layerId));
    rowEls.set(key, li);
    return li;
  }
  function chip(tag: string): HTMLButtonElement {
    const b = el('button', 'map-chip'); b.setAttribute('data-t', 'filter-tag'); b.setAttribute('data-tag', tag);
    b.setAttribute('aria-pressed', String(!!tags?.includes(tag))); b.append(icon('tag'), document.createTextNode(tag));
    b.addEventListener('click', () => toggleTag(tag));
    return b;
  }
  function render(): void {
    const store = app.store, v = visibility();
    const layers = store ? store.layers() : [];
    const sources = app.connections ? app.connections.sources() : [];
    const srcLis = sources.map(sv => {
      const shown = !v.isSourceShown(sv.consumer); let li = srcEls.get(sv.consumer);
      if (li) patchSourceRow(li, sv, shown); else { li = buildSourceRow(sv, shown, () => toggleSource(sv.consumer)); srcEls.set(sv.consumer, li); }
      return li;
    });
    const liveSrc = new Set(sources.map(sv => sv.consumer));
    for (const k of [...srcEls.keys()]) if (!liveSrc.has(k)) srcEls.delete(k);
    const lis = [...srcLis, ...(store ? layers.map(l => row(store, l, v)) : [])];
    const live = new Set(layers.map(l => layerKey(l.owner, l.layerId)));
    for (const k of [...rowEls.keys()]) if (!live.has(k)) rowEls.delete(k);
    // Re-attach only when the set or the order changed: replaceChildren detaches every row, which drops keyboard focus.
    if (lis.length !== list.children.length || lis.some((li, i) => list.children[i] !== li)) list.replaceChildren(...lis);
    const total = layers.length + sources.length;
    list.hidden = total === 0; none.hidden = total > 0;
    const anyHidden = sources.some(sv => !v.isSourceShown(sv.consumer));
    if (anyHidden && !srcNote.isConnected) list.after(srcNote); else if (!anyHidden) srcNote.remove();
    if (total > 0) clearedBy = null;
    // A plugin sends its layer again (within 15 s or at its next report): after the user cleared one, say so instead of a bare "No layers yet".
    if (clearedBy) none.replaceChildren(el('b', undefined, `${clearedBy.label} cleared`), `${clearedBy.owner} adds it again with its next report.`);
    else none.replaceChildren(el('b', undefined, 'No layers yet'), 'Plugins that use the map add theirs here.');
    for (const b of kindChips) b.setAttribute('aria-pressed', String(!!kinds?.includes(b.dataset.kind as MarkerKind)));
    // Tag chips: every tag on a marker now, plus the chosen ones (a chosen tag nobody sends any more must stay switch-off-able).
    const present = new Set<string>(tags ?? []);
    if (store) for (const m of store.markers()) for (const t of m.tags ?? []) if (present.size < TAGS_MAX) present.add(t);
    const tagSig = [...present].sort().map(t => `${t}:${tags?.includes(t) ? 1 : 0}`).join('|');
    if (tagSig !== tagBox.getAttribute('data-sig')) { tagBox.setAttribute('data-sig', tagSig); tagBox.replaceChildren(...[...present].sort().map(chip)); }
    tagBox.previousElementSibling!.toggleAttribute('hidden', present.size === 0); tagBox.hidden = present.size === 0;
    // The Layers button: the number of layers, and a dot while a filter is on (the text is for screen readers).
    const btnSig = `${total}:${filtering() ? 1 : 0}`;
    if (btnSig !== btn.getAttribute('data-sig')) {
      btn.setAttribute('data-sig', btnSig);
      btn.replaceChildren(icon('layers'), document.createTextNode('Layers'));
      if (total) btn.append(el('span', 'map-n', String(total)));
      if (filtering()) { btn.setAttribute('data-filter', '1'); btn.append(el('span', 'map-sr', 'Filter on')); } else btn.removeAttribute('data-filter');
    }
  }
  function apply(save: boolean): void {
    render();
    const store = app.store;
    hooks.setVisibility(visibility());
    app.hiddenSources = visibility().hiddenSources();
    hooks.setOverlay(store ? visibility().overlay(store, -1, app.connections ?? undefined) : { badges: new Map(), routes: [], userRoute: null, hover: -1 });
    if (save) hooks.onState(state());
  }

  // ---- actions --------------------------------------------------------------------------------------------------------------------------------------------------
  function toggleLayer(owner: string, layerId: string): void {
    const k = layerKey(owner, layerId); touch.hidden = true;
    hidden = hidden.includes(k) ? hidden.filter(x => x !== k) : [...hidden, k].slice(-HIDDEN_MAX);
    apply(true);
  }
  function toggleSource(owner: string): void {
    const k = sourceKey(owner); touch.hidden = true;
    hidden = hidden.includes(k) ? hidden.filter(x => x !== k) : [...hidden, k].slice(-HIDDEN_MAX);
    apply(true);
  }
  function toggleKind(kind: MarkerKind): void {
    touch.kinds = true; const on = new Set(kinds ?? []); if (!on.delete(kind)) on.add(kind);
    kinds = on.size ? [...on] : null;
    apply(true);
  }
  function toggleTag(tag: string): void {
    touch.tags = true; const on = new Set(tags ?? []); if (!on.delete(tag)) on.add(tag);
    tags = on.size ? [...on] : null;
    apply(true);
  }
  for (const b of kindChips) b.addEventListener('click', () => toggleKind(b.dataset.kind as MarkerKind));
  btn.addEventListener('click', () => {
    const open = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(open)); side.hidden = !open;
  });
  btn.setAttribute('aria-pressed', 'false'); side.hidden = true;

  app.onChange(() => apply(false));
  apply(false);
  function set(s: FilterState): void {
    hidden = s.hidden.slice(-HIDDEN_MAX); kinds = s.kinds && s.kinds.length ? [...s.kinds] : null; tags = s.tags && s.tags.length ? [...s.tags] : null;
    apply(false);
  }
  return { touched: () => ({ ...touch }), state, set, dispose(): void { /* the app drops its listeners on dispose */ } };
}
