/**
 * The one narrow-layout threshold of the plugin, in px: the board's `@container (width < 480px)` rule in `static/style.css`. Below it the plugin root is "narrow"
 * (tab labels hidden, one-column sheets, taller tree rows). The scripts that mirror the rule (scope menu, contracts sheet focus, tree row heights) use this
 * constant; change the CSS rule and this value together.
 */
export const NARROW_PX = 480;
