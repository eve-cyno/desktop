// The exit markers for the Map (service `evecyno.map` 1.2.0, `setLayer`). One marker per shown K-space exit; the Map's data has no wormhole systems (those
// ids read `unknown_system`), so wormhole exits are left out here. Bounds are the Map's (plugins/map/README.md, "Shared bounds").
import type { Connection } from './connections.js';
import { isEol, spaceOf, typeLabel, lifeText, SIZE_SHORT } from './format.js';

export const LAYER_ID = 'thera';
export const LAYER_LABEL = 'Thera and Turnur';
export const MAX_MARKERS = 1000;
export const MAX_LIFE_MS = 30 * 60_000;

export interface MapMarker { id: string; system: number; kind: 'info'; label: string; text: string; text2: string; tags: string[]; expiresAt: number }

const cut = (s: string, n: number): string => (s.length <= n ? s : s.slice(0, n));
const hubName = (hub: string): string => (hub === '' ? '' : hub[0]!.toUpperCase() + hub.slice(1).toLowerCase());

/** The markers of the shown rows. `expiresAt` is the earlier of the connection's end and now + 30 min, so a closed page leaves nothing behind for long. */
export function buildMarkers(conns: readonly Connection[], now: number): MapMarker[] {
  const out: MapMarker[] = [];
  const ids = new Set<string>();
  for (const c of conns) {
    if (spaceOf(c) === 'wh') continue;
    if (!Number.isInteger(c.systemId) || c.systemId < 1 || c.systemId > 99_999_999) continue;
    const expiresAt = Math.min(c.expiresAt, now + MAX_LIFE_MS);
    if (expiresAt <= now) continue;
    // A system can appear from both hubs, so the id is the hub plus its signature (a duplicate id would fail the whole call).
    const id = cut(`${c.hub}-${c.hubSignature}`, 64);
    if (ids.has(id)) continue;
    ids.add(id);
    const size = SIZE_SHORT[c.maxShipSize.toLowerCase()];
    const tags = [cut(c.hub.toLowerCase(), 24)];
    if (isEol(c, now)) tags.push('eol');
    out.push({
      id, system: c.systemId, kind: 'info',
      label: cut(size === undefined ? hubName(c.hub) : `${hubName(c.hub)} · ${size}`, 24),
      text: cut(lifeText(c, now), 200),
      text2: cut(typeLabel(c), 200),
      tags: tags.filter(t => t.length >= 1),
      expiresAt,
    });
    if (out.length >= MAX_MARKERS) break;
  }
  return out;
}
