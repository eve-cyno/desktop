import type { Band } from '../contract/types.js';

export interface RegionInfo { id: number; name: string; systems: number[] /* indices */; drawn: boolean }
export interface Universe {
  version: string; count: number; drawnCount: number;
  ids: Int32Array; names: string[]; region: Int32Array; constellation: Int32Array; security: Float64Array;   // true security
  x2: Float64Array; y2: Float64Array;          // world units after placement (NaN: not drawn)
  pos3: Float64Array;                          // [x, y, z] per system, light-years
  adjStart: Int32Array; adj: Int32Array;       // CSR gate adjacency, neighbours ascending
  drawn: Uint8Array; medianNN: number;         // world units, drawn systems
  regions: Map<number, RegionInfo>; constellations: Map<number, { id: number; name: string; regionId: number }>;
  byId: Map<number, number>; byName: Map<string, number>;   // lower-case name -> index
}

export function indexOf(u: Universe, id: number): number { return u.byId.get(id) ?? -1; }
export function findByName(u: Universe, name: string): number { return u.byName.get(name.toLowerCase()) ?? -1; }

/** The one-decimal value EVE shows. A system in (0, 0.05) shows 0.1, so it never reads as null-sec. */
export function displaySecurity(trueSec: number): number {
  if (trueSec > 0 && trueSec < 0.05) return 0.1;
  return Math.round(trueSec * 10) / 10 + 0;   // + 0 turns -0 into 0
}
export function band(trueSec: number): Band {
  const d = displaySecurity(trueSec);
  return d >= 0.5 ? 'high' : d > 0 ? 'low' : 'null';
}
export function neighbours(u: Universe, i: number): Int32Array { return u.adj.subarray(u.adjStart[i], u.adjStart[i + 1]); }
