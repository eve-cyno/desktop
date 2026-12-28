// Where a character is docked. One read of `GET /characters/{id}/location` (no trailing slash) behind the optional scope
// esi-location.read_location.v1. Nothing is stored or logged here; the caller stores the structure or station id the user asked for.
import type { StructureEsi } from './prefill.js';

/** The optional scope the location read needs (plugin.json permissions.optional.esi). */
export const LOCATION_SCOPE = 'esi-location.read_location.v1';

/**
 * - `structure` / `station`: the id and the system of the place (a station needs the system to find its region);
 * - `in-space`: ESI names a system and no dock (the answer is cached 5 s, so right after docking it can still say this);
 * - `no-scope`: the optional scope is not granted (the caller asks for it);
 * - `no-token-scope`: the plugin holds the scope but the character's login does not (`not_permitted` thrown);
 * - `failed`: any other answer or error (403, 404, a bad body, a thrown error). A caller that wrapped the port in `slottedEsi` tells a
 *   refused slot from `failed` by the wait it reports.
 */
export type Docked =
  | { state: 'structure'; structureId: number; solarSystemId: number }
  | { state: 'station'; stationId: number; solarSystemId: number }
  | { state: 'in-space' }
  | { state: 'no-scope' | 'no-token-scope' | 'failed' };

const posId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** `esi.granted()` says whether LOCATION_SCOPE is held; `esi.get` reads on the caller's lane. A structure id wins over a station id. */
export async function readDocked(characterId: number, esi: StructureEsi): Promise<Docked> {
  try {
    if (!(await esi.granted())) return { state: 'no-scope' };
    const r = await esi.get(`/characters/${characterId}/location`);
    if (r.status !== 200 || typeof r.body !== 'object' || r.body === null) return { state: 'failed' };
    const b = r.body as Record<string, unknown>;
    if (!posId(b.solar_system_id)) return { state: 'failed' };
    if (posId(b.structure_id)) return { state: 'structure', structureId: b.structure_id, solarSystemId: b.solar_system_id };
    if (posId(b.station_id)) return { state: 'station', stationId: b.station_id, solarSystemId: b.solar_system_id };
    // An id that is present but not a positive safe integer is a bad body, not "in space".
    if (b.structure_id !== undefined || b.station_id !== undefined) return { state: 'failed' };
    return { state: 'in-space' };
  } catch (e) {
    return { state: typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'not_permitted' ? 'no-token-scope' : 'failed' };
  }
}
