// The one rule for where a plugin page may navigate: only inside its own eve-plugin:// origin. Pure (no Electron).
// Used by the will-navigate guard only, which cancels everything else. It is NOT the trigger for page-change work: did-start-navigation
// fires before will-navigate and for navigations that never commit, and about:blank commits without will-navigate (see plugins.ts).
export function allowedPluginNavigation(url: string, pluginId: string): boolean {
  return url.startsWith(`eve-plugin://${pluginId}/`);
}
