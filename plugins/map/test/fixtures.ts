// A small pack in the universe.json format 1, built from a spec. Defaults give one region, one constellation, no gates.
export interface TinySystem { id: number; name: string; region?: number; constellation?: number; security?: number; x2?: number | null; y2?: number | null }
export interface TinySpec {
  format?: number; systems?: TinySystem[]; gates?: [number, number][];   // gates: index pairs into systems
  regions?: [number, string][]; constellations?: [number, string, number][];
  dropColumn?: string;
}

export function tinyPack(spec: TinySpec = {}): Uint8Array {
  const sys = spec.systems ?? [];
  const col = <T>(f: (s: TinySystem, i: number) => T): T[] => sys.map(f);
  const systems: Record<string, unknown> = {
    id: col(s => s.id), name: col(s => s.name), region: col(s => s.region ?? 1), constellation: col(s => s.constellation ?? 1),
    security: col(s => s.security ?? 0.5),
    x2: col((s, i) => s.x2 === undefined ? i : s.x2), y2: col(s => s.y2 === undefined ? 0 : s.y2),
    x: col((_, i) => i), y: col(() => 0), z: col(() => 0),
  };
  if (spec.dropColumn) delete systems[spec.dropColumn];
  const pack = {
    format: spec.format ?? 1, id: 'sde.universe', version: 'tiny',
    regions: spec.regions ?? [[1, 'Region One']], constellations: spec.constellations ?? [[1, 'Constellation One', 1]],
    systems, gates: (spec.gates ?? []).flat(),
  };
  return new TextEncoder().encode(JSON.stringify(pack));
}
