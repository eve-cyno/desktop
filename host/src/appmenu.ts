// Product builds have no application menu: the default one carries accelerators (Ctrl+R reload, Ctrl+Shift+I developer tools, Ctrl+W close,
// F11 full screen) that would act on host and plugin windows. Test builds keep it (the modes drive pages that rely on none of it).
export function applyAppMenu(testBuild: boolean, menu: { setApplicationMenu(m: null): void }): boolean {
  if (testBuild) return false;
  menu.setApplicationMenu(null);
  return true;
}
