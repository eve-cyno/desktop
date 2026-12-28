// The model behind the region links panel and the border marks. Pure: names reach the view as raw pack strings, the view puts them in with textContent.
import type { Universe } from '../data/universe.js';
import type { Borders, BorderGate } from './borders.js';

export interface LinkGate { here: number; there: number; text: string; security: number }
export interface LinkGroup { regionId: number; name: string; secMin: number; secMax: number; count: number; gates: LinkGate[] }
export interface BorderMark { regionId: number; name: string; count: number; here: number; there: number; cluster: number }

/** Border systems of one neighbour closer than this (in median nearest-neighbour distances) share a mark. */
export const CLUSTER_NN = 6;

const regionName = (u: Universe, id: number): string => u.regions.get(id)?.name ?? '';

function groupsOf(b: Borders, regionId: number): Map<number, BorderGate[]> {
  const by = new Map<number, BorderGate[]>();
  for (const g of b.of(regionId)) { const l = by.get(g.thereRegion); if (l) l.push(g); else by.set(g.thereRegion, [g]); }
  return by;
}

export function linkGroups(u: Universe, b: Borders, regionId: number): LinkGroup[] {
  const out: LinkGroup[] = [];
  for (const [rid, gates] of groupsOf(b, regionId)) {
    const sec = gates.map(g => g.security);
    out.push({ regionId: rid, name: regionName(u, rid), secMin: Math.min(...sec), secMax: Math.max(...sec), count: gates.length,
      gates: gates.map(g => ({ here: g.here, there: g.there, text: `${u.names[g.here]} to ${u.names[g.there]}`, security: g.security })) });
  }
  return out.sort((a, c) => a.name.localeCompare(c.name) || a.regionId - c.regionId);
}

/** The `there` index of the gate whose own system is closest to the centre of `fromRegion` (drawn systems); ties go to the lower index. */
export function nearestBorder(u: Universe, g: LinkGroup, fromRegion: number): number {
  const r = u.regions.get(fromRegion);
  let cx = 0, cy = 0, n = 0;
  for (const i of r?.systems ?? []) if (u.drawn[i]) { cx += u.x2[i]; cy += u.y2[i]; n++; }
  if (n) { cx /= n; cy /= n; }
  let best = -1, bd = Infinity;
  for (const x of g.gates) {
    const d = n ? (u.x2[x.here] - cx) ** 2 + (u.y2[x.here] - cy) ** 2 : 0;
    if (d < bd || (d === bd && x.there < best)) { bd = d; best = x.there; }
  }
  return best;
}

/** One mark per neighbouring region and spatial cluster of its border systems. Marks beyond `max` (largest count first) are counted as regions not shown. */
export function borderMarks(u: Universe, b: Borders, regionId: number, max: number): { marks: BorderMark[]; overflowRegions: number } {
  const lim = CLUSTER_NN * u.medianNN, lim2 = lim * lim;
  const all: BorderMark[] = [];
  for (const [rid, gates] of groupsOf(b, regionId)) {
    const here = [...new Set(gates.map(g => g.here))];
    const parent = here.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) {
      if ((u.x2[here[i]] - u.x2[here[j]]) ** 2 + (u.y2[here[i]] - u.y2[here[j]]) ** 2 <= lim2) parent[find(i)] = find(j);
    }
    const clusters = new Map<number, number[]>();
    here.forEach((h, i) => { const r = find(i); const l = clusters.get(r); if (l) l.push(h); else clusters.set(r, [h]); });
    const list = [...clusters.values()].map(hs => {
      const set = new Set(hs);
      let cx = 0, cy = 0; for (const h of hs) { cx += u.x2[h]; cy += u.y2[h]; } cx /= hs.length; cy /= hs.length;
      let at = hs[0], bd = Infinity;
      for (const h of hs) { const d = (u.x2[h] - cx) ** 2 + (u.y2[h] - cy) ** 2; if (d < bd || (d === bd && h < at)) { bd = d; at = h; } }
      return { hs, at, there: (gates.find(g => g.here === at) ?? gates[0]).there, count: gates.filter(g => set.has(g.here)).length };
    }).sort((p, q) => p.at - q.at);
    list.forEach((c, k) => all.push({ regionId: rid, name: regionName(u, rid), count: c.count, here: c.at, there: c.there, cluster: k }));
  }
  all.sort((a, c) => c.count - a.count || a.name.localeCompare(c.name) || a.cluster - c.cluster);
  const marks = all.slice(0, Math.max(0, max));
  const shown = new Set(marks.map(m => m.regionId));
  const overflowRegions = new Set(all.filter(m => !shown.has(m.regionId)).map(m => m.regionId)).size;
  return { marks, overflowRegions };
}
