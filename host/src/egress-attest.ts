// API 1.33.0 (Industry): the egress attestation a provider gets with every service call. It names the declared
// paths by which the consumer could move what it gets out of the app, relative to the called provider. One pure function over the consumer's manifest.

import type { ManifestV1 } from './manifest';
import { declaredReach } from './grants';
import { sendOutPaths } from './windowsview';
import type { SendOutPath } from './windowsview';

/**
 * One way out, as `ServiceCallContext.egress` (1.33.0) names it: exactly the five of `canSendOut` (windowsview.ts). In-game chat, ESI fitting writes, the
 * clipboard and files are deliberately not paths (decided 2026-12-07): each fitting write is confirmed by the user on the host's confirm prompt, and the
 * clipboard and files are user-driven and local. Do not add them back.
 *
 * Decided 2026-12-08: images.typeIcon is not plugin egress; the side channel is accepted with bounds. Every plugin has the
 * `images` namespace (ALWAYS_GRANTED), so a plugin with no network can make the host fetch a picture from Fenris Creations' image server, and the
 * type ids it asks for could encode bits. It is no path because the host builds the URL to one fixed origin and the plugin only picks a key from a
 * closed public set: a published type id of the `sde.types` pack (27 589 ids), a variant of 3 and a size of 2, about 165k keys or 17.3 bits a request.
 * The one hard bound is the rate (typeicons.ts): per plugin a burst of 64 network fetches, then 8 a second, 4 in flight host-wide, and no
 * request at all while the "Item images" setting is off. The bound does not cover request timing, which also carries bits; the rate is per plugin,
 * so K plugins get K times it (host-wide only 4 in flight); the buckets are in memory, so an app restart gives a fresh burst. The cache is no
 * bound: the disk keeps about 4 096 files (swept every 256 writes) of the ~165k keys and evicts the oldest write first; a failed cache write
 * fetches again; and a failed fetch is asked again when its negative-cache entry expires (404 after 24 h, other failures after 60 s), and a plugin
 * can pick ids that 404. So a key can leave the machine more than once in 30 days. Selftest: SV-egress-images.
 */
export type EgressPath = SendOutPath;

/** Every path, sorted: what a provider is told when the host cannot read the consumer's manifest (fail closed: unknown is never "cannot send out"). */
export const EGRESS_ALL: readonly EgressPath[] = Object.freeze(['account', 'ai', 'network', 'provides', 'services'] as EgressPath[]);

/**
 * The declared egress of consumer `m` for a call to a provider that serves the interfaces `served` says yes to, sorted, no duplicates.
 * - Read from the manifest (required and optional items together, `declaredReach`), never from the grant: a grant can widen later without a new version.
 * - `account`, `ai`, `network`, `provides`, `services` are `canSendOut`'s own ways out (`sendOutPaths`), with `services` relative to the provider: an interface
 *   the called provider serves itself is no way out when that provider asks.
 * - No other path: in-game chat (`chatlogs`), ESI fitting writes, the clipboard and files are not egress (see `EgressPath`).
 */
export function egressOf(m: ManifestV1, served: (iface: string) => boolean): EgressPath[] {
  const paths: EgressPath[] = sendOutPaths(declaredReach(m), (m.contributes.services?.length ?? 0) > 0, served);
  return [...new Set(paths)].sort();
}
