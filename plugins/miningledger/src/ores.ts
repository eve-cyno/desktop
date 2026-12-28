import { ORES } from './ores.generated.js';

export interface OreInfo { typeId: number; volume: number; group: 'ore' | 'ice' | 'gas';
  /** The Compressed form's type id: 1:1 with the ore (same portion size and reprocessing materials). Absent when there is none or it is not 1:1. */
  compressedId?: number }

const BY_NAME: ReadonlyMap<string, OreInfo> = new Map(
  ORES.map((o) => [o.name, { typeId: o.typeId, volume: o.volume, group: o.group, ...(o.compressedId === undefined ? {} : { compressedId: o.compressedId }) }] as const),
);

/** Exact, case-sensitive lookup by the ore name the game log prints. Trims nothing. */
export function oreInfo(name: string): OreInfo | null {
  return BY_NAME.get(name) ?? null;
}

/** Raw ore type id to its compressed type id, for the ores that have one (1:1, see the generator). */
export const COMPRESSED_PAIRS: ReadonlyMap<number, number> = new Map(
  ORES.flatMap((o) => (o.compressedId === undefined ? [] : [[o.typeId, o.compressedId] as const])),
);
