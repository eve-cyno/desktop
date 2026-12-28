// Version picks over a catalog listing, shared by the Marketplace UI calls (hostui/market.ts) and the screenshot cache (market/shots.ts).
// Kept apart from hostui/market.ts so the cache does not load the UI's grant, permission text and vault modules.
import * as semver from 'semver';
import type { Listing, ListingVersion } from './indexformat';

/** The newest version of a listing: the highest semver (not the position in the list). */
export function newestVersion(l: Listing): ListingVersion {
  let best = l.versions[0];
  for (const v of l.versions) if (semver.gt(v.version, best.version)) best = v;
  return best;
}
