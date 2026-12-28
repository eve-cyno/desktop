// The hover card's model: pure, so the view is glue. The newest five markers of a system, the rest as a count.
import type { Band, MarkerKind } from '../contract/types.js';
import { band, displaySecurity } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import type { StoredAreas, StoredMarker } from './layers.js';
import { formatValue, shadesOf } from '../render/areas.js';

export const CARD_ROWS = 5;

const KINDS: readonly MarkerKind[] = ['report', 'hostile', 'friendly', 'ping', 'status', 'info'];
/** The card puts the kind into an href and an attribute: only a known kind goes through, anything else reads as `info`. */
export function safeKind(kind: unknown): MarkerKind { return KINDS.includes(kind as MarkerKind) ? kind as MarkerKind : 'info'; }

/** Minutes and seconds (`0:24`, `12:05`), with hours past an hour (`1:02:03`). A negative age (a marker stamped in the future) reads `0:00`. */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

/** One sub-layer that shades the system: the swatch's scale and step, the layer's legend, the value as sent (one decimal at most) and "label: text" (either alone; neither: none). */
export interface AreaRow { scale: StoredAreas['scale']; step: number; legend: string; value: string; text?: string }
export function areaRows(u: Universe, list: readonly StoredAreas[], i: number): AreaRow[] {
  const rows: AreaRow[] = [];
  for (const a of list) {
    const sh = shadesOf(u, a).shades.find(x => x.idx === i);
    if (!sh) continue;
    const text = sh.label && sh.text ? `${sh.label}: ${sh.text}` : sh.label || sh.text;
    rows.push({ scale: a.scale, step: sh.step, legend: a.legend, value: formatValue(sh.value, a.scale), ...(text ? { text } : {}) });
  }
  return rows;
}

export interface Card {
  name: string; security: string; band: Band; region: string;
  markers: { kind: MarkerKind; label?: string; age: string; text?: string; text2?: string; tags: string[] }[];
  more: number;
  /** One row per shown sub-layer that shades the system, above the marker rows. */
  areas: AreaRow[];
}

export function cardModel(u: Universe, i: number, markers: StoredMarker[], now: number, areas: AreaRow[] = []): Card {
  const newest = [...markers].sort((a, b) => b.at - a.at || a.idx - b.idx).slice(0, CARD_ROWS);
  return {
    name: u.names[i], security: displaySecurity(u.security[i]).toFixed(1), band: band(u.security[i]), region: u.regions.get(u.region[i])?.name ?? '',
    markers: newest.map(m => ({ kind: safeKind(m.kind), label: m.label, age: formatAge(now - m.at), text: m.text, text2: m.text2, tags: m.tags ? [...m.tags] : [] })),
    more: Math.max(0, markers.length - CARD_ROWS), areas,
  };
}
