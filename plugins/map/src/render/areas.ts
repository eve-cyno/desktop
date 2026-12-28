// System areas on the canvas (design/board-map-areas-2026-11-14b.html): each system of an area is a soft disc around its node in one of five steps of a heat, cool or
// diverging scale. Pure functions: the scale and the draw order are decided here, the pass is drawn by `drawAreas` into the static cache, under the gates.
import { indexOf } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import type { AreaItem } from '../contract/types.js';
import type { StoredAreas } from '../logic/layers.js';
import { isDrawable, toScreen } from './camera.js';
import type { Camera } from './camera.js';
import type { MapStyle } from './style.js';
import { sceneHas } from './views.js';
import type { Scene } from './views.js';

/** The board's `canvas numbers:` for areas. */
export const AREA = { k: 0.6, rMin: 8, rMax: 22, core: 0.45, alpha: 0.75, steps: 5, halo: 1 } as const;

type Scale = StoredAreas['scale'];
const PREFIX: Record<Scale, string> = { heat: 'heat', cool: 'cool', diverging: 'div' };
/** The token of step `step` (1..5) of a scale. */
export const stepToken = (scale: Scale, step: number): string => `--map-${PREFIX[scale]}-${step}`;

/** The domain [lo, hi] of a scale: the call's min and max, else the values' own range; diverging is symmetric around 0 (the larger of |lo| and |hi|). */
export function domainOf(scale: Scale, values: readonly number[], min?: number, max?: number): [number, number] {
  const lo = min ?? (values.length ? Math.min(...values) : 0), hi = max ?? (values.length ? Math.max(...values) : 0);
  if (scale === 'diverging') { const m = Math.max(Math.abs(lo), Math.abs(hi)); return [-m, m]; }
  return [lo, hi];
}
/** The step 1..5 of a value: clamped into the domain, five equal bins. A domain of zero width gives step 5 (heat, cool) or 3 (diverging). */
export function stepOf(v: number, d: readonly [number, number], scale: Scale): number {
  if (d[1] <= d[0]) return scale === 'diverging' ? 3 : AREA.steps;
  const t = (Math.min(Math.max(v, d[0]), d[1]) - d[0]) / (d[1] - d[0]);
  return Math.min(AREA.steps, 1 + Math.floor(t * AREA.steps));
}
/** The disc radius in css px: area-k times the median on-screen gate distance, within area-r-min and area-r-max. */
export function areaRadius(medianNnPx: number): number {
  const r = Number.isFinite(medianNnPx) && medianNnPx > 0 ? AREA.k * medianNnPx : 0;
  return Math.min(AREA.rMax, Math.max(AREA.rMin, r));
}
/** A number as the consumer sent it, at most one decimal; a diverging value above zero carries a plus. */
export function formatValue(v: number, scale: Scale): string {
  const s = String(Math.round(v * 10) / 10);
  return scale === 'diverging' && v > 0 ? `+${s}` : s;
}

export interface Shade { idx: number; step: number; value: number; label?: string; text?: string }
/** The shaded systems of one sub-layer in draw order (ascending strength: value, or |value| for diverging), and the scale's domain. A system id the pack does not know and a
 *  system the map does not draw get no disc; a system in two items takes the later item. */
export function shadesOf(u: Universe, a: StoredAreas): { shades: Shade[]; domain: [number, number] } {
  const hit = memo.get(a);
  if (hit && hit.u === u) return hit.r;
  const byIdx = new Map<number, AreaItem>();
  for (const item of a.items) for (const id of item.ids) { const i = indexOf(u, id); if (i >= 0 && u.drawn[i]) byIdx.set(i, item); }
  const domain = domainOf(a.scale, [...byIdx.values()].map(it => it.value), a.min, a.max);
  const strength = (v: number): number => (a.scale === 'diverging' ? Math.abs(v) : v);
  const shades: Shade[] = [...byIdx].map(([idx, it]) => ({ idx, value: it.value, step: stepOf(it.value, domain, a.scale), ...(it.label === undefined ? {} : { label: it.label }), ...(it.text === undefined ? {} : { text: it.text }) }))
    .sort((p, q) => strength(p.value) - strength(q.value) || p.idx - q.idx);
  const r = { shades, domain }; memo.set(a, { u, r });
  return r;
}
const memo = new WeakMap<StoredAreas, { u: Universe; r: { shades: Shade[]; domain: [number, number] } }>();   // one StoredAreas is immutable: the hover card and the legend ask again and again

/** `#rrggbb` (or `#rgb`) as an rgba() string; any other colour text is returned as it is (the fade then keeps the colour's own alpha). */
function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1];
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${alpha})`;
}

/** One pass per sub-layer, in layer-panel order: a radial gradient disc per shaded system of the scene, alpha area-alpha from the centre to area-core x r, then fading to 0 at r. */
export function drawAreas(ctx: CanvasRenderingContext2D, u: Universe, s: Scene, c: Camera, st: MapStyle, list: readonly StoredAreas[]): void {
  if (!list.length || !isDrawable(c)) return;
  const r = areaRadius(s.medianNN * c.scale);
  for (const a of list) {
    const grads = new Map<number, CanvasGradient>();   // r is one value per pass, so a gradient depends on the step alone; built centred at 0,0 and reused for every disc
    for (const sh of shadesOf(u, a).shades) {
      if (!sceneHas(s, sh.idx)) continue;
      const [x, y] = toScreen(c, u.x2[sh.idx], u.y2[sh.idx]);
      if (x < -r || y < -r || x > c.width + r || y > c.height + r) continue;
      let g = grads.get(sh.step);
      if (!g) {
        const col = st.areaColors[stepToken(a.scale, sh.step)];
        g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        g.addColorStop(0, withAlpha(col, AREA.alpha)); g.addColorStop(AREA.core, withAlpha(col, AREA.alpha)); g.addColorStop(1, withAlpha(col, 0));
        grads.set(sh.step, g);
      }
      ctx.save(); ctx.translate(x, y);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }
}

/** The system indices a list of areas shades (a node there gets the ground ring of area-halo px). */
export function shadedSet(u: Universe, list: readonly StoredAreas[]): Set<number> {
  const out = new Set<number>(); for (const a of list) for (const sh of shadesOf(u, a).shades) out.add(sh.idx); return out;
}
