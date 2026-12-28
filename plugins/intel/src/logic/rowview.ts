// What one feed row says, as text. Pure. The count, system, ships and tags come from the parse; only the opened line shows what was written.
import type { Universe } from '../data/universe.js';
import { shipsText } from './markers.js';
import type { ParsedLine } from './parse.js';

export type RowKind = 'report' | 'clear' | 'follow-up' | 'ambiguous';
export interface RowInput { at: number; channel: string | null; parsed: ParsedLine }
export interface RowCells { kind: RowKind; age: string; count: string; system: string; ships: string; tags: string[]; channel: string; candidates: { index: number; name: string }[] }

export const PASTED = 'pasted';

export function ageText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h`;
}

function countText(p: ParsedLine): string {
  let ships = 0;
  for (const s of p.ships) ships += s.count;
  return `+${Math.max(p.pilots.length + (p.plus ?? 0), ships, 1)}`;
}

/** What the candidates share: `B-DBYQ` and `B-DZ8E` read `B-D`, as the line wrote it. */
function shared(names: string[]): string {
  if (names.length === 1) return names[0];
  let n = 0;
  while (n < names[0].length && names.every(x => x[n] === names[0][n])) n++;
  return n >= 2 ? names[0].slice(0, n) : names.join(' / ');
}

export function rowCells(r: RowInput, u: Universe, now: number): RowCells {
  const p = r.parsed, ambiguous = p.confidence === 'ambiguous';
  const candidates = ambiguous ? p.candidates.map(index => ({ index, name: u.names[index] })) : [];
  const base = { age: ageText(now - r.at), ships: shipsText(p.ships), tags: p.flags.filter(f => f !== 'link'), channel: r.channel ?? PASTED, candidates };
  if (ambiguous) return { ...base, kind: 'ambiguous', count: '?', system: shared(candidates.map(c => c.name)) };
  const system = u.names[p.system];
  if (p.kind === 'clear') return { ...base, kind: 'clear', count: 'clr', system };
  return { ...base, kind: p.kind === 'follow-up' ? 'follow-up' : 'report', count: countText(p), system };
}
