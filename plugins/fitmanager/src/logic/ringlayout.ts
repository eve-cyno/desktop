// Where the ring slots sit. Pure geometry, no DOM.
// The high, mid and low slots share ONE band (radius .385 of the ring edge); the groups follow each other round the full circle with an equal gap between them,
// the high group centred on top. The rig slots have their own band (radius .215). A chip is as big as its band allows: never bigger than the board's .092 (main) or .07
// (rig) of the ring edge, and smaller when neighbours are close, so that no two chips overlap however many slots a hull has (7/7/7 and 8/8/8 included).
export type Tier = 'high' | 'mid' | 'low' | 'rig';
export interface RingLayout {
  /** Angle in degrees (0 = straight up, clockwise) of every slot, in slot order, per tier. */
  angles: Record<Tier, number[]>;
  /** Angle of the tier label (the middle of its group). */
  labels: Partial<Record<Tier, number>>;
  /** Angles of the subsystem slots (a strategic cruiser: Core first, at the top of the left arc); absent for a hull without subsystem slots, whose layout is then exactly the one it always had. */
  sub?: number[];
  /** Angle of the SUB label; present with `sub`. */
  subLabel?: number;
  /** Main-band chip edge as a fraction of the ring edge (rig chips are always RIG_BOX: a hull has three rig slots, 26 degrees apart at radius .215, which never crowd). */
  main: number;
}

export const MAIN_R = 0.385, RIG_R = 0.215, MAIN_BOX = 0.092, RIG_BOX = 0.07;
// The floor is only a guard against a zero edge: a hull with an absurd number of slots (an over-fit import) gets chips that fit rather than chips that overlap.
const MAIN_FLOOR = 0.02;
// Strategic cruisers: the subsystem slots sit on the main band, centred on the left (270 degrees), SUB_STEP apart, Core on top; SUB_CLEAR degrees stay free on each side of the block.
export const SUB_CENTRE = 270, SUB_STEP = 22, SUB_CLEAR = 8;
const STEP_MAX = 30, GAP_MIN = 14, RIG_STEP_MAX = 26, RIG_CENTRE = 252, SQUEEZE = 0.86;

const round1 = (v: number): number => Math.round(v * 10) / 10;
const at = (r: number, deg: number): [number, number] => { const a = deg * Math.PI / 180; return [r * Math.sin(a), -r * Math.cos(a)]; };

/** The biggest chip edge (fraction of the ring edge) that keeps every pair of chips on a band apart: two upright squares of edge s do not overlap when the larger of their centre offsets is at least s. */
export function chipFit(r: number, angles: readonly number[], max: number, floor: number): number {
  if (angles.length < 2) return max;
  const sorted = [...angles].sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!, b = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + 360;
    const [ax, ay] = at(r, a), [bx, by] = at(r, b);
    gap = Math.min(gap, Math.max(Math.abs(ax - bx), Math.abs(ay - by)));
  }
  return Math.max(floor, Math.min(max, gap * SQUEEZE));
}

/** The RIG label sits on the dotted track (radius .30) beside the rig slots; its angle is the one within 45 degrees of the rig group's middle that keeps it furthest from every chip (a low slot near 255 degrees would touch it at the middle). */
export const LABEL_W = 0.085, LABEL_H = 0.05, LABEL_R = 0.3;
export function rigLabelAngle(mainAngles: readonly number[], mainBox: number, rigAngles: readonly number[], rigBox: number): number {
  const chips = [...mainAngles.map((a) => ({ p: at(MAIN_R, a), s: mainBox })), ...rigAngles.map((a) => ({ p: at(RIG_R, a), s: rigBox }))];
  let best = RIG_CENTRE, bestGap = -Infinity;
  for (let d = 0; d <= 45; d++) for (const a of d === 0 ? [RIG_CENTRE] : [RIG_CENTRE - d, RIG_CENTRE + d]) {
    const [lx, ly] = at(LABEL_R, a);
    const gap = Math.min(...chips.map((c) => Math.max(Math.abs(c.p[0] - lx) - (c.s + LABEL_W) / 2, Math.abs(c.p[1] - ly) - (c.s + LABEL_H) / 2)));
    if (gap > bestGap + 1e-9) { bestGap = gap; best = a; }
  }
  return best;
}

