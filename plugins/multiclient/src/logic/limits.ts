// regions: bounded by the 64-overlay budget (every docked thumbnail is an overlay) and because regions are drawn on the settings page only; the UI reads this constant.
export const LIMITS = { profiles: 16, regions: 8, groups: 10, linked: 32, members: 64, chordsPerAction: 4, nameChars: 40, bindings: 64, sizeMin: { width: 192, height: 108 }, sizeMax: { width: 960, height: 540 }, opacity: [0.2, 1], highlightWidth: [1, 6], bandOpacity: [0, 100], outlineWidth: [0, 4], zoomFactor: [2, 10], slots: 32, badgeOverlays: 32 /* equal to slots: a frame layer only ever stacks over a thumbnail (a character's or a login spot's), so thumbnails + layers stay within the host's 64 */, overlays: 64, batch: 64 } as const;
/** The label band's default colour and opacity (percent); the one place the profile, the overlay page and the settings page read them from. */
export const BAND_DEFAULT = { bg: '#04060a', opacity: 92 } as const;
/** The label outline colour used when the width is above 0 and the colour is missing or invalid. */
export const OUTLINE_DEFAULT = { color: '#000000' } as const;
/** The colour box (shown instead of the live preview) default colour. */
export const PLACEHOLDER_DEFAULT = { color: '#0b0f16' } as const;
