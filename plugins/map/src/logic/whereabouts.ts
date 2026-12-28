// Where the characters are: per region (the Regions cards: up to three thumbnails and "+N") and per system (the map). Pure.
// A character in no drawn system, or one that needs a sign-in, is in no bucket: nothing is drawn for it. Order is the Characters box order (boxOrder):
// the followed one, then online by name, then offline by name, so an offline character never pushes an online one out of the visible three.
import type { CharRow } from '../app/characters.js';
import type { Universe } from '../data/universe.js';
import { boxOrder } from './follow.js';

export const SHOWN_PER_REGION = 3;

/** The rows that can be placed: a drawn system and a usable sign-in. */
function placed(rows: readonly CharRow[], followedId: number | null): CharRow[] {
  return boxOrder(rows, followedId).filter(r => r.systemIdx !== null && r.drawn && r.location.kind !== 'reauth');
}

export function charactersByRegion(rows: readonly CharRow[], u: Universe, followedId: number | null): Map<number, { shown: CharRow[]; more: number }> {
  const all = new Map<number, CharRow[]>();
  for (const r of placed(rows, followedId)) {
    const region = u.region[r.systemIdx as number];
    const list = all.get(region);
    if (list) list.push(r); else all.set(region, [r]);
  }
  const out = new Map<number, { shown: CharRow[]; more: number }>();
  for (const [region, list] of all) out.set(region, { shown: list.slice(0, SHOWN_PER_REGION), more: Math.max(0, list.length - SHOWN_PER_REGION) });
  return out;
}

/** Keyed by system index, as `Universe.byId` maps ids to indexes. */
export function charactersBySystem(rows: readonly CharRow[], followedId: number | null): Map<number, CharRow[]> {
  const out = new Map<number, CharRow[]>();
  for (const r of placed(rows, followedId)) {
    const list = out.get(r.systemIdx as number);
    if (list) list.push(r); else out.set(r.systemIdx as number, [r]);
  }
  return out;
}
