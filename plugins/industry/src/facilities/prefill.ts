// The facility prefill. Public data only: a system's security class and its NPC stations, from ESI through the gateway on
// lane 1 (the user is waiting). Also one structure by id, behind the optional scope esi-universe.read_structures.v1; its name is
// handed back for the screen only and never stored. Nothing here lists a character's or a corporation's structures.
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import type { Lane } from '../prices/gateway.js';
import type { Security } from './model.js';

/** The part of EsiGateway the prefill calls. */
export interface EsiLane { get(lane: Lane, params: EsiGetParams): Promise<EsiResult> }

/** First system id of the wormhole range. */
const WORMHOLE_FROM = 31_000_000;

/**
 * The security class of a system from ESI's `security_status`: at or below 0 is 'null', any positive status is 'low' or
 * 'high' (the game rounds a status in (0, 0.05) up to 0.1). 'high' is 0.5 and up after rounding to one decimal, half up, so 0.45 is
 * 'high'. The value is shifted by 10 and rounded to 6 decimals first so that 0.45 * 10 = 4.4999.. cannot land on the wrong side of the
 * tie. Wormhole systems are class 'null'; that this is how a wormhole system behaves for the structure
 * rigs is UNVERIFIED (w-space has its own multiplier, the engine takes 'null').
 */
export function securityClass(systemId: number, securityStatus: number): Security {
  if (systemId >= WORMHOLE_FROM) return 'null';
  const tenths = Math.floor(Number((securityStatus * 10).toFixed(6)) + 0.5);
  return tenths >= 5 ? 'high' : securityStatus > 0 ? 'low' : 'null';
}

export type StationInfo = { stationId: number; name: string };
/** `skipped` holds the stations ESI could not give (recorded, not fatal). */
export type SystemInfo = { systemId: number; security: Security; stations: StationInfo[]; skipped: number[] };

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

async function ask(g: EsiLane, characterId: number, path: string, what: string): Promise<Record<string, unknown>> {
  const r = await g.get(1, { characterId, path });
  if (r.status !== 200) throw new Error(`industry: ESI answered ${r.status} for ${what}`);
  return obj(r.body);
}

/**
 * Reads one system and, when `stations` is set (an NPC-station profile), its NPC stations; a structure profile asks for none. A station ESI
 * answers with an error for is recorded in `skipped` and the others go on; a station without a name keeps its id as the name.
 */
export async function readSystem(g: EsiLane, characterId: number, systemId: number, o: { stations: boolean }): Promise<SystemInfo> {
  const sys = await ask(g, characterId, `/universe/systems/${systemId}`, `system ${systemId}`);
  const status = sys.security_status;
  if (typeof status !== 'number') throw new Error(`industry: ESI gave no security_status for system ${systemId}`);
  const ids = o.stations && Array.isArray(sys.stations) ? sys.stations.filter((x): x is number => Number.isSafeInteger(x)) : [];
  const stations: StationInfo[] = [];
  const skipped: number[] = [];
  for (const stationId of ids) {
    try {
      const st = await ask(g, characterId, `/universe/stations/${stationId}`, `station ${stationId}`);
      stations.push({ stationId, name: typeof st.name === 'string' ? st.name : String(stationId) });
    } catch { skipped.push(stationId); }
  }
  return { systemId, security: securityClass(systemId, status), stations, skipped };
}

/** What a system's station answer says. An answer with no station is "none" only when no station read failed. */
export const stationsStatus = (i: SystemInfo): 'ok' | 'partial' | 'error' | 'none' =>
  (i.skipped.length === 0 ? (i.stations.length > 0 ? 'ok' : 'none') : i.stations.length > 0 ? 'partial' : 'error');

/** The optional scope the structure read needs (plugin.json permissions.optional.esi). */
export const STRUCTURE_SCOPE = 'esi-universe.read_structures.v1';

/** What the structure read needs: whether the optional scope is granted now, and an ESI read on the interactive lane. */
export interface StructureEsi { granted(): Promise<boolean>; get(path: string): Promise<EsiResult> }

/**
 * A structure read: its type, its system and its name, or a state. `name` is for the screen only; a caller never stores it.
 * - `no-scope`: the optional scope is not granted (the editor asks for it);
 * - `declined`: the user said no to the scope (set by the editor, never by this function);
 * - `forbidden`: ESI answered 403, the character is not on the structure's access list; a state, not an error;
 * - `no-token-scope`: the plugin holds the scope but the character's token does not (the read threw `not_permitted`); the user re-authorises it;
 * - `failed`: any other answer, a body without the two ids, or any other thrown error (rate limit, network).
 */
export type StructureRead = { structureTypeId: number; systemId: number; name: string } | { state: 'no-scope' | 'declined' | 'forbidden' | 'no-token-scope' | 'failed' };

const posId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** Reads one structure. Nothing it returns or throws carries the name except the `name` field of a success. */
export async function prefillStructure(structureId: number, esi: StructureEsi): Promise<StructureRead> {
  try {
    if (!(await esi.granted())) return { state: 'no-scope' };
    const r = await esi.get(`/universe/structures/${structureId}`);
    if (r.status === 403) return { state: 'forbidden' };
    if (r.status !== 200) return { state: 'failed' };
    const b = obj(r.body);
    if (!posId(b.type_id) || !posId(b.solar_system_id)) return { state: 'failed' };
    return { structureTypeId: b.type_id, systemId: b.solar_system_id, name: typeof b.name === 'string' ? b.name : '' };
  } catch (e) {
    return { state: typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'not_permitted' ? 'no-token-scope' : 'failed' };
  }
}
