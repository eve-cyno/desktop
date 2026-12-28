// The CSS viewport (innerWidth x innerHeight) a plugin page really gets in the full view of the main window, per main window CONTENT size and text size.
// The numbers are MEASURED by the ui-views step (UI-slot-<w>x<h>-t<text>: the `.pv` rect in the main page, the view's DIP bounds, the plugin page's innerWidth x innerHeight)
// and ui-views FAILS when a measurement leaves this table by more than SLOT_TOLERANCE px, so a change of the host chrome (rail, header, frame) cannot leave it stale.
// The Fit manager step (FMR-why in testmode-fitmanager.ts) places its view at these sizes, so it tests the sheet at the real slot and not at the whole window.
// At text size 150 the main window cannot be smaller than MAIN_MIN x 1.5 = 1440x900 (measured: setContentSize 1280x720 and 960x600 both end at 1440x900), so both 150 rows are the same slot.
// `rail`: the left rail is expanded. It takes 148 CSS px more than the closed rail, at every text size.
export interface FullViewSlot { win: readonly [number, number]; text: number; rail?: boolean; css: readonly [number, number] }
export const slotName = (s: FullViewSlot): string => `${s.win[0]}x${s.win[1]}-t${s.text}${s.rail ? '-rail' : ''}`;
export const SLOT_TOLERANCE = 2;
export const FULL_VIEW_SLOTS: readonly FullViewSlot[] = [
  { win: [1280, 720], text: 100, css: [1192, 546] },
  { win: [1280, 720], text: 150, css: [873, 427] },
  { win: [960, 600], text: 100, css: [872, 426] },
  { win: [960, 600], text: 150, css: [873, 427] },
  { win: [1280, 720], text: 100, rail: true, css: [1044, 546] },
  { win: [1280, 720], text: 150, rail: true, css: [725, 427] },
  { win: [960, 600], text: 100, rail: true, css: [724, 426] },
  { win: [960, 600], text: 150, rail: true, css: [725, 427] },
];
