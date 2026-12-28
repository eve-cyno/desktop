import { largestComponent } from '../logic/graph.js';
import type { RegionInfo, Universe } from './universe.js';

const FORMAT_ERROR = 'pack format';

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function column<T>(v: unknown, n: number, kind: 'number' | 'string' | 'numnull'): T[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(FORMAT_ERROR);
  for (const e of v) {
    if (kind === 'string' ? typeof e !== 'string' : kind === 'number' ? typeof e !== 'number' || !Number.isFinite(e) : e !== null && (typeof e !== 'number' || !Number.isFinite(e))) throw new Error(FORMAT_ERROR);
  }
  return v as T[];
}

/** Decodes universe.json (format 1) into the typed-array model. Throws Error('pack format') on anything else. */
export function decodePack(bytes: Uint8Array, version: string): Universe {
  let p: any;
  try { p = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error(FORMAT_ERROR); }
  if (!p || typeof p !== 'object' || p.format !== 1 || !p.systems || typeof p.systems !== 'object') throw new Error(FORMAT_ERROR);
  const s = p.systems;
  if (!Array.isArray(s.id)) throw new Error(FORMAT_ERROR);
  const n: number = s.id.length;
  const ids = column<number>(s.id, n, 'number'); const names = column<string>(s.name, n, 'string');
  const region = column<number>(s.region, n, 'number'); const constellation = column<number>(s.constellation, n, 'number');
  const security = column<number>(s.security, n, 'number');
  const px = column<number | null>(s.x2, n, 'numnull'); const py = column<number | null>(s.y2, n, 'numnull');
  const lx = column<number>(s.x, n, 'number'); const ly = column<number>(s.y, n, 'number'); const lz = column<number>(s.z, n, 'number');
  if (!Array.isArray(p.regions) || !Array.isArray(p.constellations) || !Array.isArray(p.gates) || p.gates.length % 2) throw new Error(FORMAT_ERROR);

  // CSR adjacency from the index pairs; neighbours ascending, duplicates dropped.
  const lists: number[][] = Array.from({ length: n }, () => []);
  for (let g = 0; g < p.gates.length; g += 2) {
    const a = p.gates[g]; const b = p.gates[g + 1];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= n || b >= n || a === b) throw new Error(FORMAT_ERROR);
    lists[a].push(b); lists[b].push(a);
  }
  const adjStart = new Int32Array(n + 1); const flat: number[] = [];
  for (let i = 0; i < n; i++) {
    const l = [...new Set(lists[i])].sort((a, b) => a - b);
    for (const w of l) flat.push(w);
    adjStart[i + 1] = flat.length;
  }
  const adj = Int32Array.from(flat);

  const x2 = new Float64Array(n).fill(NaN); const y2 = new Float64Array(n).fill(NaN);
  const placedOrig = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (px[i] !== null && py[i] !== null) { x2[i] = px[i] as number; y2[i] = py[i] as number; placedOrig[i] = 1; }

  // Median gate length over edges with both ends placed (world units).
  const lens: number[] = [];
  for (let i = 0; i < n; i++) for (let k = adjStart[i]; k < adjStart[i + 1]; k++) {
    const w = adj[k];
    if (w > i && placedOrig[i] && placedOrig[w]) lens.push(Math.hypot(x2[i] - x2[w], y2[i] - y2[w]));
  }
  const edgeMedian = median(lens);

  // one global median gate length (edgeMedian, over edges with both ends placed) serves every unplaced system; half of it is added to y.
  // A system without position2D: mean of its placed gate neighbours, plus half the median gate length on y, so it does not sit on a gate line. No placed neighbour: not drawn.
  for (let i = 0; i < n; i++) {
    if (placedOrig[i]) continue;
    let sx = 0; let sy = 0; let c = 0;
    for (let k = adjStart[i]; k < adjStart[i + 1]; k++) { const w = adj[k]; if (placedOrig[w]) { sx += x2[w]; sy += y2[w]; c++; } }
    if (c === 0) continue;
    x2[i] = sx / c; y2[i] = sy / c + edgeMedian / 2;
  }

  const inMain = largestComponent({ count: n, adjStart, adj });
  const drawn = new Uint8Array(n); let drawnCount = 0;
  for (let i = 0; i < n; i++) if (inMain[i] && Number.isFinite(x2[i])) { drawn[i] = 1; drawnCount++; } else { x2[i] = NaN; y2[i] = NaN; }

  const dl: number[] = [];
  for (let i = 0; i < n; i++) if (drawn[i]) for (let k = adjStart[i]; k < adjStart[i + 1]; k++) {
    const w = adj[k];
    if (w > i && drawn[w]) dl.push(Math.hypot(x2[i] - x2[w], y2[i] - y2[w]));
  }

  const pos3 = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) { pos3[i * 3] = lx[i]; pos3[i * 3 + 1] = ly[i]; pos3[i * 3 + 2] = lz[i]; }

  const regions = new Map<number, RegionInfo>();
  for (const r of p.regions) {
    if (!Array.isArray(r) || typeof r[0] !== 'number' || typeof r[1] !== 'string') throw new Error(FORMAT_ERROR);
    regions.set(r[0], { id: r[0], name: r[1], systems: [], drawn: false });
  }
  const constellations = new Map<number, { id: number; name: string; regionId: number }>();
  for (const c of p.constellations) {
    if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'string' || typeof c[2] !== 'number') throw new Error(FORMAT_ERROR);
    constellations.set(c[0], { id: c[0], name: c[1], regionId: c[2] });
  }
  const byId = new Map<number, number>(); const byName = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    byId.set(ids[i], i); byName.set(names[i].toLowerCase(), i);
    const r = regions.get(region[i]);
    if (r) { r.systems.push(i); if (drawn[i]) r.drawn = true; }
  }

  return {
    version, count: n, drawnCount,
    ids: Int32Array.from(ids), names, region: Int32Array.from(region), constellation: Int32Array.from(constellation), security: Float64Array.from(security),
    x2, y2, pos3, adjStart, adj, drawn, medianNN: median(dl), regions, constellations, byId, byName,
  };
}
