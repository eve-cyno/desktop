// GENERATED from host/shared/widthmode.ts by scripts/sync-shared.mjs: do not edit.
// The window width modes, pure and without imports: the host and the page both use them.

export type WidthMode = 'narrow' | 'g3' | 'g4';

/** Below 1200 DIP narrow, 1200-1599 g3, 1600 and up g4. */
export const modeFor = (width: number): WidthMode => (width < 1200 ? 'narrow' : width < 1600 ? 'g3' : 'g4');

/** How much the open rail takes from the main area: 200 px against 52 px closed. */
const RAIL_EXTRA = 148;

/** The main area's mode: the window's mode while the rail is closed, else the mode of the CSS width less what the open rail took. */
export const mainModeFor = (windowMode: WidthMode, railOpen: boolean, cssWidth: number): WidthMode => (railOpen ? modeFor(cssWidth - RAIL_EXTRA) : windowMode);
