// Packaged volumes of item types for hauling: public ESI `/universe/types/{id}` through the plugin's one gateway.
//   - `packaged_volume` when it is finite and above 0, else `volume` when it is finite and at least 0, in m3. A body with neither usable is
//     `null` (the type has no volume to haul), never a made-up 0 (0 would haul for free). A read that failed (rejected, a gateway refusal such
//     as rate_limited, or a status other than 200) is VOLUME_FAILED: a re-price refuses on it, the wizard treats it as null.
//   - Lane 1: the volumes are needed before a plan the user waits on, like the other interactive lookups (systems, stations).
//   - Session = the plugin's page session, one module map (like src/facilities/budget.ts): one read per type, kept until reload.
//     A failed read is not kept here, but the wizard asks each type once per price epoch, so a failed type is read again only after the epoch moves. Tests empty the map with resetVolumesForTests().
//   - The engine's pack knows the volume of every type a plan buys or hauls (ENGINE_CHUNK ids per call): ask it first, ESI only for what it leaves
//     out (a blueprint at 0, a type the pack does not list). An engine that is absent or rejects leaves every type to ESI.
//   - At most MAX_READS reads are out at once, the broker's slot count, so the wizard's other lane-1 jobs are not starved.
import type { Lane } from './gateway.js';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';

/** The part of the gateway this reader calls. */
export interface VolumeGateway { get(lane: Lane, p: EsiGetParams): Promise<EsiResult> }

const MAX_READS = 4;
const ENGINE_CHUNK = 5000;
const LANE: Lane = 1;

/** A type's read that failed, told apart from a body with no usable volume (null). */
export const VOLUME_FAILED = 'failed';
/** The answer for one type: the volume in m3, null when the body has none usable, VOLUME_FAILED when the read failed. */
export type VolumeAnswer = number | null | typeof VOLUME_FAILED;

/** The engine's volumes (m3) of the asked types; a type it leaves out is not in the map. */
export type VolumeEngine = (typeIds: readonly number[]) => Promise<ReadonlyMap<number, number>>;

/** One read per type per session: the held promise, dropped again when the read gives no volume (null or failed). */
const session = new Map<number, Promise<VolumeAnswer>>();

/** Tests only: empties the session map. */
export function resetVolumesForTests(): void {
  session.clear();
}

const volumeOf = (body: unknown): number | null => {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as { packaged_volume?: unknown; volume?: unknown };
  const p = b.packaged_volume, v = b.volume;
  if (typeof p === 'number' && Number.isFinite(p) && p > 0) return p;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
};

/** The packaged volume (m3) of each type, `null` where the body has none, VOLUME_FAILED where the read failed. `characterId` is the call's account (the host routes by it). */
export async function volumesOf(gateway: VolumeGateway, typeIds: readonly number[], characterId: number, engine?: VolumeEngine): Promise<Map<number, VolumeAnswer>> {
  const ids = [...new Set(typeIds)];
  if (engine !== undefined) {
    const ask = ids.filter((id) => !session.has(id));
    for (let i = 0; i < ask.length; i += ENGINE_CHUNK) {
      const chunk = ask.slice(i, i + ENGINE_CHUNK);
      const got = await engine(chunk).catch(() => new Map<number, number>());
      for (const id of chunk) {
        const v = got.get(id);
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) session.set(id, Promise.resolve(v));
      }
    }
  }
  const todo = ids.filter((id) => !session.has(id));
  // This call's own answers: a read that gave no volume leaves the session map, but its answer (null or failed) is still this call's.
  const held = new Map<number, Promise<VolumeAnswer>>(ids.flatMap((id) => { const h = session.get(id); return h === undefined ? [] : [[id, h] as const]; }));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let id = todo[next++]; id !== undefined; id = todo[next++]) {
      const read: Promise<VolumeAnswer> = gateway.get(LANE, { characterId, path: `/universe/types/${id}` })
        .then((r) => (r.status === 200 ? volumeOf(r.body) : VOLUME_FAILED), () => VOLUME_FAILED);
      session.set(id, read);
      held.set(id, read);
      if (typeof (await read) !== 'number') session.delete(id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_READS, todo.length) }, worker));
  const out = new Map<number, VolumeAnswer>();
  for (const id of ids) { const h = held.get(id); out.set(id, h === undefined ? VOLUME_FAILED : await h); }
  return out;
}
