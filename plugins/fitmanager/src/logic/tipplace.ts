// Where the name tip of a ring slot goes (a tip must never cover a neighbouring marker). Pure geometry, no DOM: the editor view measures the boxes
// and writes the answer as two custom properties (px from the slot centre to the tip centre). The tip touches the slot box (a small gap) on the side that faces
// away from the ring centre first, then sweeps round the slot in 15 degree steps (nearest to outward first, the inward side last) and takes the first place that
// is inside the stage and clear of every other slot, the toggle and the overheat bar. When no place is clear (a crowded ring on a small stage) the place that covers the least
// is taken instead (empty chips cost little, filled chips and the controls much), so a tip is always shown while the stage can hold it.

/** `w`: what it costs to cover this box when no clear place exists (default: very high). */
export interface Box { l: number; t: number; r: number; b: number; w?: number }
export interface TipInput {
  /** The hot slot, the tip box size, and the stage content box (the tip must stay inside). */
  slot: Box; tip: { w: number; h: number }; stage: Box;
  /** Boxes the tip must not cover: the other slots, the mode toggle and its note, the overheat bar. */
  avoid: readonly Box[];
  /** Boxes a tip should keep off when it can (the tier labels): tried first, dropped when no place is clear of them. */
  soft?: readonly Box[];
  /** Angle of the slot on the ring in degrees (0 = straight up, clockwise): the outward direction. */
  angle: number;
  /** The most the tip may stand off its slot when no clear place exists, edge to edge in px (default 12). A tip never floats further: it covers an empty chip or the hull instead. */
  maxGap?: number;
}
/** `clear`: the tip covers nothing it should not. `show`: a place inside the stage exists (the least costly one when none is clear); only a stage too small for the tip hides it. */
export interface TipPlace { tx: number; ty: number; clear: boolean; show: boolean }

const GAP = 6, EDGE = 2, MARGIN = 0;
export const overlap = (a: Box, b: Box, m = 0): boolean => a.l < b.r + m && a.r > b.l - m && a.t < b.b + m && a.b > b.t - m;

export function placeTip(i: TipInput): TipPlace {
  const strict = place(i, [...i.avoid, ...(i.soft ?? [])]);
  if (strict.clear) return strict;
  const loose = i.soft === undefined || i.soft.length === 0 ? strict : place(i, i.avoid);
  return loose.clear ? loose : lastResort(i);
}

const BIG = 1_000;
const area = (a: Box, b: Box): number => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
const sweepOf = (): number[] => { const sweep: number[] = [0]; for (let k = 1; k <= 12; k++) sweep.push(k * 15, -k * 15); sweep.push(180); return sweep; };

/**
 * No clear place: the tip stays within `maxGap` of its slot (a tip that floats away from its chip names nothing) and covers what costs least there: an empty chip or the hull
 * before a filled chip, a filled chip before a control. Shown whenever a place inside the stage exists.
 */
function lastResort(i: TipInput): TipPlace {
  const slack = Math.max(0, (i.maxGap ?? 12) - GAP);
  const best = scan(i, [0, 1 / 3, 2 / 3, 1].map((k) => GAP + k * slack));
  return best === null ? { tx: 0, ty: (i.slot.b - i.slot.t) / 2 + i.tip.h / 2 + GAP, clear: false, show: false } : { tx: best.tx, ty: best.ty, clear: false, show: true };
}
interface Cand { cost: number; tx: number; ty: number }
/** The least costly place round the slot at each of the given gaps (edge to edge): what it covers (area times the box's weight) plus a small price per px of distance. */
function scan(i: TipInput, gaps: readonly number[]): Cand | null {
  const cx = (i.slot.l + i.slot.r) / 2, cy = (i.slot.t + i.slot.b) / 2, { w, h } = i.tip;
  const sw = i.slot.r - i.slot.l, sh = i.slot.b - i.slot.t;
  let best: Cand | null = null;
  for (const gap of gaps) for (const off of sweepOf()) {
    const a = (i.angle + off) * Math.PI / 180, dx = Math.sin(a), dy = -Math.cos(a);
    const tx = Math.abs(dx) < 1e-6 ? Infinity : (sw / 2 + w / 2 + gap) / Math.abs(dx), ty = Math.abs(dy) < 1e-6 ? Infinity : (sh / 2 + h / 2 + gap) / Math.abs(dy);
    const t = Math.min(tx, ty);
    const x = cx + dx * t, y = cy + dy * t;
    const box: Box = { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 };
    if (box.l < i.stage.l || box.r > i.stage.r || box.t < i.stage.t || box.b > i.stage.b) continue;
    if (overlap(box, i.slot, 2)) continue;
    let cost = Math.hypot(x - cx, y - cy) * 0.05;
    for (const a2 of i.avoid) cost += area(box, a2) * (a2.w ?? BIG);
    if (best === null || cost < best.cost - 1e-9) best = { cost, tx: x - cx, ty: y - cy };
  }
  return best;
}

function place(i: TipInput, avoid: readonly Box[]): TipPlace {
  const sw = i.slot.r - i.slot.l, sh = i.slot.b - i.slot.t;
  const cx = (i.slot.l + i.slot.r) / 2, cy = (i.slot.t + i.slot.b) / 2;
  const { w, h } = i.tip;
  const out = (deg: number): { x: number; y: number } => { const a = deg * Math.PI / 180; return { x: Math.sin(a), y: -Math.cos(a) }; };
  const clampTo = (v: number, lo: number, hi: number): number => (hi < lo ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  for (const off of sweepOf()) {
    const d = out(i.angle + off);
    const tx = Math.abs(d.x) < 1e-6 ? Infinity : (sw / 2 + w / 2 + GAP) / Math.abs(d.x);
    const ty = Math.abs(d.y) < 1e-6 ? Infinity : (sh / 2 + h / 2 + GAP) / Math.abs(d.y);
    const t = Math.min(tx, ty);
    let x = cx + d.x * t, y = cy + d.y * t;
    x = clampTo(x, i.stage.l + EDGE + w / 2, i.stage.r - EDGE - w / 2);
    y = clampTo(y, i.stage.t + EDGE + h / 2, i.stage.b - EDGE - h / 2);
    const box: Box = { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 };
    if (overlap(box, i.slot, 2)) continue;                                   // a clamp pushed it back onto the slot
    const inside = box.l >= i.stage.l && box.r <= i.stage.r && box.t >= i.stage.t && box.b <= i.stage.b;
    if (!inside) continue;
    if (!avoid.some((a) => overlap(box, a, MARGIN))) return { tx: x - cx, ty: y - cy, clear: true, show: true };
  }
  return { tx: 0, ty: sh / 2 + h / 2 + GAP, clear: false, show: false };
}
