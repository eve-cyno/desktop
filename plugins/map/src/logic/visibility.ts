// What the map shows of the layer store: hidden layers, the kind and tag filters, the count badges and the routes. Pure: no DOM, no storage.
// A layer is hidden by its key (owner + layer id), not by the layer object, so a consumer that sends the layer again (setLayer) or the page after a reload
// meets the same decision. Kind chips OR together, tag chips OR together, the two groups AND; a group with no chip on is off.
import { SHIP_CLASSES } from '../contract/types.js';
import type { MarkerKind, MarkerShips, ShipClass } from '../contract/types.js';
import { USER } from './layers.js';
import type { LayerStore, StoredAreas, StoredMarker } from './layers.js';
import type { ConnectionStore } from './connections.js';
import type { Overlay } from '../render/draw.js';

/** The key a hidden layer is stored under. */
export function layerKey(owner: string, layerId: string): string { return JSON.stringify([owner, layerId]); }

/** The key a hidden connections source is stored under: the owner and no layer (a layer id is never null). */
export function sourceKey(owner: string): string { return JSON.stringify([owner, null]); }

/** A marker's known ships go in the heaviest first, and they cannot say more than the marker's count. */
function addShips(classes: Map<number, Map<ShipClass, number>>, idx: number, ships: readonly MarkerShips[], count: number): void {
  const at = classes.get(idx) ?? new Map<ShipClass, number>();
  let left = count;
  for (const s of [...ships].sort((a, b) => SHIP_CLASSES.indexOf(a.class) - SHIP_CLASSES.indexOf(b.class))) {
    const n = Math.min(s.count, left);
    if (n > 0) at.set(s.class, (at.get(s.class) ?? 0) + n);
    left -= n;
  }
  classes.set(idx, at);
}

export class Visibility {
  private readonly hidden: Set<string>;
  private readonly kinds: Set<MarkerKind> | null;
  private readonly tags: Set<string> | null;

  constructor(p: { hidden: string[]; kinds: MarkerKind[] | null; tags: string[] | null }) {
    this.hidden = new Set(p.hidden);
    this.kinds = p.kinds && p.kinds.length ? new Set(p.kinds) : null;
    this.tags = p.tags && p.tags.length ? new Set(p.tags) : null;
  }

  /** A hidden source hides everything its owner put on the map: markers, areas, routes, connections and proposal. */
  isSourceShown(owner: string): boolean { return !this.hidden.has(sourceKey(owner)); }
  /** The owners whose source is hidden: what a route search leaves out. */
  hiddenSources(): Set<string> {
    const out = new Set<string>();
    for (const k of this.hidden) { try { const v: unknown = JSON.parse(k); if (Array.isArray(v) && v.length === 2 && v[1] === null && typeof v[0] === 'string') out.add(v[0]); } catch { /* not a key of ours */ } }
    return out;
  }

  isLayerShown(owner: string, layerId: string): boolean { return this.isSourceShown(owner) && !this.hidden.has(layerKey(owner, layerId)); }

  /** The kind and tag filters alone (a hidden layer's markers still count in its row). */
  matches(m: StoredMarker): boolean {
    if (this.kinds && !this.kinds.has(m.kind)) return false;
    if (this.tags && !(m.tags ?? []).some(t => this.tags!.has(t))) return false;
    return true;
  }

  isShown(m: StoredMarker): boolean { return this.isLayerShown(m.owner, m.layerId) && this.matches(m); }

  /** The shown markers on one system, in the store's order: what the hover card may list (hidden layers and filters apply). */
  markersAt(store: LayerStore, idx: number): StoredMarker[] { return store.markersAt(idx).filter(m => this.isShown(m)); }

  /** The areas of the shown sub-layers, in layer-panel order. */
  areasShown(store: LayerStore): StoredAreas[] { return [...store.areas()].filter(a => this.isLayerShown(a.owner, a.layerId)); }

  /** Badge = sum of (count ?? 1) of the shown markers per system; dots = the same sum over `hostile` markers only, classes = their known ships; routes = the shown consumer routes; userRoute = the user's own `route` layer. */
  overlay(store: LayerStore, hover: number, conns?: ConnectionStore): Overlay {
    const badges = new Map<number, number>(), dots = new Map<number, number>(), classes = new Map<number, Map<ShipClass, number>>();
    for (const m of store.markers()) {
      if (!this.isShown(m)) continue;
      const n = m.count ?? 1;
      badges.set(m.idx, (badges.get(m.idx) ?? 0) + n);
      if (m.kind !== 'hostile' || n <= 0) continue;
      dots.set(m.idx, (dots.get(m.idx) ?? 0) + n);
      if (m.ships) addShips(classes, m.idx, m.ships, n);
    }
    const routes: number[][] = []; let userRoute: number[] | null = null;
    for (const r of store.routes()) {
      if (!this.isLayerShown(r.owner, r.layerId)) continue;
      if (r.owner !== USER) routes.push(r.idxs);
      else if (r.layerId === 'route' && userRoute === null) userRoute = r.idxs;
    }
    // Areas ride with their sub-layer: a hidden sub-layer draws none; the kind and tag filters do not touch them (an area has neither).
    const areas = this.areasShown(store);
    const connections = conns ? conns.drawn(this.hiddenSources()) : null;
    return { badges, dots, classes, routes, userRoute, hover, areas, connections };
  }
}
