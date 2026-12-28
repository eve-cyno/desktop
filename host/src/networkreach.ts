// What a running plugin's grant reaches: the one place the proxy, the page policy and the request filter (plugins.ts) take their origins from.
import type { Lan } from './egress'; // the type only: main never loads egress.js (PK-egress-not-in-main)
import type { Granted } from './grants';
import { canonicalOrigin, networkOrigin } from './manifest';
import type { ManifestV1 } from './manifest';
import { optionalOf } from './optional';

/**
 * `lan` comes from the manifest's localNetwork item and its grant, never from the origins:
 *  - `granted`: the item is asked for and on. Every granted origin counts.
 *  - `off`: the item is asked for and not on. The local origins stay in all three lists, so a request to one gets to the proxy, which refuses it
 *    with `not_granted`. A policy or filter without them would stop the request first, and the page could not learn the reason.
 *  - `none`: the manifest has no such item, whatever a permissions file says. Only https origins with a DNS name count.
 * An entry that no manifest could hold (a permissions file edited by hand) is dropped.
 */
export function networkReach(m: ManifestV1, g: Granted): { lan: Lan; origins: string[] } {
  const asks = optionalOf(m).localNetwork === true;
  const lan: Lan = !asks ? 'none' : g.flags.localNetwork === true ? 'granted' : 'off';
  const valid = (o: string): boolean => {
    try { return (asks ? networkOrigin(o, { local: true }) : canonicalOrigin(o)) === o; } catch { return false; }
  };
  return { lan, origins: g.network.filter(valid) };
}
