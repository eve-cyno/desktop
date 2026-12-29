// The Route danger model: the Map's route joined with the gates file, hop by hop. A hop is the step from legs[i] to legs[i+1]. Its leaving gate sits in legs[i] and
// leads to legs[i+1]; its arriving gate sits in legs[i+1] and leads back. The Map flags the leg a jump bridge ENTERS (plugins/map/README.md, `route`), so hop i is a bridge
// hop exactly when legs[i+1].bridge is set, and a bridge hop has no gate rows. The sentences are the data tool's (`rowText`); nothing here leaves the device.
import type { Universe } from '../data/universe.js';
import { CAMP_TTL_MS, STATE_WORD, TEXT_MAX, cutText, knownState, rowText, rowWindows, stateRank, wellFormed, windowPhrase, type RowNames, killTime } from './camps.js';
import type { GateRow, GatesNow, SystemRow } from './datasets.js';
import type { MapMarker, MapRoute } from './markers.js';

/** A leg of the Map's `route` answer, as far as this view reads it. */
export interface Leg { id: number; name?: string; security?: number; bridge?: boolean }

export interface HopDanger {
  index: number; from: number; to: number; bridge: boolean;
  leaving: GateRow | null; arriving: GateRow | null; system: SystemRow | null; rank: number;
}

/** The Map's limit on `avoid`. */
export const AVOID_MAX = 256;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The legs of a Map answer, or null when it is no route (not found, no legs, a leg without an id). One leg is a route of zero jumps (From equal to To). */
export function readLegs(r: unknown): Leg[] | null {
  const o = r as { found?: unknown; legs?: unknown } | null;
  if (o === null || typeof o !== 'object' || o.found !== true || !Array.isArray(o.legs) || o.legs.length < 1) return null;
  const legs: Leg[] = [];
  for (const l of o.legs as Record<string, unknown>[]) {
    if (l === null || typeof l !== 'object' || !finite(l.id)) return null;
    legs.push({ id: l.id, name: typeof l.name === 'string' ? l.name : undefined, security: finite(l.security) ? l.security : undefined, bridge: l.bridge === true });
  }
  return legs;
}

const gateKey = (a: number, b: number): string => `${a}>${b}`;
/** A gate row counts only when it is well formed and its state is one this reader knows (an unknown state ranks 0, below every threshold). */
function usable(g: unknown): g is GateRow { return wellFormed(g) && stateRank(g.state) > 0; }

export function routeDanger(legs: Leg[], g: GatesNow): { hops: HopDanger[]; worst: HopDanger | null } {
  const gates = new Map<string, GateRow>();
  for (const r of Array.isArray(g.gates) ? g.gates : []) if (usable(r)) gates.set(gateKey(r.system_id, r.to_system_id), r);
  const systems = new Map<number, SystemRow>();
  for (const s of Array.isArray(g.systems) ? g.systems : []) if (s !== null && typeof s === 'object' && finite(s.system_id) && finite(s.ship_kills_60m) && finite(s.pod_kills_60m)) systems.set(s.system_id, s);
  const hops: HopDanger[] = [];
  for (let i = 0; i + 1 < legs.length; i++) {
    const from = legs[i].id, to = legs[i + 1].id, bridge = legs[i + 1].bridge === true;
    const leaving = bridge ? null : (gates.get(gateKey(from, to)) ?? null);
    const arriving = bridge ? null : (gates.get(gateKey(to, from)) ?? null);
    const rank = Math.max(leaving === null ? 0 : stateRank(leaving.state), arriving === null ? 0 : stateRank(arriving.state));
    hops.push({ index: i, from, to, bridge, leaving, arriving, system: systems.get(to) ?? null, rank });
  }
  let worst: HopDanger | null = null;
  for (const h of hops) {
    if (h.rank === 0) continue;
    if (worst === null || h.rank > worst.rank || (h.rank === worst.rank && shipKills(h) > shipKills(worst))) worst = h;
  }
  return { hops, worst };
}

const ships60 = (r: GateRow | null): number => (r === null ? 0 : r.ship_kills_60m);
const shipKills = (h: HopDanger): number => Math.max(ships60(h.leaving), ships60(h.arriving));

/** The worse of the two gates of a hop (rank, then ship kills; the leaving gate on a tie), and the system it sits in. */
export function worseGate(h: HopDanger): { gate: GateRow; system: number; to: number } | null {
  const a = h.leaving, b = h.arriving;
  if (a === null && b === null) return null;
  if (b === null || (a !== null && (stateRank(a.state) > stateRank(b.state) || (stateRank(a.state) === stateRank(b.state) && a.ship_kills_60m >= b.ship_kills_60m)))) return { gate: a!, system: h.from, to: h.to };
  return { gate: b, system: h.to, to: h.from };
}

/**
 * The systems with a gate in one of the `states`, worst first (rank, ship kills in 60 min, system id), at most 256; `cut` counts those left out.
 * `except` keeps the route's own ends out: the Map answers "not found" when an end is in the list.
 */
