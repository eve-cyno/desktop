// The canvas look: the tokens and numbers of the design board (plugin-map.html, `canvas tokens:` / `canvas numbers:`), read once from the computed style of the
// canvas element and again on a theme change. Nothing here touches the DOM, the caller passes the reader.
import { displaySecurity } from '../data/universe.js';
import { GATE_MIN_RATIO, RING_MIN_RATIO, liftContrast } from './contrast.js';

/** Exactly the board's `canvas tokens:` list, in the board's order (test/design.test.ts pins it against the snapshot). */
export const CANVAS_TOKENS: readonly string[] = [
  '--map-ground', '--map-gate', '--map-stub', '--map-node-high', '--map-node-low', '--map-node-null',
  '--map-sec-10', '--map-sec-09', '--map-sec-08', '--map-sec-07', '--map-sec-06', '--map-sec-05', '--map-sec-04', '--map-sec-03', '--map-sec-02', '--map-sec-01', '--map-sec-00',
  '--map-label', '--map-label-halo', '--map-ring', '--map-badge', '--map-badge-ink', '--map-route-consumer', '--map-route-user', '--map-hover',
  '--map-text-muted', '--map-text-dim',   // the follow mark when paused or offline (not in the first board)
  '--map-jb',   // jump bridge hops of the user's route (not in the first board: static/main.css, after the board's CSS)
];

/** The area ramps (board-map-areas-2026-11-14b.html, "areas CSS"): five steps per scale, step 1 the weakest. Kept apart from CANVAS_TOKENS, which pins the first board's list. */
export const AREA_SCALES = ['heat', 'cool', 'div'] as const;
/** The wormhole connection colours of the board (port H): the line, the Turnur hub, the end-of-life warning and its text. Read apart from CANVAS_TOKENS, which the first board pins. */
export const CONN_TOKENS: readonly string[] = ['--map-conn', '--map-conn-hub', '--map-warn', '--map-warn-text'];
export const AREA_TOKENS: readonly string[] = AREA_SCALES.flatMap(k => [1, 2, 3, 4, 5].map(n => `--map-${k}-${n}`));

/** The board's `canvas numbers:` (node-r=3 ring-w=2 gate-w=1 label-size=11 label-min=60; label-min is the canvas spike's value). */
export const NODE_R = 3, RING_W = 2, GATE_W = 1, LABEL_SIZE = 11, LABEL_MIN = 60;

/** The smallest dot (css px radius) and the share of the median gate distance on screen a dot may take: 0.35 leaves a gap between neighbouring stars. */
export const DOT_R_MIN = 0.8, DOT_R_SHARE = 0.35;
/** The radius of a system dot: a share of the on-screen median distance between gate neighbours, from DOT_R_MIN up to node-r. New Eden at fit (about 3 px between neighbours
 *  on a 900 x 600 stage) gets the minimum so 5228 stars stay apart; zoomed in, or in a window large enough, it reaches node-r. */
export function dotRadius(medianNnPx: number, nodeR: number): number {
  const r = Number.isFinite(medianNnPx) && medianNnPx > 0 ? medianNnPx * DOT_R_SHARE : 0;
  return Math.min(Math.max(nodeR, DOT_R_MIN), Math.max(DOT_R_MIN, r));
}

export interface MapStyle { colors: Record<string, string>; areaColors: Record<string, string>; connColors: Record<string, string>; nodeR: number; ringW: number; gateW: number; labelSize: number; labelMin: number; font: string; mono: string }

/** `get` answers a CSS custom property (or `--map-font-body`) of the canvas; an empty answer is a missing token. */
export function readStyle(get: (name: string) => string): MapStyle {
  const colors: Record<string, string> = {};
  for (const name of CANVAS_TOKENS) {
    const v = get(name).trim();
    if (!v) throw new Error(`style token ${name}`);
    colors[name] = v;
  }
  const areaColors: Record<string, string> = {};
  for (const name of AREA_TOKENS) {
    const v = get(name).trim();
    if (!v) throw new Error(`style token ${name}`);
    areaColors[name] = v;
  }
  const connColors: Record<string, string> = {};
  for (const name of CONN_TOKENS) {
    const v = get(name).trim();
    if (!v) throw new Error(`style token ${name}`);
    connColors[name] = v;
  }
  // The ring and the gate lines are the plugin's own colours, fixed per scheme, while the ground is the theme's: lift them to the contrast targets (render/contrast.ts).
  const ground = colors['--map-ground'], ink = colors['--map-label'];
  const ring0 = colors['--map-ring'];
  colors['--map-ring'] = liftContrast(ring0, ground, ink, RING_MIN_RATIO);
  if (colors['--map-badge'] === ring0) colors['--map-badge'] = colors['--map-ring'];   // the board gives the count badge the ring's colour: they stay one colour
  colors['--map-gate'] = liftContrast(colors['--map-gate'], ground, ink, GATE_MIN_RATIO);
  const font = get('--map-font-body').trim();
  if (!font) throw new Error('style token --map-font-body');
  const mono = get('--map-font-mono').trim() || font;   // count badges only; a theme without a mono font draws them in the body font
  return { colors, areaColors, connColors, nodeR: NODE_R, ringW: RING_W, gateW: GATE_W, labelSize: LABEL_SIZE, labelMin: LABEL_MIN, font, mono };
}

/**
 * The board's display-security rule: NN = max(0, round(display security x 10)), two digits, where the display security is the one-decimal value the service returns
 * (`displaySecurity` in data/universe.ts: a true security in (0, 0.05) shows as 0.1, -0 as 0.0). A negative security clamps to "00".
 */
export function secKey(trueSec: number): string {
  return String(Math.max(0, Math.round(displaySecurity(trueSec) * 10))).padStart(2, '0');
}
/** The token that colours a system of this true security when labels are on. */
export function secToken(trueSec: number): string { return `--map-sec-${secKey(trueSec)}`; }
