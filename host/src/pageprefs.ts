// webPreferences that depend on the kind of plugin page, and the occlusion switches (pure: selftest-hardening checks them without Electron).
// A plugin's MAIN page keeps its timers at full speed while its window is hidden (tray mode): Chromium otherwise throttles a hidden page's timers
// to once a minute after about 5 minutes, which made the multiclient status engine clear a chip up to a minute late (measured 66.9 s). An overlay
// page is visible while it exists, so it (and every host window) keeps the default.
//
// Except a built-in plugin that needs the Page Visibility API: with throttling off the page is never `hidden` (Electron ties the two together), so it cannot tell that its view is
// not shown. The map releases its drawing resources after 30 minutes hidden (plugins/map/src/app/suspend.ts); its timers (the expiry sweep) may run once a minute while hidden,
// which only delays the sweep: reads skip an expired marker by the clock.
export const VISIBILITY_AWARE: ReadonlySet<string> = new Set(['dev.evecyno.map']);
export function pageThrottling(main: boolean, builtInId?: string): { backgroundThrottling?: false } {
  return main && !(builtInId !== undefined && VISIBILITY_AWARE.has(builtInId)) ? { backgroundThrottling: false } : {};
}

// Chromium switches for windows that other windows cover. On Linux the multiclient frame layer (a transparent window with the same bounds, stacked
// over each thumbnail overlay) makes X11 occlusion tracking hide the overlay below it: its pages turn `hidden`, rAF and the thumbnail video stop,
// and a lone pointermove (Chromium sends it rAF-aligned) never reaches the page, so a drag whose button was lost never ended. A covered window keeps
// drawing on Linux in every build. A Windows test build turns native occlusion off, so the map's steps in test.ps1 see frames under other windows.
export function occlusionSwitches(platform: NodeJS.Platform, testBuild: boolean): ReadonlyArray<readonly [string] | readonly [string, string]> {
  if (platform === 'linux') return [['disable-backgrounding-occluded-windows']];
  if (platform === 'win32' && testBuild) return [['disable-features', 'CalculateNativeWinOcclusion']];
  return [];
}
