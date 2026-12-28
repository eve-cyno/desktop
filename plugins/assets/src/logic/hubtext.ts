// The words of a hub price: the hub's name, and the reason a price has its state under a hub basis. Pure: no store, no DOM. The texts are
// in strings.ts; the same reason is the cell tooltip, the legend row and (without the final period) the details line.
import { fmtAge, inSentence, type TimeOpts } from './format.js';
import type { HubKey, HubPriceCtx, UnitPrice } from './prices.js';
import { S49, S51 } from '../strings.js';

export const hubName = (key: HubKey): string => S49.hubs[key];

/** The reason of a price while a hub table is held, or null when the ESI texts apply (custom, blueprint copy, pending, or no hub table). */
export function hubReason(u: Pick<UnitPrice, 'state' | 'reason' | 'via'>, hub: HubPriceCtx | null | undefined, time: TimeOpts, staleHours: number): string | null {
  if (!hub || hub.table === null) return null;
  const name = hubName(hub.key);
  const via = u.via;
  if (via) {
    if (via.from === 'hub') {
      return u.state === 'stale'
        ? S51.stale(hubName(via.hub), via.side, inSentence(hub.table.asOf, time), staleHours)
        : S51.fresh(hubName(via.hub), via.side, fmtAge(hub.table.asOf, time.now));
    }
    return via.from === 'average' ? S51.fallbackAverage(hubName(via.hub), via.side) : S51.fallbackAdjusted(hubName(via.hub), via.side);
  }
  return u.state === 'missing' ? S51.missing(name) : null;
}

/** The same reason for the details panel: no final period (as the other details reasons are worded). */
export const noStop = (s: string): string => s.replace(/\.$/, '');
