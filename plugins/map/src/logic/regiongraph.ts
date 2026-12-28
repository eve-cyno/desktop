// The Regions graph (the Graph mode of the Regions tab, pages/regiongraph-view.ts): one pill per region and one line per pair of regions that gates join. The pills start
// where their regions are on the map and are then pushed apart until none overlaps another. Pure and deterministic: no DOM, no randomness, and the same input in the
// same box always gives the same picture.
import { band } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import type { Borders } from './borders.js';

/** The kind of space most of a region's drawn systems are in; a tie goes to the less secure kind. */
export type RegionType = 'high' | 'low' | 'null';
/** A region of the graph. `x`, `y`: the mean x2, y2 of its drawn systems (world units, y up, as the canvas places them). */
export interface GraphRegion { id: number; name: string; type: RegionType; x: number; y: number }
/** Two neighbouring regions (ids, a < b) and how many gates join them. */
export interface GraphLink { a: number; b: number; gates: number }
export interface GraphInput { regions: GraphRegion[]; links: GraphLink[] }
/** A placed pill: its centre and size in css px of the box. */
export interface Pill { id: number; name: string; type: RegionType; x: number; y: number; w: number; h: number }
export interface GraphLayout { width: number; height: number; pills: Pill[]; links: GraphLink[] }

export const PILL_H = 22, PILL_PAD = 9;
/** The room kept between two pills, across and down. */
export const GAP_X = 10, GAP_Y = 8;
const MARGIN = 10;
/** The smallest box the page lays the graph out in (pages/regiongraph-view.ts): the 66 pills of the pack fit there without overlapping; a smaller stage shows this box scaled down. */
export const MIN_W = 860, MIN_H = 560;
/** A name's width when the page cannot measure it: 12 px semi-bold text runs at most about 7.2 px a character. */
export const CHAR_W = 7.2;
/** The rounds of the main phase and the most rounds of the settling phase (lines off pills, without the pull to the map's place). Tuned by eye on the real pack at
 *  1100 x 800 (scratch renders, 2026-11-02): ROOM 2 spreads the empire core without scattering the rest; 5 of 161 lines still run under a pill there. */
const ITER = 240, SETTLE = 120;
/** ROOM: the distance (in pill sizes) below which two pills push apart. STEP, STEP2: the share of its way a pill steps off a line in each phase. ENDS: how much the line's ends give way. */
const ROOM = 2, STEP = 0.6, STEP2 = 0.5, ENDS = 0.3;

/** The regions the Regions list offers (those with a drawn system) and the region pairs a gate joins. */
export function graphInput(u: Universe, b: Borders): GraphInput {
  const regions: GraphRegion[] = [];
  for (const r of u.regions.values()) {
    let n = 0, sx = 0, sy = 0;
    const c = { high: 0, low: 0, null: 0 };
    for (const i of r.systems) if (u.drawn[i]) { n++; sx += u.x2[i]; sy += u.y2[i]; c[band(u.security[i])]++; }
    if (n === 0) continue;   // a region the map does not draw is not offered, as in the list
    const type: RegionType = c.null >= c.low && c.null >= c.high ? 'null' : c.low >= c.high ? 'low' : 'high';
    regions.push({ id: r.id, name: r.name, type, x: sx / n, y: sy / n });
  }
  regions.sort((p, q) => p.id - q.id);
  const shown = new Set(regions.map(r => r.id)), gates = new Map<string, GraphLink>();
  for (const g of b.all) {
    const a = u.region[g.here], c = g.thereRegion;
    if (a >= c || !shown.has(a) || !shown.has(c)) continue;   // every gate is listed from both ends: counted once, from the lower region id
    const k = `${a}:${c}`, l = gates.get(k);
    if (l) l.gates++; else gates.set(k, { a, b: c, gates: 1 });
  }
  const links = [...gates.values()].sort((p, q) => p.a - q.a || p.b - q.b);
  return { regions, links };
}

