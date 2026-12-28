import type { Scene } from './views.js';

/** The design board's label-min value (canvas spike: 1 % label collisions at 60 px). */
export const LABEL_MIN_PX = 60;

/** The dots board's dot-min-spacing: below it dots around a system would run into each other. */
export const DOT_MIN_SPACING = 22;

/** A node disc this big (radius in px) leaves room for dots whatever the neighbour spacing (a scene whose median is 0, e.g. systems drawn on top of each other, would never show them). */
export const DOT_MIN_DISC_R = 9;

/** Dots show when the scene's median neighbour distance on screen is at least dot-min-spacing, or the node disc itself is big enough. */
export function dotsVisible(medianNN: number, scale: number, discR = 0): boolean { return medianNN * scale >= DOT_MIN_SPACING || discR >= DOT_MIN_DISC_R; }

/** Labels show when the scene's median neighbour distance on screen is at least `minPx`. */
export function labelsVisible(scene: Scene, scale: number, minPx: number = LABEL_MIN_PX): boolean {
  return scene.medianNN * scale >= minPx;
}
