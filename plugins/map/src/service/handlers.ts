// The service handlers of `evecyno.map`. The host has already checked every call against the contributed schemas; the checks here
// guard what a schema cannot promise (non-finite numbers, unknown ids) and keep the error codes to bad_params, not_found, unavailable.
import type { ServiceCallContext, ServicesNamespace } from '@eve-cyno/plugin-api';
import { IFACE, METHODS } from '../contract/types.js';
import type { ClearConnectionsResult, DistancesParams, DistancesResult, Leg, RouteParams, RouteResult, SetConnectionsParams, SetConnectionsResult, SystemInfo, SystemRef, SystemsWithinParams, SystemsWithinResult } from '../contract/types.js';
import { SHIP_SIZES, THERA_ID, type ConnectionStore } from '../logic/connections.js';
import { band, displaySecurity, findByName, indexOf, neighbours } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import { within } from '../logic/graph.js';
import { LIMITS } from '../logic/limits.js';
import type { LayerStore } from '../logic/layers.js';
import { distancesFrom, findRouteDetailed, THERA_SECURITY } from '../logic/route.js';
import type { BridgeMap } from '../logic/route.js';

const fail = (code: 'bad_params' | 'not_found' | 'unavailable', message: string): never => { throw { code, message }; };

/** number -> indexOf, string -> findByName; unknown -> throw not_found 'system'. */
export function resolveRef(u: Universe, ref: SystemRef): number {
  let i = -1;
  if (typeof ref === 'number') { if (!Number.isFinite(ref)) fail('bad_params', 'bad system'); i = indexOf(u, ref); }
  else if (typeof ref === 'string') i = findByName(u, ref);
  else fail('bad_params', 'bad system');
  return i < 0 ? fail('not_found', 'system') : i;
}

// Rejects NaN and infinities anywhere in the params (JSON cannot carry them, but the port may hand over a structured clone).
function finite(v: unknown, depth = 0): void {
  if (typeof v === 'number') { if (!Number.isFinite(v)) fail('bad_params', 'number not finite'); return; }
  if (v === null || typeof v !== 'object' || depth > 8) return;
  for (const x of Object.values(v)) finite(x, depth + 1);
}

/** The trust gate for connections: the host's attestation that the consumer is bundled or the official first-party install.
 *  Only the boolean `true` counts; a missing ctx or a ctx without `firstParty` (a host older than API 1.32) is not trusted. */
export const TRUST_MESSAGE = 'connections are accepted only from built-in or first-party plugins';
export function trustedForConnections(ctx: Partial<ServiceCallContext> | undefined): boolean {
  return ctx?.builtIn === true || ctx?.firstParty === true;
}

const leg = (u: Universe, i: number, bridge = false, wormhole = false, sig?: string): Leg => i === u.count
  // Thera is the virtual node `u.count` of a route with connections
  ? { id: THERA_ID, name: 'Thera', security: THERA_SECURITY, band: 'null', wormhole: true, ...(sig === undefined ? {} : { sig }) }
  : { id: u.ids[i], name: u.names[i], security: displaySecurity(u.security[i]), band: band(u.security[i]), ...(bridge ? { bridge: true as const } : {}), ...(wormhole ? { wormhole: true as const } : {}), ...(sig === undefined ? {} : { sig }) };

