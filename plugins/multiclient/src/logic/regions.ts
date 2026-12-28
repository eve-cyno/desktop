// Region tiling: lays a region's member thumbnails out in a grid inside the region rect. Pure and plain data, no DOM.
import type { OverlayKey, Rect, Region } from './types.js';
import { LIMITS } from './limits.js';

export interface RegionTiling {
  /** Tile rects for the members that fit, by overlay key (member order kept). */
  rects: Record<OverlayKey, Rect>;
  /** How many thumbnails the region holds at the smallest allowed size, up to the member count ("This region fits N thumbnails"). */
  fits: number;
  /** Members that do not fit, in order; they keep their own place. */
  unplaced: OverlayKey[];
}

type Grid = { cols: number; rows: number; tw: number; th: number; cw: number; ch: number };

/** The best cols x rows grid for k tiles: the biggest tile whose size is within sizeMin..sizeMax, or null when even the smallest tile does not fit. */
function bestGrid(w: number, h: number, k: number, aspect: number): Grid | null {
  let best: Grid | null = null;
  for (let cols = 1; cols <= k; cols++) {
    const rows = Math.ceil(k / cols);
    const cw = Math.floor(w / cols), ch = Math.floor(h / rows);
    const tw = Math.min(Math.floor(Math.min(cw, ch * aspect)), LIMITS.sizeMax.width, Math.floor(LIMITS.sizeMax.height * aspect));
    const th = Math.floor(tw / aspect + 1e-9);
    if (tw < LIMITS.sizeMin.width || th < LIMITS.sizeMin.height || th > ch) continue;
    if (best === null || tw > best.tw) best = { cols, rows, tw, th, cw, ch };
  }
  return best;
}

/**
 * Tiles `members` (in their order) into `region.rect`: a grid with 16:9 tiles centred in their cells, never below LIMITS.sizeMin
 * and never above sizeMax, no two overlapping. When not all members fit, the first `fits` are tiled and the rest are `unplaced`.
 */
export function regionRects(region: Region, members: readonly OverlayKey[], aspect = 16 / 9): RegionTiling {
  const { x, y, width, height } = region.rect;
  const out: RegionTiling = { rects: {}, fits: 0, unplaced: members.slice() };
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || members.length === 0) return out;
  for (let k = members.length; k >= 1; k--) {
    const g = bestGrid(width, height, k, aspect);
    if (g === null) continue;
    // Spread the grid over the region (the leftover is split evenly around it), tiles centred in their cells.
    const ox = Math.floor((width - g.cols * g.cw) / 2), oy = Math.floor((height - g.rows * g.ch) / 2);
    for (let i = 0; i < k; i++) {
      const col = i % g.cols, row = Math.floor(i / g.cols);
      out.rects[members[i]] = { x: x + ox + col * g.cw + Math.floor((g.cw - g.tw) / 2), y: y + oy + row * g.ch + Math.floor((g.ch - g.th) / 2), width: g.tw, height: g.th };
    }
    out.fits = k;
    out.unplaced = members.slice(k);
    return out;
  }
  return out;
}
