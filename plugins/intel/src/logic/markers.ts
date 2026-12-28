// An entry to a map marker. Every string is built from table values only: ship names, counts, keywords. A pilot name cannot be told from free text reliably, so no
// substring of chat ever goes on the map. Limits from the map service: marker label 24, text and text2 200, at most 8 tags, count 0..9999.
import { classCounts, type ClassCount } from '../data/shipclass.js';
import type { Universe } from '../data/universe.js';
import type { ShipCount } from './parse.js';
import { TEXT_MAX } from './camps.js';
import { countOf, type SystemEntry } from './state.js';

export interface MapMarker {
  id: string; system: number; kind: 'report' | 'hostile' | 'info'; count: number;
  label?: string; text?: string; text2?: string; tags?: string[]; ships?: ClassCount[]; at: number; expiresAt: number;
}

/** A route of a sub-layer: system ids in order, each a gate neighbour of the previous one or one of the user's bridges. */
export interface MapRoute { id: string; type: 'gate'; legs: number[]; label?: string; expiresAt?: number }

/** The areas of a sub-layer (Map 1.2.0): one disc per system, coloured on a scale. Item `id` at most 64, `label` 40, `text` 400. */
export interface MapAreaItem { id: string; scope: 'system'; ids: number[]; value: number; label?: string; text?: string }
export interface MapAreas { legend: string; scale: 'heat' | 'cool' | 'diverging'; min?: number; max?: number; items: MapAreaItem[] }

const TAGS_MAX = 8;
const COUNT_MAX = 9999;

export const markerId = (systemId: number): string => `s${systemId}`;

/** `3 Hurricane, 2 Sabre`: largest first, cut at the map's text limit. */
export function shipsText(ships: Iterable<ShipCount>): string {
  let out = '';
  for (const s of [...ships].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))) {
    const item = s.count > 1 ? `${s.count} ${s.name}` : s.name;
    const next = out === '' ? item : `${out}, ${item}`;
    if (next.length > TEXT_MAX) break;
    out = next;
  }
  return out;
}

/** The kills of one system in the `kills` sub-layer: a word and a ring. `count` stays 0: the map adds counts on a system up, and a kill is no enemy there. */
export function killMarker(system: number, kills: number, at: number, expiresAt: number): MapMarker {
  return { id: `k${system}`, system, kind: 'report', count: 0, label: `${kills} ${kills === 1 ? 'kill' : 'kills'}`, at, expiresAt };
}

export function toMarker(e: SystemEntry, u: Universe): MapMarker {
  const system = u.ids[e.system];
  const base = { id: markerId(system), system, at: e.lastAt, expiresAt: e.expiresAt };
  const count = Math.min(countOf(e), COUNT_MAX);
  if (e.reports === 0) return { ...base, kind: 'report', count, label: `${count} in local` };
  const tags = [...e.flags].filter(f => f !== 'link').slice(0, TAGS_MAX);
  const notes: string[] = [...tags];
  if (e.localCount !== null) notes.push(`${e.localCount} in local`);
  const m: MapMarker = { ...base, kind: 'hostile', count, label: `+${count}` };
  const text = shipsText(e.ships.values());
  if (text !== '') m.text = text;
  const known = classCounts(e.ships.values());
  if (known.length > 0) m.ships = known;
  if (notes.length > 0) m.text2 = notes.join(', ');
  if (tags.length > 0) m.tags = tags;
  return m;
}
