import type { CharKey } from './types.js';
import { isProfileId } from './ids.js';

export const K = {
  index: 'profiles:index',
  active: 'active-profile',
  names: 'names',
  status: 'status-settings',
  /** Row 53: the saved outer rectangles of the EVE client windows. Per install, not part of any profile: never exported, imported or switched. */
  positions: 'client-positions',
  profile: (id: string) => `profile:${id}`,
  layout: (profileId: string, scope: 'flat' | CharKey) => `layout:${profileId}:${scope}`,
};

export function parseLayoutKey(k: string): { profileId: string; scope: 'flat' | CharKey } | null {
  if (typeof k !== 'string') return null;
  const m = /^layout:([^:]+):(flat|[0-9a-f]{32})$/.exec(k);
  return m && isProfileId(m[1]) ? { profileId: m[1], scope: m[2] } : null;
}
