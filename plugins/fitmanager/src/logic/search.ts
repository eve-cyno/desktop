// Search logic: the tokeniser, the document matcher, grouping by root with copy collapse, and the session.
// Pure: the local lookup is store.index.query, the community lookup is a function the caller passes in.
import type { Badge, LibraryRow, ParsedQuery, Root, SearchHit } from './model.js';
import { sourceBadge } from './badges.js';
import type { LibraryStore } from '../store/types.js';
import { t } from './strings.js';
import { formatNumber, plural } from './format.js';

export interface SearchDoc { row: LibraryRow; modules: string[]; sourceText: string }
export interface ResultItem { row: LibraryRow; badge: Badge; copies: number; members: LibraryRow[]; copiesText: string | null }
export interface ResultGroup { root: Root; items: ResultItem[] }
export interface SearchView {
  state: 'idle' | 'local' | 'searching' | 'results'; query: ParsedQuery; notApplied: string[]; groups: ResultGroup[];
  communityPrompt: string | null; notice: string | null;
  /** How many rows `fits:` dropped because it could not check them (no stored fit body); `uncheckedText` is the count line, null for 0. */
  unchecked: number; uncheckedText: string | null;
}
export interface SearchSession {
  type(input: string): Promise<void>; submit(): Promise<void>; view(): SearchView;
  /** The library changed: the local lookup runs again with the same query. Rows that disappeared go, new matches come; the community results, the state and the query stay. Idle stays idle; a newer `type` wins. */
  refresh(): Promise<void>;
}

const ROOT_ORDER: Root[] = ['characters', 'corporation', 'alliance', 'community', 'local'];
const FILTERS = ['ship', 'tag', 'source', 'owner', 'fits'] as const;
const LIMIT = 200;

