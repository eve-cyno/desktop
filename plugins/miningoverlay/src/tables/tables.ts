import { ORES } from './ores.generated.js';
import { HULL_ROWS } from './hulls.generated.js';

export type Hull = { readonly name: string; readonly typeId: number; readonly capacity: number };

const volumes = new Map<string, number>(ORES.map((o) => [o.name, o.volume]));
const packed = new Map<string, number>(ORES.flatMap((o) => (o.compressed === undefined ? [] : [[o.name, o.compressed] as const])));
const byId = new Map<number, Hull>(HULL_ROWS.map((h) => [h.typeId, h]));

/** Hulls in name order. */
export const HULLS: readonly Hull[] = HULL_ROWS;

/** Volume in m3 per unit of an ore, ice or gas type; exact, case-sensitive name (what the game log prints). */
export const oreVolume = (name: string): number | undefined => volumes.get(name);

/** Volume in m3 per unit of the compressed form of a raw ore, ice or gas type (by its raw name); undefined when the SDE maps none. */
export const compressedVolume = (name: string): number | undefined => packed.get(name);

/** A hull with a general mining hold, by type id. */
export const hull = (typeId: number): Hull | undefined => byId.get(typeId);
