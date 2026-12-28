// Decoder of the sde.universe pack, format 1 (host layout; adapted from plugins/intel/src/data/universe.ts). Systems and regions only: gates are not needed.
// Throws Error('pack format') on anything else.
export interface SystemInfo { name: string; regionId: number }
export interface Universe {
  version: string;
  systemCount: number;
  system(id: number): SystemInfo | undefined;
  systemByName(name: string): ({ id: number } & SystemInfo) | undefined;
  regionName(id: number): string | undefined;
  /** System ids, for the Name this place suggestions. */
  systemIds(): number[];
}

const FORMAT_ERROR = 'pack format';
const bad = (): never => { throw new Error(FORMAT_ERROR); };

function column(v: unknown, n: number, kind: 'number' | 'string'): any[] {
  if (!Array.isArray(v) || v.length !== n) return bad();
  for (const e of v) if (kind === 'string' ? typeof e !== 'string' : typeof e !== 'number' || !Number.isFinite(e)) return bad();
  return v;
}

export function decodeUniverse(bytes: Uint8Array, version?: string): Universe {
  let p: any;
  try { p = JSON.parse(new TextDecoder().decode(bytes)); } catch { return bad(); }
  if (!p || typeof p !== 'object' || p.format !== 1 || !p.systems || typeof p.systems !== 'object' || !Array.isArray(p.systems.id) || !Array.isArray(p.regions)) return bad();
  const n: number = p.systems.id.length;
  const ids = column(p.systems.id, n, 'number'), names = column(p.systems.name, n, 'string'), region = column(p.systems.region, n, 'number');
  const regionNames = new Map<number, string>();
  for (const r of p.regions) {
    if (!Array.isArray(r) || typeof r[0] !== 'number' || typeof r[1] !== 'string') return bad();
    regionNames.set(r[0], r[1]);
  }
  const byId = new Map<number, number>(), byName = new Map<string, number>();
  for (let i = 0; i < n; i++) { byId.set(ids[i], i); byName.set(names[i].toLowerCase(), i); }
  return {
    version: version ?? (typeof p.version === 'string' ? p.version : ''),
    systemCount: n,
    system(id) { const i = byId.get(id); return i === undefined ? undefined : { name: names[i], regionId: region[i] }; },
    systemByName(name) { const i = byName.get(name.toLowerCase()); return i === undefined ? undefined : { id: ids[i], name: names[i], regionId: region[i] }; },
    regionName(id) { return regionNames.get(id); },
    systemIds() { return [...ids]; },
  };
}
