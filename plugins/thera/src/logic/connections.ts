// The data service call and its answer. The page asks for every hub at once (hub "all", limit 50) and never sends a location: the jumps are counted on this machine.
import type { DataApiResult } from '@eve-cyno/plugin-api';

export interface Connection {
  hub: string; hubSignature: string; system: string; systemId: number; systemClass: string;
  security: number | null; sec: string | null; region: string; signature: string; wormholeType: string; maxShipSize: string;
  expiresAt: number; updatedAt: number | null; whExitsOutward: boolean | null;
}
export interface Snapshot { asOf: number; total: number; shown: number; connections: Connection[]; fetchedAt: number }
export type Outcome =
  | { kind: 'ok'; snap: Snapshot }
  | { kind: 'quota'; retryAfterSec: number | null }
  | { kind: 'key' }
  | { kind: 'unavailable' };

export const TOOL = 'get_thera_connections';
export const ARGS: Readonly<Record<string, unknown>> = Object.freeze({ hub: 'all', limit: 50 });

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const time = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

/** One row of the answer; a row without a hub, a hub signature, a system id or a readable expiry is dropped (the page cannot show it). */
export function parseConnection(raw: unknown): Connection | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const expiresAt = time(r.expires_at), systemId = num(r.system_id);
  const hub = str(r.hub), hubSignature = str(r.hub_signature);
  if (hub === '' || hubSignature === '' || systemId === null || expiresAt === null) return null;
  return {
    hub, hubSignature, system: str(r.system), systemId, systemClass: str(r.system_class), security: num(r.security),
    sec: typeof r.sec === 'string' ? r.sec : null, region: str(r.region), signature: str(r.signature), wormholeType: str(r.wormhole_type),
    maxShipSize: str(r.max_ship_size), expiresAt, updatedAt: time(r.updated_at), whExitsOutward: typeof r.wh_exits_outward === 'boolean' ? r.wh_exits_outward : null,
  };
}

/** A successful answer with no readable `data` is "unavailable" (the page keeps its last copy), never an empty list. */
export function parseSnapshot(data: unknown, now: number): Snapshot | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.connections)) return null;
  const connections = d.connections.map(parseConnection).filter((c): c is Connection => c !== null);
  const total = num(d.total) ?? connections.length;
  return { asOf: time(d.as_of) ?? now, total: Math.max(total, connections.length), shown: connections.length, connections, fetchedAt: now };
}

export function outcomeOf(r: DataApiResult, now: number): Outcome {
  if (r.ok) {
    const snap = parseSnapshot(r.data, now);
    return snap === null ? { kind: 'unavailable' } : { kind: 'ok', snap };
  }
  switch (r.reason) {
    case 'quota': return { kind: 'quota', retryAfterSec: typeof r.retryAfterSec === 'number' ? r.retryAfterSec : null };
    case 'key_required': case 'key_rejected': return { kind: 'key' };
    default: return { kind: 'unavailable' };
  }
}

export async function fetchConnections(call: (p: { tool: string; arguments: Record<string, unknown> }) => Promise<DataApiResult>, now: number): Promise<Outcome> {
  try {
    return outcomeOf(await call({ tool: TOOL, arguments: { ...ARGS } }), now);
  } catch (e) {
    // The host's own `rate_limited` rejection is the same condition as the service's quota.
    return (e as { code?: unknown } | null)?.code === 'rate_limited' ? { kind: 'quota', retryAfterSec: null } : { kind: 'unavailable' };
  }
}
