// Map motion, pure (board desktop-motion.html: the camera ease and cross-fade, the layer cross-fade). No DOM, no clock: the engine owns both, this file only decides.
// Durations are the board's tokens at Full: --dur-1 120 ms, --dur-2 180 ms, --dur-3 240 ms, --dur-cue 480 ms (the ring, marks.ts RING_MS). Reduced gives 120 ms cross-fades only
// (board "Levels": "Reduced: every change is a 120 ms cross-fade, no ring"); Off and the Map's own switch off give cuts.

/** The Map's motion mode: the host's level, with the "Animate the map" switch folded in. */
export type MapMotion = 'full' | 'reduced' | 'off';

export const DUR_1_MS = 120;   // --dur-1: every Reduced cross-fade
export const DUR_2_MS = 180;   // --dur-2: the cross-fade of a far target at Full (board sample: dur('--dur-2'))
export const DUR_3_MS = 240;   // --dur-3: the camera ease and the layer cross-fade at Full (board sample: dur('--dur-3'))

/** The board's thresholds: "cross-fade when ... the last rebuild took more than 32 ms". */
export const SLOW_REBUILD_MS = 32;
/** Near: the scale changes by at most 2x either way (board sample `z <= 2 && z >= .5`). */
export const NEAR_ZOOM = 2;
/** The widened cache of an ease may hold at most this many times the normal cache's pixel area: more is a cross-fade. */
export const WIDE_AREA_CAP = 2;
/** ... and its longest side (device px) stays under this, a size every canvas backend allocates; beyond it the move is a cross-fade (checked by the dpr 2 --perf rerun). */
export const MAX_CACHE_SIDE = 8192;

/**
 * The motion mode from the host's level (`ThemeInfo.motion`, null for a missing value: the page then follows the system) and the Map's own switch.
 * Level Off or the switch off is `off` (a cut); Reduced keeps the 120 ms cross-fades; only Full eases and rings.
 */
export function mapMotion(level: MapMotion | null, prefersReduced: () => boolean, switchOn: boolean): MapMotion {
  if (!switchOn || level === 'off') return 'off';
  if (level === 'reduced') return 'reduced';
  if (level === 'full') return 'full';
  return prefersReduced() ? 'reduced' : 'full';
}

/** Cubic in-out (board sample: `k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2`). */
export function easeInOutCubic(k: number): number {
  const x = k < 0 ? 0 : k > 1 ? 1 : k;
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** A camera as the ease sees it: the scale and the world point in the centre of the pane. */
export interface View { scale: number; cx: number; cy: number }

/** The camera between `a` and `b` at eased progress `e` in [0, 1]: the scale geometrically (a zoom feels even), the centre linearly (board sample). */
export function interpolate(a: View, b: View, e: number): View {
  return { scale: a.scale * Math.pow(b.scale / a.scale, e), cx: a.cx + (b.cx - a.cx) * e, cy: a.cy + (b.cy - a.cy) * e };
}

export interface MoveInput {
  from: View; to: View;
  pane: { width: number; height: number };   // css px
  bridgesOnScreen: boolean;                  // the user's jump bridge network is non-empty and the scene draws at least one of its arcs
  lastRebuildMs: number;                     // the larger of the last rebuild's time and the draw time of the frame that rebuilt
  sceneChanged: boolean;                     // a scene change is part of the same call (or still waits for its first frame): one cross-fade covers both
  widenedSide: number;                       // the longest side of that cache, device px
  widenedArea: number;                       // pixels of the cache an ease would need
  normalArea: number;                        // pixels of the normal cache
  motion: MapMotion;
}
export type Move = { mode: 'ease' | 'fade' | 'cut'; ms: number };

/** The near test of the board (`near`): within one pane of the centre on both axes and within 2x of the zoom either way. Inclusive: a target exactly one pane away is near. */
export function isNear(from: View, to: View, pane: { width: number; height: number }): boolean {
  const z = to.scale / from.scale;
  return Math.abs(to.cx - from.cx) * from.scale <= pane.width && Math.abs(to.cy - from.cy) * from.scale <= pane.height && z <= NEAR_ZOOM && z >= 1 / NEAR_ZOOM;
}

/** The mode of one camera move (strict): Off is a cut, Reduced a 120 ms cross-fade, Full an ease only when every condition holds, else a 180 ms cross-fade. */
export function chooseMove(i: MoveInput): Move {
  if (i.motion === 'off') return { mode: 'cut', ms: 0 };
  if (i.motion === 'reduced') return { mode: 'fade', ms: DUR_1_MS };
  const slow = i.lastRebuildMs > SLOW_REBUILD_MS;
  if (i.sceneChanged || i.bridgesOnScreen || slow || !isNear(i.from, i.to, i.pane) || i.widenedArea > WIDE_AREA_CAP * i.normalArea || i.widenedSide > MAX_CACHE_SIDE) return { mode: 'fade', ms: DUR_2_MS };
  return { mode: 'ease', ms: DUR_3_MS };
}

/** The layer cross-fade (board "Areas"): 240 ms at Full, 120 ms at Reduced, 0 (a cut) at Off. */
export function layerFadeMs(motion: MapMotion): number {
  return motion === 'full' ? DUR_3_MS : motion === 'reduced' ? DUR_1_MS : 0;
}
