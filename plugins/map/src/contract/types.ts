// The public contract of the service `evecyno.map` 1.3.0. The schemas in plugin.json carry the same shapes and bounds.
import type { ShipSize, SetResult } from '../logic/connections.js';
export type { Connection, ConnSkipCode, Hub, Policy as ConnectionPolicy, SetConnectionsParams, ShipSize } from '../logic/connections.js';
export const IFACE = 'evecyno.map';
export const IFACE_VERSION = '1.3.0';
export const METHODS = ['setLayer', 'updateMarkers', 'removeMarkers', 'clearLayer', 'route', 'system', 'systemsWithin', 'setConnections', 'clearConnections', 'distances'] as const;
export type MarkerKind = 'report' | 'hostile' | 'friendly' | 'ping' | 'status' | 'info';
export type SystemRef = number | string;                         // schema: { type: ['integer', 'string'], minimum: 1, minLength: 1, maxLength: STR.name }
/** Ship classes the map has a symbol for, the heaviest threat first. */
export const SHIP_CLASSES = ['dreadnought', 'carrier', 'battleship', 'battlecruiser', 'cruiser', 'destroyer', 'frigate', 'corvette', 'shuttle', 'freighter', 'industrialcommand', 'hauler', 'mining'] as const;
export type ShipClass = (typeof SHIP_CLASSES)[number];
export interface MarkerShips { class: ShipClass; count: number }
export interface Marker { id: string; system: number; kind: MarkerKind; count?: number; label?: string; text?: string; text2?: string; tags?: string[]; ships?: MarkerShips[]; at?: number; expiresAt?: number }
export interface RouteItem { id: string; type: 'gate' | 'jump'; legs: number[]; label?: string; expiresAt?: number }  // legs: system ids in order
export interface AreaItem { id: string; scope: 'system' | 'constellation' | 'region'; ids: number[]; value: number; label?: string; text?: string }
export interface Areas { legend: string; scale: 'heat' | 'cool' | 'diverging'; min?: number; max?: number; items: AreaItem[] }
export interface SetLayerParams { layerId: string; label: string; markers?: Marker[]; routes?: RouteItem[]; areas?: Areas }
export type SkipCode = 'unknown_system' | 'not_drawn' | 'expired' | 'limit' | 'bad_value';
export interface Skip { index: number; kind: 'marker' | 'route'; code: SkipCode }
export interface SetLayerResult { epoch: string; accepted: { markers: number; routes: number }; ignored: { areas: number; jumpRoutes: number }; skipped: Skip[]; skippedCount: number }
export interface UpdateMarkersParams { layerId: string; markers: Marker[] }
export interface UpdateMarkersResult { epoch: string; layerKnown: boolean; accepted: number; skipped: Skip[]; skippedCount: number }
export interface RemoveMarkersParams { layerId: string; ids: string[] }
export interface RemoveMarkersResult { epoch: string; layerKnown: boolean; removed: number }
export interface ClearLayerParams { layerId?: string }
export interface ClearLayerResult { epoch: string; cleared: number }
export type RouteMode = 'fastest' | 'safest';
export interface RouteParams { from: SystemRef; to: SystemRef; type: 'gate' | 'jump'; mode?: RouteMode; avoid?: number[]; ship?: number; jdc?: number; useJumpBridges?: boolean; useConnections?: boolean; maxShip?: ShipSize; allowEol?: boolean }  // ship: type id, jdc 0..5 (jump routes, not available yet); useJumpBridges: also use the user's jump bridge network (default false: gates only); useConnections: also use the stored Thera and Turnur connections (default false, 1.3.0); maxShip and allowEol override the pushing consumer's policy for this call
export type Band = 'high' | 'low' | 'null';
export interface Leg { id: number; name: string; security: number; band: Band; ly?: number; bridge?: true; wormhole?: true; sig?: string }  // security: one decimal, as EVE shows it
// legs from `from` to `to` inclusive. A leg entered by a wormhole has `wormhole: true`; `sig` is the signature in the system the pilot leaves. With `useConnections` the answer also has
// `plain` (jumps without the connection penalty), `stale` (some source's stored set was too old to use, whether or not another source's fresh set made the route) and `sources` (credits of the sets whose wormholes the route uses).
export interface RouteResult { epoch: string; found: boolean; jumps: number; legs: Leg[]; plain?: number; stale?: boolean; sources?: string[] }
export type SystemParams = { id: number } | { name: string };
export interface SystemInfo { epoch: string; id: number; name: string; security: number; trueSecurity: number; band: Band; regionId: number; regionName: string; constellationId: number; constellationName: string; drawn: boolean; neighbours: number[] }
export interface SystemsWithinParams { id: SystemRef; jumps: number }
export interface SystemsWithinResult { epoch: string; center: number; systems: { id: number; jumps: number }[] }  // ascending by jumps, then id
// 1.3.0: wormhole connections to Thera and Turnur. Only built-in or first-party consumers may set or clear them; bounds in CONN_LIMITS.
export interface SetConnectionsResult extends SetResult { epoch: string }
export type ClearConnectionsParams = Record<string, never>;
export interface ClearConnectionsResult { epoch: string; cleared: number }
// 1.3.0: gate jump counts from one system to many (no bridges, no connections); `jumps` is null for a system that cannot be reached or is not in the pack.
export interface DistancesParams { from: SystemRef; to: number[]; mode?: RouteMode }
export interface DistancesResult { epoch: string; distances: { to: number; jumps: number | null }[] }
