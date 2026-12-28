// The listing admission (names, device-name ids): the `admit` the app passes to parseCatalog, in a module of its own so that the
// index tools (scripts/index-verify.mjs and index-build.mjs --head-from, through release-lib.mjs) apply the app's exact rule without the
// client's wiring (market/wire.ts and the client, installer and updater it pulls in). wire.ts re-exports it.
import type { Listing } from './indexformat';
import { nameAllowed } from './names';
import { isDeviceNameId } from './zipread';

/**
 * parseCatalog's `admit`: a listing whose id starts with a Windows device name (its folder could not exist there) or whose name or
 * author reads as the host's (unless the listing is first-party) is dropped from the catalog, for plugins and theme packages alike.
 */
export function listingAdmit(l: Listing): boolean {
  return !isDeviceNameId(l.id) && nameAllowed({ name: l.name, author: l.author }, 'market', l.firstParty === true) === true;
}
