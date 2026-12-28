// The interactive-element selector sets of renderer/host/glue.css. One copy for the parity guard and the GUI checks;
// the guard pins glue.css to these strings.
export const POINTER_SELECTOR = '.btn, .ib, .qa, .tile:not(.dis):not(.consent), .ri, .chip, .snav .si, .stabs span, .mi, .pal .pr, .lk, .lnk, a[href], .tog, .rad, .opt, [role="button"], [role="checkbox"], [role="radio"], button, .tb .tb-b';
export const GRAB_SELECTOR = '.tgrip, .ogrip';
export const GRABBING_SELECTOR = 'html[data-tile-drag], html[data-tile-drag] *';
// The design lists `.dis`, but a disabled tile's body keeps the default cursor ("unchanged"): `.dis:not(.tile)` (divergence.md).
export const NOT_ALLOWED_SELECTOR = '.btn.dis, .opt.dis, .dis:not(.tile), [disabled], [aria-disabled="true"]';
// `:root { cursor: default }` is inherited, so an editable element needs its own text cursor (the sample showed a contenteditable div inherits `default`).
export const TEXT_SELECTOR = '.inp, input, textarea, [contenteditable]:not([contenteditable="false"])';
