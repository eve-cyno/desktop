// One word to a system. Structured names (with a digit or a hyphen, G95F-H) cannot be anything else, so they are `exact`. A plain-word name (Keba) can be
// a pilot or an English word, so it counts only inside a region the channel is trusted for; alone it is `ambiguous`. An abbreviation needs a digit or a
// hyphen and at least 3 characters.
import type { Universe } from '../data/universe.js';

export type Confidence = 'exact' | 'region' | 'ambiguous' | 'none';
export interface Resolved { index: number /* -1 unless exact or region */; confidence: Confidence; candidates: number[] }

const MIN_PREFIX = 3;
const structured = (name: string): boolean => /[0-9-]/.test(name);

/** Up to `max` system names that start with what was typed, in name order: the Local box's suggestions. */
export function suggestSystems(u: Universe, typed: string, max = 5): number[] {
  const t = typed.trim().toLowerCase();
  if (t === '') return [];
  const hits: number[] = [];
  for (let i = 0; i < u.names.length; i++) if (u.names[i].toLowerCase().startsWith(t)) hits.push(i);
  return hits.sort((a, b) => u.names[a].localeCompare(u.names[b])).slice(0, max);
}

export function resolveWord(u: Universe, word: string, trusted: ReadonlySet<number>): Resolved | null {
  const w = word.toLowerCase();
  const full = u.byName.get(w);
  if (full !== undefined) {
    if (structured(w)) return { index: full, confidence: 'exact', candidates: [full] };
    if (trusted.has(u.region[full])) return { index: full, confidence: 'region', candidates: [full] };
    return { index: -1, confidence: 'ambiguous', candidates: [full] };
  }
  if (w.length < MIN_PREFIX || !structured(w)) return null;
  const candidates: number[] = [];
  for (let i = 0; i < u.names.length; i++) if (u.names[i].toLowerCase().startsWith(w)) candidates.push(i);
  if (candidates.length === 0) return null;
  const inside = candidates.filter(i => trusted.has(u.region[i]));
  if (inside.length === 1) return { index: inside[0], confidence: 'region', candidates: inside };
  return { index: -1, confidence: 'ambiguous', candidates };
}
