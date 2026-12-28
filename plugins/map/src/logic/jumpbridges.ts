// The user's jump bridge network: one bridge per line, "SystemX --> SystemY" (also "->", "=>", "<->"; an optional leading structure id is ignored, as in the in-game list); a bridge works both ways. Pure: the text comes from the plugin setting `jumpBridges`
// (host form, a multi-line string), the result is edges of system indices and a report of the lines that could not be used. Text is untrusted user input.
import { findByName } from '../data/universe.js';
import type { Universe } from '../data/universe.js';

export const JB_MAX_EDGES = 2000;
const SHOWN = 80;   // characters of a skipped line kept in the report
export type SkipReason = 'format' | 'unknown_system' | 'not_drawn' | 'same_system' | 'too_many';
export interface SkippedLine { line: number; text: string; reason: SkipReason }
export interface JumpBridges { edges: [number, number][]; skipped: SkippedLine[] }

// No regex with nested quantifiers runs on user text (a pasted line of spaces made the old one cubic): the leftmost arrow is found by an alternation of fixed strings, the optional
// structure id (digits, then blanks) by an anchored pattern, and a line over JB_MAX_LINE characters is skipped (system names are 20 or fewer). The arrow is -->, ->, => or the two-way <-> / <-->.
const ARROW_AT = /<-->|<->|-->|->|=>/;
const ARROW = /-->|->|=>/;
const STRUCTURE_ID = /^\d+\s+/;   // \s: a list pasted from a web page or a sheet may use a no-break space
export const JB_MAX_LINE = 200;

/** Parses the setting text. Lines: `A -> B`, `A->B`, `A <-> B` (names in any case, spaces inside a name allowed); blank lines and lines starting with `#` are ignored; a bridge written
 *  twice or both ways counts once; the first 2000 distinct bridges are kept, the rest are `too_many`. `A - B` is not a bridge. A bridge end the map does not draw is skipped. */
export function parseJumpBridges(text: string, u: Universe): JumpBridges {
  const edges: [number, number][] = [], skipped: SkippedLine[] = [], seen = new Set<string>();
  if (typeof text !== 'string' || text.trim() === '') return { edges, skipped };
  const lines = text.split(/\r\n|\n|\r/);
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n], t = raw.trim();
    if (t === '' || t.startsWith('#')) continue;
    const skip = (reason: SkipReason): void => { skipped.push({ line: n + 1, text: t.length > SHOWN ? `${t.slice(0, SHOWN - 1)}…` : t, reason }); };
    if (t.length > JB_MAX_LINE) { skip('format'); continue; }
    const m = ARROW_AT.exec(t);
    const left = m ? t.slice(0, m.index).replace(STRUCTURE_ID, '').trim() : '', right = m ? t.slice(m.index + m[0].length).trim() : '';
    if (!m || left === '' || right === '' || ARROW.test(right)) { skip('format'); continue; }
    const a = findByName(u, left), b = findByName(u, right);
    if (a < 0 || b < 0) { skip('unknown_system'); continue; }
    if (a === b) { skip('same_system'); continue; }
    if (!u.drawn[a] || !u.drawn[b]) { skip('not_drawn'); continue; }
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (seen.has(key)) continue;
    if (edges.length >= JB_MAX_EDGES) { skip('too_many'); continue; }
    seen.add(key); edges.push([a, b]);
  }
  return { edges, skipped };
}

/** The undirected adjacency of bridge edges: system index -> the systems it is bridged to. */
export function adjacency(edges: readonly (readonly [number, number])[]): Map<number, number[]> {
  const adj = new Map<number, number[]>();
  const add = (a: number, b: number): void => { const l = adj.get(a); if (l) { if (!l.includes(b)) l.push(b); } else adj.set(a, [b]); };
  for (const [a, b] of edges) { add(a, b); add(b, a); }
  return adj;
}