/** The width of a pill for this name: the text and the padding on both sides. */
export function pillWidth(name: string, textWidth?: (name: string) => number): number {
  const t = textWidth ? textWidth(name) : name.length * CHAR_W;
  return Math.ceil((Number.isFinite(t) && t > 0 ? t : name.length * CHAR_W) + 2 * PILL_PAD);
}

/** Whether two placed pills overlap once the gaps are kept (touching at exactly the gap is not an overlap). */
export function pillsOverlap(p: Pill, q: Pill, gapX = GAP_X, gapY = GAP_Y): boolean {
  return Math.abs(p.x - q.x) < (p.w + q.w) / 2 + gapX - 1e-6 && Math.abs(p.y - q.y) < (p.h + q.h) / 2 + gapY - 1e-6;
}

/**
 * Places the pills in a box of `width` x `height` css px (`textWidth`: the page's measure of a name, else CHAR_W a character). Each pill starts at its region's place on the
 * map, stretched to fill the box, and then, for a fixed number of rounds: it is pulled back toward that place; pills nearer than ROOM times their size push each other
 * apart (the crowded empire core spreads out); a pill that a line of two other regions runs under steps off the line; overlapping pills are pushed apart along the
 * axis that needs the smaller share of their size; every pill stays inside the box. A settling phase then only moves pills off lines and apart, and a last pass only
 * separates overlaps, until there are none (or the box is too small to hold them all). O(n^2 + n x links) a round: about 30 ms for the 66 regions of the pack.
 */
