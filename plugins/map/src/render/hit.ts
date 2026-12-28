import type { Universe } from '../data/universe.js';
import type { Scene } from './views.js';

export const HIT_PX = 10;

/** Uniform grid over a scene's nodes for nearest-node queries in world units. */
export class HitGrid {
  private readonly cell: number;
  private readonly cells = new Map<string, number[]>();
  constructor(private readonly u: Universe, scene: Scene) {
    const b = scene.bounds, span = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    this.cell = scene.medianNN > 0 ? scene.medianNN : span > 0 ? span / 32 : 1;
    for (const i of scene.nodes) {
      const key = this.key(Math.floor(u.x2[i] / this.cell), Math.floor(u.y2[i] / this.cell));
      const list = this.cells.get(key);
      if (list) list.push(i); else this.cells.set(key, [i]);
    }
  }
  private key(cx: number, cy: number): string { return cx + ',' + cy; }
  /** Index of the nearest node within `maxWorld`, ties to the lower index; -1 when none. */
  nearest(wx: number, wy: number, maxWorld: number): number {
    if (!(maxWorld >= 0) || this.cells.size === 0) return -1;
    const r = Math.ceil(maxWorld / this.cell);
    const cx = Math.floor(wx / this.cell), cy = Math.floor(wy / this.cell);
    let best = -1, bestD = maxWorld * maxWorld;
    const visit = (list: number[] | undefined) => {
      if (!list) return;
      for (const i of list) {
        const dx = this.u.x2[i] - wx, dy = this.u.y2[i] - wy, d = dx * dx + dy * dy;
        if (d < bestD || (d === bestD && (best === -1 || i < best))) { best = i; bestD = d; }
      }
    };
    if ((2 * r + 1) * (2 * r + 1) > this.cells.size) { for (const list of this.cells.values()) visit(list); }
    else for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) visit(this.cells.get(this.key(x, y)));
    return best;
  }
}