const ROOT_NAMES: readonly string[] = ROOT_ORDER;
/** The two filters that name a person (privacy): their value takes every following word up to the next filter, so no part of a name falls out as a free word that is sent. */
const NAMING = ['fits', 'owner'] as const;
const FILTER_START = /^([^\s:"]+):/;

/**
 * Whitespace-separated tokens; `key:value` for the five filters (value may be quoted); anything else is a lower-cased word.
 * `fits:` and `owner:` consume their value (quoted or not, with anything stuck to a closing quote) and every following word up to the next filter key
 * (`fits:Alice Smith`, `owner:"Alice" Smith`, `owner:Local Hero`): a character name never becomes a free word. Free words go before such a filter.
 * Other filters take one word; quote a longer value. A root name after `owner:` is only a root when it is the whole value (see localQuery).
 */
export function tokenise(input: string): ParsedQuery {
  const q: ParsedQuery = { words: [] };
  let open: (typeof NAMING)[number] | null = null;           // a naming filter that still takes words
  let i = 0;
  const n = input.length;
  while (i < n) {
    if (/\s/.test(input[i]!)) { i++; continue; }
    const head = FILTER_START.exec(input.slice(i, i + 64));
    const key = head?.[1]?.toLowerCase();
    if (head && key && (FILTERS as readonly string[]).includes(key)) {
      i += head[0].length;
      let value: string;
      if (input[i] === '"' && input.indexOf('"', i + 1) > 0) {
        const close = input.indexOf('"', i + 1);
        value = input.slice(i + 1, close);
        i = close + 1;
        while (i < n && !/\s/.test(input[i]!)) value += input[i++];   // `"Alice"Smith`: what sticks to the closing quote belongs to the value
      } else {
        const start = i;
        while (i < n && !/\s/.test(input[i]!)) i++;
        value = input.slice(start, i);
      }
      value = value.trim().toLowerCase();
      const k = key as (typeof FILTERS)[number];
      if (value) q[k] = value; else delete q[k];
      open = (NAMING as readonly string[]).includes(key) ? (key as (typeof NAMING)[number]) : null;
      continue;
    }
    const start = i;
    while (i < n && !/\s/.test(input[i]!)) i++;
    const word = input.slice(start, i).toLowerCase();
    if (open !== null) q[open] = `${q[open] ?? ''} ${word}`.trim();
    else q.words.push(word);
  }
  return q;
}

/**
 * The query the local index gets: `owner:alliance nano` is the root alliance and the word nano. The split happens here and never in the parsed query,
 * so the community call only ever sees the whole owner value (which it does not send) and never a half of a name such as `owner:Local Hero`.
 */
export function localQuery(q: ParsedQuery): ParsedQuery {
  const o = q.owner;
  if (!o) return q;
  const root = ROOT_NAMES.find((r) => o === r || o.startsWith(`${r} `));
  if (root === undefined || o === root) return q;
  return { ...q, owner: root, words: [...q.words, ...o.slice(root.length).trim().split(/\s+/)] };
}

/** Maps a lower-cased owner value (a character name, a collection label) to the ownerKey it names, or null. */
export type OwnerResolver = (value: string) => string | null;

/**
 * `owner:Alice` names a character, but rows carry `char:<id>`: with a resolver the value becomes the key. A root name, `local` and a value the resolver does not know stay as they are.
 */
export function resolveOwner(q: ParsedQuery, resolve?: OwnerResolver): ParsedQuery {
  const o = q.owner;
  if (!o || !resolve || ROOT_NAMES.includes(o)) return q;
  const key = resolve(o);
  return key === null ? q : { ...q, owner: key.toLowerCase() };
}

/** The local lookup's owner rule: the whole owner value goes to the resolver first (a character named `Local Hero`), then the root split of localQuery and the old resolve. */
export function localOwnerQuery(q: ParsedQuery, resolve?: OwnerResolver): ParsedQuery {
  if (q.owner && resolve && !ROOT_NAMES.includes(q.owner)) {
    const key = resolve(q.owner);
    if (key !== null) return { ...q, owner: key.toLowerCase() };
  }
  return resolveOwner(localQuery(q), resolve);
}

/** A key of the form `char:12` names one owner; it must not match `char:123`. Anything else is a part of the key (a source name, `local`). */
export const EXACT_OWNER_KEY = /^(?:char|coll):[^\s]+$/;
/** The owner rule of the local lookup, shared by matchDoc and the index: a root name, an exact key, or part of the key. */
export function ownerMatches(owner: string, root: string, ownerKey: string): boolean {
  const o = owner.toLowerCase();
  if (o === root) return true;
  return EXACT_OWNER_KEY.test(o) ? ownerKey.toLowerCase() === o : ownerKey.toLowerCase().includes(o);
}

const has = (text: string | undefined, needle: string): boolean => (text ?? '').toLowerCase().includes(needle);

/** 0: no match. Else 1 plus, per word, 3 for a hit in fit or hull name, 2 for tag, source or author, 1 for a module name. `fits` never filters. */
export function matchDoc(doc: SearchDoc, query: ParsedQuery, resolve?: OwnerResolver): number {
  const q = localOwnerQuery(query, resolve);
  const r = doc.row; const p = r.provenance;
  if (q.ship && !has(r.hullName, q.ship)) return 0;
  if (q.tag && !r.tags.some((x) => x.toLowerCase() === q.tag)) return 0;
  if (q.source && !has(doc.sourceText, q.source)) return 0;
  if (q.owner && !ownerMatches(q.owner, r.root, r.ownerKey)) return 0;
  let score = 1;
  for (const w of q.words) {
    if (has(r.name, w) || has(r.hullName, w)) score += 3;
    else if (r.tags.some((x) => has(x, w)) || has(doc.sourceText, w) || has(p.author, w)) score += 2;
    else if (doc.modules.some((m) => has(m, w))) score += 1;
    else return 0;
  }
  return score;
}

/** Groups in root order, empty ones left out; inside a group best score first (stable); one designKey collapses to one item. */
export function groupResults(hits: SearchHit[]): ResultGroup[] {
  const groups: ResultGroup[] = [];
  for (const root of ROOT_ORDER) {
    const inRoot = hits.filter((h) => h.row.root === root).sort((a, b) => b.score - a.score);   // Array.sort is stable
    const byKey = new Map<string, SearchHit[]>(); const order: SearchHit[][] = [];
    for (const h of inRoot) {
      const list = byKey.get(h.row.designKey);
      if (list) list.push(h); else { const l = [h]; byKey.set(h.row.designKey, l); order.push(l); }
    }
    if (order.length === 0) continue;
    groups.push({
      root,
      items: order.map((l) => ({
        row: l[0]!.row, badge: sourceBadge(l[0]!.row), copies: l.length, members: l.map((x) => x.row),
        copiesText: l.length > 1 ? t('fm.sr.9', { n: l.length }) : null,
      })),
    });
  }
  return groups;
}

/** The places searched; a note when community was not one of them. */
export function noResultsText(sources: string[], communitySearched: boolean): string {
  const list = sources.length > 1 ? `${sources.slice(0, -1).join(', ')} and ${sources[sources.length - 1]}` : (sources[0] ?? '');
  const base = t('fm.sr.3', { sources: list });
  return communitySearched ? base : `${base} ${t('fm.sr.3.notSearched')}`;
}

export function createSearchSession(deps: {
  store: Pick<LibraryStore, 'index'>; community?: (q: ParsedQuery) => Promise<SearchHit[]>; communityEnabled?: () => boolean; limit?: number;
  /** Resolves `owner:<name>` to an ownerKey (character names, collection labels). */
  resolveOwner?: OwnerResolver;
  /**
   * `fits:<character>`: which of these rows the character can fly (the ids that pass), asked after the local and again after the community results. `null`:
   * it cannot tell (no such character, skills not read or not allowed, engine down); the results stay as they are and the not-applied note stays. Page memory only;
   * the value is the lower-cased text after `fits:` and is never sent to the community call. `unchecked`: how many rows it could not check (no stored fit body); they do not pass
   * and the count line says so.
   */
  fits?: (character: string, rows: LibraryRow[]) => Promise<{ pass: ReadonlySet<string>; unchecked: number; uncheckedIds?: ReadonlySet<string> } | null>;
}): SearchSession {
  let input = ''; let query: ParsedQuery = { words: [] };
  let state: SearchView['state'] = 'idle'; let local: SearchHit[] = []; let remote: SearchHit[] = [];
  let notice: string | null = null; let seq = 0;
  let uncheckedLocal = 0; let uncheckedRemote = 0;
  let idsLocal: ReadonlySet<string> | null = null; let idsRemote: ReadonlySet<string> | null = null;   // the hidden-unchecked row ids when the filter names them: one row counts once
  let fitsApplied = false;                                   // the last `fits:` answered (a filter ran); false = the note stays
  const enabled = (): boolean => (deps.communityEnabled ? deps.communityEnabled() : true) && !!deps.community;
  const blank = (q: ParsedQuery): boolean => q.words.length === 0 && !FILTERS.some((k) => q[k]);
  /** `fits:` narrows the hits to the ones the character can fly; a filter that cannot answer (or throws) leaves them alone. */
  async function narrow(hits: SearchHit[], q: ParsedQuery): Promise<{ hits: SearchHit[]; applied: boolean; unchecked: number; ids: ReadonlySet<string> | null }> {
    if (!q.fits || !deps.fits || hits.length === 0) return { hits, applied: false, unchecked: 0, ids: null };
    let ans: { pass: ReadonlySet<string>; unchecked: number; uncheckedIds?: ReadonlySet<string> } | null = null;
    try { ans = await deps.fits(q.fits, hits.map((h) => h.row)); } catch { ans = null; }
    return ans === null ? { hits, applied: false, unchecked: 0, ids: null } : { hits: hits.filter((h) => ans!.pass.has(h.row.id)), applied: true, unchecked: ans.unchecked, ids: ans.uncheckedIds ?? null };
  }

  return {
    async type(text) {
      const my = ++seq; input = text.trim(); query = tokenise(input); remote = []; notice = null;
      fitsApplied = false; uncheckedLocal = 0; uncheckedRemote = 0; idsLocal = null; idsRemote = null;
      if (blank(query)) { state = 'idle'; local = []; return; }
      const hits = await deps.store.index.query(localOwnerQuery(query, deps.resolveOwner), deps.limit ?? LIMIT);
      if (my !== seq) return;
      const n = await narrow(hits, query);
      if (my !== seq) return;
      local = n.hits; fitsApplied = n.applied; uncheckedLocal = n.unchecked; idsLocal = n.ids; state = 'local';
    },
    async refresh() {
      if (state === 'idle') return;
      const my = seq; const q = query;
      const hits = await deps.store.index.query(localOwnerQuery(q, deps.resolveOwner), deps.limit ?? LIMIT);
      if (my !== seq) return;
      const n = await narrow(hits, q);
      if (my !== seq) return;
      local = n.hits; if (n.applied) fitsApplied = true; uncheckedLocal = n.unchecked; idsLocal = n.ids;
      if (state === 'results' && (notice === null || notice === t('fm.sr.12') || notice === noResultsText(['Local'], false) || notice === noResultsText(['Local', 'Community'], true))) {
        const any = local.length + remote.length > 0;
        notice = !enabled() ? (local.length ? t('fm.sr.12') : noResultsText(['Local'], false)) : any ? null : noResultsText(['Local', 'Community'], true);
      }
    },
    async submit() {
      if (state === 'idle') return;
      const my = ++seq;
      if (!enabled()) {
        state = 'results';
        notice = local.length ? t('fm.sr.12') : noResultsText(['Local'], false);
        return;
      }
      state = 'searching'; notice = t('fm.sr.2');
      const { fits: _fits, ...arg } = query;
      let failed = false;
      try { remote = await deps.community!(arg); } catch { remote = []; failed = true; }
      if (my !== seq) return;
      const n = await narrow(remote, query);                 // after the community results, locally
      if (my !== seq) return;
      remote = n.hits; if (n.applied) fitsApplied = true; uncheckedRemote = n.unchecked; idsRemote = n.ids;
      state = 'results';
      notice = failed ? t('fm.sr.8') : local.length + remote.length === 0 ? noResultsText(['Local', 'Community'], true) : null;
    },
    view() {
      const seen = new Set(local.map((h) => h.id));
      const merged = [...local, ...remote.filter((h) => !seen.has(h.id))];
      // A row counts once, and only when it is not shown: a remote row that repeats a local hit's id is the same row.
      const shown = new Set(merged.map((h) => h.row.id));
      const unchecked = idsLocal !== null && idsRemote !== null
        ? new Set([...idsLocal, ...idsRemote].filter((id) => !shown.has(id))).size
        : idsLocal !== null ? new Set([...idsLocal].filter((id) => !shown.has(id))).size + uncheckedRemote
        : idsRemote !== null ? uncheckedLocal + new Set([...idsRemote].filter((id) => !shown.has(id))).size
        : uncheckedLocal + uncheckedRemote;
      return {
        state, query, notApplied: query.fits && !fitsApplied ? ['fits'] : [], groups: groupResults(merged),
        communityPrompt: state === 'local' && enabled() ? t('fm.sr.1', { query: input }) : null, notice,
        unchecked, uncheckedText: unchecked === 0 ? null : t(plural(unchecked, { one: 'fm.sr.fits.unchecked.one', other: 'fm.sr.fits.unchecked.other' }) as 'fm.sr.fits.unchecked.one', { n: formatNumber(unchecked) }),
      };
    },
  };
}
