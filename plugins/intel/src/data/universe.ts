// A small decoder of the host's sde.universe pack (format 1): names, regions and gates. Intel needs the whole name table to match abbreviations,
// which a call per word to the map service could not give. Throws Error('pack format') on anything else.
export interface Universe {
  version: string;
  ids: Int32Array;
  names: string[];
  security: Float64Array;              // true security per system
  region: Int32Array;                  // region id per system
  adjStart: Int32Array; adj: Int32Array; // gate adjacency as index pairs in compressed form, neighbours ascending
  byId: Map<number, number>;           // system id -> index
  byName: Map<string, number>;         // lower-case name -> index
  regionNames: Map<number, string>;    // region id -> name
}

const FORMAT_ERROR = 'pack format';

function column<T>(v: unknown, n: number, kind: 'number' | 'string'): T[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(FORMAT_ERROR);
  for (const e of v) if (kind === 'string' ? typeof e !== 'string' : typeof e !== 'number' || !Number.isFinite(e)) throw new Error(FORMAT_ERROR);
  return v as T[];
}

export function decodeUniverse(bytes: Uint8Array, version: string): Universe {
  let p: any;
  try { p = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error(FORMAT_ERROR); }
  if (!p || typeof p !== 'object' || p.format !== 1 || !p.systems || typeof p.systems !== 'object' || !Array.isArray(p.systems.id)) throw new Error(FORMAT_ERROR);
  if (!Array.isArray(p.regions) || !Array.isArray(p.gates) || p.gates.length % 2) throw new Error(FORMAT_ERROR);
  const n: number = p.systems.id.length;
  const ids = column<number>(p.systems.id, n, 'number');
  const names = column<string>(p.systems.name, n, 'string');
  const region = column<number>(p.systems.region, n, 'number');
  const security = column<number>(p.systems.security, n, 'number');

  const lists: number[][] = Array.from({ length: n }, () => []);
  for (let g = 0; g < p.gates.length; g += 2) {
    const a = p.gates[g]; const b = p.gates[g + 1];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= n || b >= n || a === b) throw new Error(FORMAT_ERROR);
    lists[a].push(b); lists[b].push(a);
  }
  const adjStart = new Int32Array(n + 1); const flat: number[] = [];
  for (let i = 0; i < n; i++) {
    for (const w of [...new Set(lists[i])].sort((a, b) => a - b)) flat.push(w);
    adjStart[i + 1] = flat.length;
  }

  const regionNames = new Map<number, string>();
  for (const r of p.regions) {
    if (!Array.isArray(r) || typeof r[0] !== 'number' || typeof r[1] !== 'string') throw new Error(FORMAT_ERROR);
    regionNames.set(r[0], r[1]);
  }
  const byId = new Map<number, number>(); const byName = new Map<string, number>();
  for (let i = 0; i < n; i++) { byId.set(ids[i], i); byName.set(names[i].toLowerCase(), i); }
  return { version, ids: Int32Array.from(ids), names, security: Float64Array.from(security), region: Int32Array.from(region), adjStart, adj: Int32Array.from(flat), byId, byName, regionNames };
}
