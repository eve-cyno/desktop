// The stand-in's inverted index: one record per fit in `fits_index`, with the tokens of ship, fit name, tag, source, author, doctrine
// and the module names the body kept verbatim (`unresolved`). A multiEntry index `by_token` answers a word by prefix. Pure functions, plus the one
// IndexedDB lookup the store needs. Resolved module names are type ids in a body and the store has no item names: the caller passes them as `names` on put.
import type { FitBody, LibraryRow, ParsedQuery } from '../logic/model.js';
import { ownerMatches } from '../logic/search.js';

export interface IndexRecord {
  id: string; owner: number | null; root?: string;                         // same owner as the list row, written in the same transaction
  tokens: string[]; names: string[];                        // names: resolved item names, kept so a rebuild does not lose them
  name: string; ship: string; tags: string[]; source: string; sourceName: string; ownerKey: string;   // lower case, for the filters
}

export const tokenize = (text: string): string[] => [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))];

export function indexRecord(row: LibraryRow, body: Pick<FitBody, 'unresolved'>, owner: number | null, names: string[] = []): IndexRecord {
  const p = row.provenance;
  const text = [row.name, row.hullName, row.hullClass, ...row.tags, p.source, p.sourceName, p.author, p.doctrine, p.role, ...body.unresolved.map((u) => u.line), ...names];
  return {
    id: row.id, owner, root: row.root, names, tokens: tokenize(text.filter(Boolean).join(' ')),
    name: row.name.toLowerCase(), ship: row.hullName.toLowerCase(), tags: row.tags.map((t) => t.toLowerCase()),
    source: p.source, sourceName: (p.sourceName ?? '').toLowerCase(), ownerKey: row.ownerKey.toLowerCase(),
  };
}

/** the tokens every hit must have a token starting with (the words of the query, split like the index text) */
export const queryTokens = (q: ParsedQuery): string[] => [...new Set(q.words.flatMap(tokenize))];

/** 0: no match. Else a score: 1, plus 1 per word, 1 more for an exact token, 2 more when the fit name starts with the word. */
export function score(q: ParsedQuery, r: IndexRecord): number {
  if (q.ship && !r.ship.includes(q.ship.toLowerCase())) return 0;
  if (q.tag && !r.tags.includes(q.tag.toLowerCase())) return 0;
  if (q.source) { const s = q.source.toLowerCase(); if (r.source !== s && !r.sourceName.includes(s)) return 0; }
  if (q.owner && !ownerMatches(q.owner, r.root ?? '', r.ownerKey)) return 0;   // a root name, or part of the owner key (matchDoc's rule); records written before `root` match by key only
  let total = 1;
  for (const w of queryTokens(q)) {
    if (!r.tokens.some((t) => t.startsWith(w))) return 0;
    total += 1 + (r.tokens.includes(w) ? 1 : 0) + (r.name.startsWith(w) ? 2 : 0);
  }
  return total;
}

/** Node has no IDBKeyRange: without it a plain {lower, upper} object stands in (what the fake IndexedDB reads). */
function prefixRange(tok: string): IDBKeyRange {
  const upper = `${tok}￿`;
  return typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.bound(tok, upper) : ({ lower: tok, upper } as unknown as IDBKeyRange);
}

/** ids whose tokens start with every one of `tokens` (intersection of the prefix lookups on `by_token`) */
export async function candidateIds(byToken: IDBIndex, tokens: string[], request: <T>(r: IDBRequest<T>) => Promise<T>): Promise<Set<string> | null> {
  if (!tokens.length) return null;                           // no word: every fit is a candidate
  const sets = await Promise.all(tokens.map(async (t) => new Set((await request(byToken.getAllKeys(prefixRange(t)))) as string[])));
  return sets.reduce((a, b) => new Set([...a].filter((id) => b.has(id))));
}