export function layoutGraph(input: GraphInput, opts: { width: number; height: number; textWidth?: (name: string) => number }): GraphLayout {
  const W = Math.max(1, opts.width), H = Math.max(1, opts.height);
  const rs = [...input.regions].sort((p, q) => p.id - q.id), n = rs.length;
  const w = rs.map(r => pillWidth(r.name, opts.textWidth)), h = PILL_H;
  const at = new Map(rs.map((r, i) => [r.id, i]));
  const links = input.links.filter(l => at.has(l.a) && at.has(l.b) && l.a !== l.b).map(l => ({ a: Math.min(l.a, l.b), b: Math.max(l.a, l.b), gates: l.gates }))
    .sort((p, q) => p.a - q.a || p.b - q.b);
  const ends = links.map(l => [at.get(l.a)!, at.get(l.b)!] as const);

  // The anchors: the map's places stretched to the box on each axis (the graph is a schematic, so the two axes need not keep the map's proportions).
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const r of rs) { minX = Math.min(minX, r.x); maxX = Math.max(maxX, r.x); minY = Math.min(minY, r.y); maxY = Math.max(maxY, r.y); }
  const wMax = n ? Math.max(...w) : 0;
  const x0 = MARGIN + wMax / 2, x1 = W - MARGIN - wMax / 2, y0 = MARGIN + h / 2, y1 = H - MARGIN - h / 2;
  const lerp = (a: number, b: number, t: number): number => (b > a ? a + (b - a) * t : (a + b) / 2);
  const ax = rs.map(r => lerp(x0, x1, maxX > minX ? (r.x - minX) / (maxX - minX) : 0.5));
  const ay = rs.map(r => lerp(y0, y1, maxY > minY ? (maxY - r.y) / (maxY - minY) : 0.5));
  const px = ax.slice(), py = ay.slice();
  const clamp = (i: number): void => {
    const hx = w[i] / 2 + MARGIN, hy = h / 2 + MARGIN;
    px[i] = hx * 2 >= W ? W / 2 : Math.min(W - hx, Math.max(hx, px[i]));
    py[i] = hy * 2 >= H ? H / 2 : Math.min(H - hy, Math.max(hy, py[i]));
  };
  // Two pills overlap when they are closer than half their summed sizes plus the gap on both axes: one push apart, along the axis where the overlap is the smaller share.
  const separate = (i: number, j: number, gx: number, gy: number, share: number): boolean => {
    const dx = px[j] - px[i], dy = py[j] - py[i];
    const ox = (w[i] + w[j]) / 2 + gx - Math.abs(dx), oy = h + gy - Math.abs(dy);
    if (ox <= 0 || oy <= 0) return false;
    if (ox / (w[i] + w[j]) < oy / (2 * h)) { const s = (dx > 0 || (dx === 0 && j > i) ? 1 : -1) * ox * share; px[i] -= s; px[j] += s; }
    else { const s = (dy > 0 || (dy === 0 && j > i) ? 1 : -1) * oy * share; py[i] -= s; py[j] += s; }
    return true;
  };
  // A line between two other regions that runs under a pill (or within 3 px of it): the pill steps off the line and the line's ends give way a little the other way.
  const clear = (step: number): number => {
    let hits = 0;
    for (let e = 0; e < links.length; e++) {
      const [a, b] = ends[e], ex = px[b] - px[a], ey = py[b] - py[a], len2 = ex * ex + ey * ey;
      if (len2 < 1) continue;
      const len = Math.sqrt(len2), nx = -ey / len, ny = ex / len;
      for (let k = 0; k < n; k++) {
        if (k === a || k === b) continue;
        const t = ((px[k] - px[a]) * ex + (py[k] - py[a]) * ey) / len2;
        if (t <= 0 || t >= 1) continue;
        const d = (px[k] - px[a]) * nx + (py[k] - py[a]) * ny, need = Math.abs(nx) * w[k] / 2 + Math.abs(ny) * h / 2 + 3;
        if (Math.abs(d) >= need) continue;
        hits++;
        const s = (d > 0 || (d === 0 && k > a) ? 1 : -1) * (need - Math.abs(d)) * step;
        px[k] += nx * s; py[k] += ny * s;
        px[a] -= nx * s * ENDS * (1 - t); py[a] -= ny * s * ENDS * (1 - t); px[b] -= nx * s * ENDS * t; py[b] -= ny * s * ENDS * t;
      }
    }
    return hits;
  };

  for (let it = 0; it < ITER; it++) {
    const heat = 1 - it / ITER;
    // 1. back toward the map's place
    for (let i = 0; i < n; i++) { px[i] += (ax[i] - px[i]) * 0.04; py[i] += (ay[i] - py[i]) * 0.04; }
    // 2. room to breathe: pills nearer than ROOM times their size (in each axis's own units) push apart, more at the start
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const sx = (w[i] + w[j]) / 2 + GAP_X, sy = h + GAP_Y;
      const dx = (px[j] - px[i]) / sx, dy = (py[j] - py[i]) / sy, d = Math.hypot(dx, dy);
      if (d >= ROOM) continue;
      const f = (ROOM - d) * 0.12 * (0.3 + 0.7 * heat), ux = d > 1e-9 ? dx / d : 1, uy = d > 1e-9 ? dy / d : 0;
      px[i] -= ux * f * sx / 2; px[j] += ux * f * sx / 2; py[i] -= uy * f * sy / 2; py[j] += uy * f * sy / 2;
    }
    // 3. a line between two other regions must not run under a pill: the pill steps off it
    clear(STEP);
    // 4. no overlaps
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) separate(i, j, GAP_X, GAP_Y, 0.5);
    for (let i = 0; i < n; i++) clamp(i);
  }
  for (let it = 0; it < SETTLE; it++) {
    if (clear(STEP2) === 0) break;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) separate(i, j, GAP_X, GAP_Y, 0.5);
    for (let i = 0; i < n; i++) clamp(i);
  }
  // The last word is the overlap rule alone (the other rules can leave a pair a pixel short).
  for (let round = 0; round < 400; round++) {
    let moved = false;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (separate(i, j, GAP_X + 0.5, GAP_Y + 0.5, 0.5)) moved = true;
    for (let i = 0; i < n; i++) clamp(i);
    if (!moved) break;
  }
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  return { width: W, height: H, pills: rs.map((r, i) => ({ id: r.id, name: r.name, type: r.type, x: r2(px[i]), y: r2(py[i]), w: w[i], h })), links };
}