export function registerHandlers(services: Pick<ServicesNamespace, 'handle'>, deps: { store: () => LayerStore | null; universe: () => Universe | null; loading?: () => Promise<void> | null; jumpBridges?: () => BridgeMap | null; connections?: () => ConnectionStore | null;
  /** The Map's saved avoid list and Zarzakh switch: route and distances follow them, so a consumer's answer is the route the Map itself shows. */
  rules?: () => Promise<{ avoid: readonly number[]; throughZarzakh: boolean }> }): void {
  const ready = (): { u: Universe; s: LayerStore } => {
    const u = deps.universe(); const s = deps.store();
    return u && s ? { u, s } : fail('unavailable', 'map data unavailable');
  };
  // `gate` runs before anything else, the load included, so an untrusted caller learns nothing about the map's state.
  const on = <P, R>(method: typeof METHODS[number], fn: (p: P, consumer: string, u: Universe, s: LayerStore, ctx: ServiceCallContext | undefined) => R, gate?: (ctx: ServiceCallContext | undefined) => void): void => {
    services.handle(IFACE, method, (params, consumer, ctx?: ServiceCallContext) => {
      gate?.(ctx);
      const run = (): R => {
        const { u, s } = ready();
        finite(params);
        return fn((params ?? {}) as P, consumer, u, s, ctx);
      };
      // A call that arrives while the pack is still loading (a cold start) waits for it; `unavailable` means a load that failed.
      if (!(deps.universe() && deps.store())) { const wait = deps.loading?.(); if (wait) return wait.then(run); }
      return run();
    });
  };

  type Saved = { avoid: number[]; through: boolean };
  const withRules = <R>(u: Universe, fn: (saved: Saved) => R): R | Promise<R> => {
    if (!deps.rules) return fn({ avoid: [], through: false });
    return deps.rules().then(r => fn({ avoid: r.avoid.map(id => indexOf(u, id)).filter(i => i >= 0), through: r.throughZarzakh }));
  };

  const connections = (): ConnectionStore => deps.connections?.() ?? fail('unavailable', 'map data unavailable');

  on('setLayer', (p: Parameters<LayerStore['setLayer']>[1], c, _u, s) => s.setLayer(c, p));
  on('updateMarkers', (p: Parameters<LayerStore['updateMarkers']>[1], c, _u, s) => s.updateMarkers(c, p));
  on('removeMarkers', (p: Parameters<LayerStore['removeMarkers']>[1], c, _u, s) => s.removeMarkers(c, p));
  on('clearLayer', (p: Parameters<LayerStore['clearLayer']>[1], c, _u, s) => s.clearLayer(c, p));

  on('route', (p: RouteParams, _c, u, s) => withRules(u, (saved): RouteResult => {
    if (p.type !== 'gate') fail('bad_params', 'route type jump is not available yet');
    const from = resolveRef(u, p.from); const to = resolveRef(u, p.to);
    if (p.maxShip !== undefined && !SHIP_SIZES.includes(p.maxShip)) fail('bad_params', 'maxShip is not a ship size');
    // The stored connections of every source (the map's, not the caller's own): only with `useConnections`, and only sets that are not stale.
    // `stale` in the answer means "some source's set was too old to use", even when another source's fresh set made the route (contract 1.3.0, types.ts).
    const store = p.useConnections === true ? connections() : null;
    const avoid = new Set<number>(saved.avoid);
    for (const id of (p.avoid ?? []).slice(0, LIMITS.avoid)) { const i = id === THERA_ID && store ? u.count : indexOf(u, id); if (i >= 0) avoid.add(i); }
    const none: RouteResult = { epoch: s.epoch, found: false, jumps: 0, legs: [], ...(store ? { plain: 0, stale: store.sources().some(x => x.stale), sources: [] } : {}) };
    avoid.delete(from); avoid.delete(to);   // the chosen ends are never avoided (the panel's rule)
    // The user's jump bridges only when the caller asks (`useJumpBridges`): a consumer's route does not change by itself.
    const jb = p.useJumpBridges === true ? deps.jumpBridges?.() ?? undefined : undefined;
    if (!store) {
      const r = findRouteDetailed(u, from, to, p.mode ?? 'fastest', avoid, jb, undefined, undefined, saved.through);
      return r ? { epoch: s.epoch, found: true, jumps: r.path.length - 1, legs: r.path.map((i, k) => leg(u, i, k > 0 && r.bridgeHops[k - 1])) } : none;
    }
    const cx = store.usable({ hidden: new Set(), ...(p.maxShip === undefined ? {} : { maxShip: p.maxShip }), ...(p.allowEol === undefined ? {} : { allowEol: p.allowEol }) });
    const r = findRouteDetailed(u, from, to, p.mode ?? 'fastest', avoid, jb, cx, store.time(), saved.through);
    if (!r) return none;
    const credits = new Map(store.sources().map(x => [x.consumer, x.credit]));
    const used = new Set<string>();
    const legs = r.path.map((i, k) => {
      const e = k > 0 ? r.wormholeEdges?.[k - 1] ?? null : null;
      if (e) used.add(credits.get(e.consumer) ?? e.consumer);
      return leg(u, i, k > 0 && r.bridgeHops[k - 1], e !== null, e?.sig);
    });
    return { epoch: s.epoch, found: true, jumps: r.path.length - 1, legs, plain: r.plain ?? r.path.length - 1, stale: store.sources().some(x => x.stale), sources: [...used].sort() };
  }));

  const info = (p: { id: number } | { name: string }, u: Universe, s: LayerStore): SystemInfo => {
    const i = resolveRef(u, 'id' in p ? p.id : (p as { name: string }).name);
    const region = u.regions.get(u.region[i]); const con = u.constellations.get(u.constellation[i]);
    return { epoch: s.epoch, id: u.ids[i], name: u.names[i], security: displaySecurity(u.security[i]), trueSecurity: u.security[i], band: band(u.security[i]),
      regionId: u.region[i], regionName: region?.name ?? '', constellationId: u.constellation[i], constellationName: con?.name ?? '',
      drawn: u.drawn[i] === 1, neighbours: Array.from(neighbours(u, i), n => u.ids[n]) };
  };
  on('system', (p: { id: number } | { name: string }, _c, u, s) => info(p, u, s));

  on('systemsWithin', (p: SystemsWithinParams, _c, u, s): SystemsWithinResult => {
    if (!Number.isInteger(p.jumps) || p.jumps < 0 || p.jumps > LIMITS.withinMaxJumps) fail('bad_params', 'jumps out of range');
    const center = resolveRef(u, p.id);
    const systems = [...within(u, center, p.jumps)].map(([i, jumps]) => ({ id: u.ids[i], jumps }))
      .sort((a, b) => a.jumps - b.jumps || a.id - b.id).slice(0, LIMITS.withinResult);
    return { epoch: s.epoch, center: u.ids[center], systems };
  });

  // 1.3.0: connections to Thera and Turnur, accepted only from built-in or first-party consumers.
  const trusted = (ctx: ServiceCallContext | undefined): void => { if (!trustedForConnections(ctx)) fail('bad_params', TRUST_MESSAGE); };
  on('setConnections', (p: SetConnectionsParams, c, _u, s): SetConnectionsResult => {
    if (typeof p.asOf !== 'number' || !Array.isArray(p.connections)) fail('bad_params', 'asOf and connections are required');
    return { epoch: s.epoch, ...connections().set(c, p) };
  }, trusted);
  on('clearConnections', (_p: Record<string, never>, c, _u, s): ClearConnectionsResult => ({ epoch: s.epoch, cleared: connections().clear(c) }), trusted);
  // 1.3.0: gate jump counts from one system to up to 256 others; open to every consumer, never lists Thera (it answers null for 31000005 like any id outside the pack).
  on('distances', (p: DistancesParams, _c, u, s) => withRules(u, (saved): DistancesResult => {
    if (!Array.isArray(p.to) || p.to.length > LIMITS.distanceTargets) fail('bad_params', `at most ${LIMITS.distanceTargets} targets`);
    const from = resolveRef(u, p.from);
    const jumps = distancesFrom(u, from, p.mode ?? 'fastest', new Set(saved.avoid), saved.through);
    return { epoch: s.epoch, distances: p.to.map(id => { const i = Number.isInteger(id) ? indexOf(u, id) : -1; return { to: id, jumps: i >= 0 && jumps[i] >= 0 ? jumps[i] : null }; }) };
  }));
}