export function avoidList(g: GatesNow, states: readonly string[], except: number[] = []): { ids: number[]; cut: number } {
  const worst = new Map<number, { rank: number; kills: number }>();
  for (const r of Array.isArray(g.gates) ? g.gates : []) {
    if (!usable(r) || !states.includes(r.state) || except.includes(r.system_id)) continue;
    const w = worst.get(r.system_id), rank = stateRank(r.state);
    if (w === undefined || rank > w.rank || (rank === w.rank && r.ship_kills_60m > w.kills)) worst.set(r.system_id, { rank, kills: r.ship_kills_60m });
  }
  const all = [...worst].sort((a, b) => b[1].rank - a[1].rank || b[1].kills - a[1].kills || a[0] - b[0]).map(e => e[0]);
  return { ids: all.slice(0, AVOID_MAX), cut: Math.max(0, all.length - AVOID_MAX) };
}

export interface HopNames { name: (id: number) => string; sec: (id: number) => number }
/** Names and true security of the systems of a route: the universe where it knows the system, the Map's leg otherwise. */
export function hopNames(u: Universe, legs: Leg[]): HopNames {
  const leg = (id: number): Leg | undefined => legs.find(l => l.id === id);
  return {
    name: id => { const i = u.byId.get(id); return i !== undefined ? u.names[i] : (leg(id)?.name ?? String(id)); },
    sec: id => { const i = u.byId.get(id); return i !== undefined ? u.security[i] : (leg(id)?.security ?? 0); },
  };
}

/** The gate sentence of a hop's worse gate, exactly the data tool's. */
export function hopText(h: HopDanger, g: GatesNow, n: HopNames): string | null {
  const w = worseGate(h);
  if (w === null) return null;
  const names: RowNames = { from: n.name(w.system), to: n.name(w.to), sec: n.sec(w.system) };
  return rowText(w.gate, names, g.generated_at, rowWindows(g));
}

/** `5 jumps, 1 by jump bridge. Worst hop 1: A > B, Likely camp.` */
export function headText(legs: Leg[], r: { hops: HopDanger[]; worst: HopDanger | null }, n: HopNames, windowS: number): string {
  const jumps = legs.length - 1, bridges = r.hops.filter(h => h.bridge).length;
  const first = `${jumps} ${jumps === 1 ? 'jump' : 'jumps'}${bridges > 0 ? `, ${bridges} by jump bridge` : ''}.`;
  if (r.worst === null) return `${first} No gate kills on this route in the last ${windowPhrase(windowS)}.`;
  const w = worseGate(r.worst)!;
  return `${first} Worst hop ${r.worst.index + 1}: ${n.name(r.worst.from)} > ${n.name(r.worst.to)}, ${STATE_WORD[knownState(w.gate.state)]}.`;
}

/** The column "In system, 60 min": the ships and pods killed in the system arrived in. */
export function systemText(h: HopDanger): string {
  const s = h.system;
  if (s === null || (s.ship_kills_60m === 0 && s.pod_kills_60m === 0)) return 'none';
  const ships = `${s.ship_kills_60m} ${s.ship_kills_60m === 1 ? 'ship' : 'ships'}`;
  return s.pod_kills_60m > 0 ? `${ships}, ${s.pod_kills_60m} ${s.pod_kills_60m === 1 ? 'pod' : 'pods'}` : ships;
}

/** The route and one `info` marker per gate system with a state on it, worst gate of the system winning, labelled with its hop, `at` the last kill of that gate. Each refresh renews `expiresAt`. */
export function dangerLayer(legs: Leg[], r: { hops: HopDanger[]; worst: HopDanger | null }, g: GatesNow, n: HopNames, nowMs: number): { markers: MapMarker[]; routes: MapRoute[] } {
  const expiresAt = nowMs + CAMP_TTL_MS;
  const by = new Map<number, { rank: number; marker: MapMarker }>();
  for (const h of r.hops) {
    const w = worseGate(h);
    if (w === null) continue;
    const rank = stateRank(w.gate.state);
    if (by.has(w.system) && by.get(w.system)!.rank >= rank) continue;
    const label = h === r.worst ? 'worst hop' : `hop ${h.index + 1}`;
    by.set(w.system, { rank, marker: { id: `d${w.system}`, system: w.system, kind: 'info', count: 0, label, text: cutText(hopText(h, g, n) ?? '', TEXT_MAX), at: killTime([w.gate.last_kill], nowMs), expiresAt } });
  }
  const label = `${n.name(legs[0].id)} to ${n.name(legs[legs.length - 1].id)}`.slice(0, 40);   // the Map's RouteItem.label limit
  return { markers: [...by.values()].map(v => v.marker), routes: legs.length < 2 ? [] : [{ id: 'danger', type: 'gate', legs: legs.map(l => l.id), label, expiresAt }] };
}