const norm360 = (a: number): number => round1(((a % 360) + 360) % 360);

/** The layout of a hull with subsystem slots: the block of `sub` slots on the left arc, high / mid / low share the rest of the circle (256 degrees for four) with equal gaps. */
function ringLayoutSub(n: Record<Tier, number>, sub: number): RingLayout {
  const angles: Record<Tier, number[]> = { high: [], mid: [], low: [], rig: [] };
  const labels: Partial<Record<Tier, number>> = {};
  const half = (sub * SUB_STEP) / 2;
  const subAngles = Array.from({ length: sub }, (_v, i) => norm360(SUB_CENTRE + (half - SUB_STEP / 2) - i * SUB_STEP));
  const free = 360 - sub * SUB_STEP - 2 * SUB_CLEAR;
  const from = SUB_CENTRE + half + SUB_CLEAR;
  const main = (['high', 'mid', 'low'] as const).filter((t) => n[t] > 0);
  const total = main.reduce((s, t) => s + n[t], 0);
  if (total > 0) {
    const step = Math.min(STEP_MAX, (free - (main.length - 1) * GAP_MIN) / total);
    const gap = main.length > 1 ? (free - total * step) / (main.length - 1) : 0;
    let pos = from + (main.length > 1 ? 0 : (free - total * step) / 2);
    for (const t of main) {
      for (let i = 0; i < n[t]; i++) angles[t].push(norm360(pos + (i + 0.5) * step));
      labels[t] = norm360(pos + (n[t] * step) / 2);
      pos += n[t] * step + gap;
    }
  }
  if (n.rig > 0) {
    const step = Math.min(RIG_STEP_MAX, 120 / n.rig);
    for (let i = 0; i < n.rig; i++) angles.rig.push(round1(RIG_CENTRE + (i - (n.rig - 1) / 2) * step));
    labels.rig = RIG_CENTRE;
  }
  const mainAngles = [...angles.high, ...angles.mid, ...angles.low, ...subAngles];
  const main1 = chipFit(MAIN_R, mainAngles, MAIN_BOX, MAIN_FLOOR);
  if (n.rig > 0) labels.rig = rigLabelAngle(mainAngles, main1, angles.rig, RIG_BOX);
  return { angles, labels, main: main1, sub: subAngles, subLabel: SUB_CENTRE };
}

/** `sub`: the number of subsystem slots (4 for a strategic cruiser, else 0 or absent: the layout is then the one every other hull has). */
export function ringLayout(n: Record<Tier, number>, sub = 0): RingLayout {
  if (sub > 0) return ringLayoutSub(n, sub);
  const angles: Record<Tier, number[]> = { high: [], mid: [], low: [], rig: [] };
  const labels: Partial<Record<Tier, number>> = {};
  const main = (['high', 'mid', 'low'] as const).filter((t) => n[t] > 0);
  const total = main.reduce((s, t) => s + n[t], 0);
  if (total > 0) {
    const step = Math.min(STEP_MAX, (360 - main.length * GAP_MIN) / total);
    const gap = (360 - total * step) / main.length;
    let pos = 0;
    const start: Partial<Record<Tier, number>> = {};
    for (const t of main) { start[t] = pos; pos += n[t] * step + gap; }
    const first = main[0]!;
    const shift = -(start[first]! + (n[first] * step) / 2);                  // the first group (high when there is one) is centred on top
    for (const t of main) {
      const s0 = start[t]! + shift;
      for (let i = 0; i < n[t]; i++) angles[t].push(round1(s0 + (i + 0.5) * step));
      labels[t] = round1(s0 + (n[t] * step) / 2);
    }
  }
  if (n.rig > 0) {
    const step = Math.min(RIG_STEP_MAX, 120 / n.rig);
    for (let i = 0; i < n.rig; i++) angles.rig.push(round1(RIG_CENTRE + (i - (n.rig - 1) / 2) * step));
    labels.rig = RIG_CENTRE;
  }
  const mainAngles = [...angles.high, ...angles.mid, ...angles.low];
  const main1 = chipFit(MAIN_R, mainAngles, MAIN_BOX, MAIN_FLOOR);
  if (n.rig > 0) labels.rig = rigLabelAngle(mainAngles, main1, angles.rig, RIG_BOX);
  return { angles, labels, main: main1 };
}
