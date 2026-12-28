// The map's layer store: what consumers draw, in memory only. Bad items inside a valid call are skipped and reported, never fail the call.
import type { Areas, AreaItem, Marker, RouteItem, Skip, SkipCode, SetLayerParams, SetLayerResult, UpdateMarkersParams, UpdateMarkersResult,
  RemoveMarkersParams, RemoveMarkersResult, ClearLayerParams, ClearLayerResult } from '../contract/types.js';
import { LIMITS } from './limits.js';
import { indexOf, neighbours } from '../data/universe.js';
import type { Universe } from '../data/universe.js';

export const USER = 'user';   // the map user's own layer (plugin ids always contain dots)

export function newEpoch(): string {
  const b = new Uint8Array(8); globalThis.crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

export interface StoredMarker extends Marker { owner: string; layerId: string; idx: number; at: number; expiresAt: number }
export interface StoredRoute { owner: string; layerId: string; id: string; label?: string; idxs: number[]; expiresAt: number }
/** The areas of one sub-layer as the map keeps them: items of `scope: 'system'` only (the others are counted in `ignored`, not drawn). System ids are resolved when drawing (render/areas.ts). */
export interface StoredAreas { owner: string; layerId: string; legend: string; scale: Areas['scale']; min?: number; max?: number; items: AreaItem[]; ignored: number }
export interface LayerView { owner: string; layerId: string; label: string; markers: number; routes: number }

interface Layer { owner: string; layerId: string; label: string; markers: Map<string, StoredMarker>; routes: Map<string, StoredRoute>; areas?: StoredAreas }
const key = (owner: string, layerId: string): string => `${owner}\u0000${layerId}`;
const badParams = (message: string): never => { throw { code: 'bad_params', message }; };

/** The layer panel's order: owner, then layer id. */
const byLayer = (a: { owner: string; layerId: string }, b: { owner: string; layerId: string }): number => a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : a.layerId < b.layerId ? -1 : a.layerId > b.layerId ? 1 : 0;

export class LayerStore {
  readonly epoch: string;
  private readonly byKey = new Map<string, Layer>();
  private readonly listeners: (() => void)[] = [];

  /** `bridged(a, b)`: the user's jump bridge network joins systems a and b (indices); a route hop is a gate or such a bridge. */
  constructor(private readonly u: Universe, private readonly now: () => number, epoch?: string, private readonly bridged: (a: number, b: number) => boolean = () => false,
    private readonly connHop: (a: number, b: number) => boolean = () => false) { this.epoch = epoch ?? newEpoch(); }

  onChange(fn: () => void): void { this.listeners.push(fn); }
  private changed(): void { for (const fn of this.listeners) fn(); }

  private ownerLayers(owner: string): Layer[] { return [...this.byKey.values()].filter(l => l.owner === owner); }
  private count(owner: string, except: string | null, what: 'markers' | 'routes'): number {
    this.expire();   // an entry the clock has expired but the timer has not yet removed (a sleep, a clock jump) is no part of the quota
    let n = 0; for (const l of this.ownerLayers(owner)) if (l.layerId !== except) n += l[what].size; return n;
  }

  // Resolves a system id: the index, or the skip code.
  private resolve(id: number): number | SkipCode {
    const i = indexOf(this.u, id);
    if (i < 0) return 'unknown_system';
    return this.u.drawn[i] ? i : 'not_drawn';
  }
  private expiry(owner: string, raw: number | undefined): number | null {   // null: already expired
    if (owner === USER) return Infinity;
    const now = this.now();
    if (raw === undefined) return now + LIMITS.defaultTtlMs;
    if (raw <= now) return null;
    return Math.min(raw, now + LIMITS.maxTtlMs);
  }

  // Builds the stored markers of one call; `room` is how many more the consumer may hold.
  private buildMarkers(owner: string, layerId: string, items: Marker[], room: number): { ok: StoredMarker[]; skips: Skip[] } {
    const seen = new Set<string>();
    for (const m of items) { if (seen.has(m.id)) badParams('duplicate marker id'); seen.add(m.id); }
    const ok: StoredMarker[] = []; const skips: Skip[] = []; const now = this.now();
    items.forEach((m, index) => {
      const skip = (code: SkipCode): void => { skips.push({ index, kind: 'marker', code }); };
      const idx = this.resolve(m.system);
      if (typeof idx !== 'number') return skip(idx);
      const expiresAt = this.expiry(owner, m.expiresAt);
      if (expiresAt === null) return skip('expired');
      if (owner !== USER && ok.length >= room) return skip('limit');
      ok.push({ ...m, owner, layerId, idx, at: m.at === undefined || m.at > now ? now : m.at, expiresAt });
    });
    return { ok, skips };
  }

  private buildRoutes(owner: string, layerId: string, items: RouteItem[], room: number): { ok: StoredRoute[]; skips: Skip[]; jump: number } {
    const seen = new Set<string>();
    for (const r of items) { if (seen.has(r.id)) badParams('duplicate route id'); seen.add(r.id); }
    const ok: StoredRoute[] = []; const skips: Skip[] = []; let jump = 0;
    items.forEach((r, index) => {
      const skip = (code: SkipCode): void => { skips.push({ index, kind: 'route', code }); };
      if (r.type === 'jump') { jump++; return; }
      const expiresAt = this.expiry(owner, r.expiresAt);
      if (expiresAt === null) return skip('expired');
      if (r.legs.length < 2 || r.legs.length > LIMITS.legsPerRoute) return skip('bad_value');
      const idxs: number[] = [];
      for (const id of r.legs) {
        const i = this.resolve(id);
        if (typeof i !== 'number') return skip(i);
        idxs.push(i);
      }
      // A hop is a gate, a jump bridge of the user's network (the route service marks such legs `bridge`) or a usable wormhole connection; anything else is refused, for every owner.
      for (let k = 1; k < idxs.length; k++) if (!neighbours(this.u, idxs[k - 1]).includes(idxs[k]) && !this.bridged(idxs[k - 1], idxs[k]) && !this.connHop(idxs[k - 1], idxs[k])) return skip('bad_value');
      if (owner !== USER && ok.length >= room) return skip('limit');
      ok.push({ owner, layerId, id: r.id, ...(r.label === undefined ? {} : { label: r.label }), idxs, expiresAt });
    });
    return { ok, skips, jump };
  }

  private listed(skips: Skip[]): Skip[] { return skips.slice(0, LIMITS.skippedListed); }

  setLayer(owner: string, p: SetLayerParams): SetLayerResult {
    const k = key(owner, p.layerId);
    if (owner !== USER && !this.byKey.has(k) && this.ownerLayers(owner).length >= LIMITS.sublayersPerConsumer) badParams('too many sub-layers');
    const markers = this.buildMarkers(owner, p.layerId, p.markers ?? [], LIMITS.markersPerConsumer - this.count(owner, p.layerId, 'markers'));
    const routes = this.buildRoutes(owner, p.layerId, p.routes ?? [], LIMITS.routesPerConsumer - this.count(owner, p.layerId, 'routes'));
    const layer: Layer = { owner, layerId: p.layerId, label: p.label, markers: new Map(markers.ok.map(m => [m.id, m])), routes: new Map(routes.ok.map(r => [r.id, r])) };
    const ignoredAreas = p.areas ? p.areas.items.filter(i => i.scope !== 'system').length : 0;
    const systemItems = p.areas ? p.areas.items.filter(i => i.scope === 'system') : [];
    if (p.areas && systemItems.length) layer.areas = { owner, layerId: p.layerId, legend: p.areas.legend, scale: p.areas.scale, ...(p.areas.min === undefined ? {} : { min: p.areas.min }), ...(p.areas.max === undefined ? {} : { max: p.areas.max }),
      items: systemItems, ignored: ignoredAreas };   // no system item: nothing stored, so no legend ("0 systems shaded", a scale from 0 to 0)
    this.byKey.set(k, layer);
    this.changed();
    const skips = [...markers.skips, ...routes.skips];
    return { epoch: this.epoch, accepted: { markers: markers.ok.length, routes: routes.ok.length },
      ignored: { areas: ignoredAreas, jumpRoutes: routes.jump }, skipped: this.listed(skips), skippedCount: skips.length };
  }

  updateMarkers(owner: string, p: UpdateMarkersParams): UpdateMarkersResult {
    const layer = this.byKey.get(key(owner, p.layerId));
    if (!layer) return { epoch: this.epoch, layerKnown: false, accepted: 0, skipped: [], skippedCount: 0 };
    this.expire();   // before `kept` is counted: an expired marker of this layer is no part of the budget (count() sweeps the other layers too)
    const ids = new Set(p.markers.map(m => m.id));
    const kept = [...layer.markers.keys()].filter(id => !ids.has(id)).length;
    const { ok, skips } = this.buildMarkers(owner, p.layerId, p.markers, LIMITS.markersPerConsumer - this.count(owner, p.layerId, 'markers') - kept);
    for (const m of ok) layer.markers.set(m.id, m);
    if (ok.length) this.changed();
    return { epoch: this.epoch, layerKnown: true, accepted: ok.length, skipped: this.listed(skips), skippedCount: skips.length };
  }

  removeMarkers(owner: string, p: RemoveMarkersParams): RemoveMarkersResult {
    const layer = this.byKey.get(key(owner, p.layerId));
    if (!layer) return { epoch: this.epoch, layerKnown: false, removed: 0 };
    let removed = 0; for (const id of p.ids) if (layer.markers.delete(id)) removed++;
    if (removed) this.changed();
    return { epoch: this.epoch, layerKnown: true, removed };
  }

  // `cleared` counts the sub-layers dropped.
  clearLayer(owner: string, p: ClearLayerParams): ClearLayerResult {
    let cleared = 0;
    for (const l of this.ownerLayers(owner)) if (p.layerId === undefined || l.layerId === p.layerId) { this.byKey.delete(key(owner, l.layerId)); cleared++; }
    if (cleared) this.changed();
    return { epoch: this.epoch, cleared };
  }

  expire(): number {
    const now = this.now(); let n = 0;
    for (const l of this.byKey.values()) {
      for (const [id, m] of l.markers) if (m.expiresAt <= now) { l.markers.delete(id); n++; }
      for (const [id, r] of l.routes) if (r.expiresAt <= now) { l.routes.delete(id); n++; }
    }
    if (n) this.changed();
    return n;
  }

  nextExpiry(): number | null {
    let t = Infinity;
    for (const m of this.markers()) t = Math.min(t, m.expiresAt);
    for (const r of this.routes()) t = Math.min(t, r.expiresAt);
    return Number.isFinite(t) ? t : null;
  }

  private layerOrder(): Layer[] {   // the layer panel's order
    return [...this.byKey.values()].sort(byLayer);
  }
  layers(): LayerView[] {
    const live = (m: Map<string, { expiresAt: number }>): number => { const now = this.now(); let n = 0; for (const x of m.values()) if (x.expiresAt > now) n++; return n; };   // a read never counts an expired entry (the timer may not have run)
    return [...this.byKey.values()].map(l => ({ owner: l.owner, layerId: l.layerId, label: l.label, markers: live(l.markers), routes: live(l.routes) }))
      .sort(byLayer);
  }
  // Reads skip what the clock says has expired, whether or not the expiry timer ran yet (a sleeping machine, a clock jump).
  *markers(): Iterable<StoredMarker> { const now = this.now(); for (const l of this.byKey.values()) for (const m of l.markers.values()) if (m.expiresAt > now) yield m; }
  *routes(): Iterable<StoredRoute> { const now = this.now(); for (const l of this.byKey.values()) for (const r of l.routes.values()) if (r.expiresAt > now) yield r; }
  /** The areas of every sub-layer that has some (they go with their sub-layer: replaced by its next setLayer, dropped by clearLayer, gone with the store). */
  *areas(): Iterable<StoredAreas> { for (const l of this.layerOrder()) if (l.areas) yield l.areas; }
  areasOf(owner: string, layerId: string): StoredAreas | undefined { return this.byKey.get(key(owner, layerId))?.areas; }
  markersAt(idx: number): StoredMarker[] { return [...this.markers()].filter(m => m.idx === idx).sort((a, b) => b.at - a.at); }
}
