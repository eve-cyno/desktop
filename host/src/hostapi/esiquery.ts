// The `query` of esi.get (API 1.10.0, strings 1.34.0): the host checks the shape and the string keys; the broker
// (cynod/internal/broker/queries.go) owns the allow-list of keys and values per route and builds the query string with
// url.Values.Encode, so a value never adds a parameter or changes the path.
//
// A string value is allowed only where cynod's queryKeys declares that key a string for that route. Every
// other key keeps number or boolean, with no free-form strings. STRING_ROUTES mirrors the broker's string kinds
// (querySearch, queryCategories) and its queryRequired entry for the same route, with the same limits: a host that
// accepted a string the broker reads differently would be a second, weaker gate.
import { fail } from './registry';

export const MAX_QUERY_KEYS = 4; // the broker's maxQueryKeys
export type EsiQuery = Record<string, number | boolean | string>;

const MIN_SEARCH_RUNES = 3, MAX_SEARCH_RUNES = 100; // the broker's minSearchRunes, maxSearchRunes
const SEARCH_CATEGORIES: readonly string[] = ['structure']; // the broker's searchCategories
const MAX_INT64 = (1n << 63n) - 1n;

type StringKind = 'search' | 'categories';

// A route whose query holds declared string keys. Its key set is closed (exactly `keys`) and every key is required, as
// the broker's queryKeys and queryRequired say for it; `id` matches the template's integer segment.
interface StringRoute { path: RegExp; keys: Readonly<Record<string, StringKind>> }
const STRING_ROUTES: readonly StringRoute[] = [
  // /characters/{character_id}/search: matchTemplate takes a decimal segment that ParseInt reads as an int64.
  { path: /^\/characters\/([0-9]{1,19})\/search$/, keys: { categories: 'categories', search: 'search' } },
];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (message: string) => fail('bad_params', message);

function stringRoute(path: string): StringRoute | undefined {
  for (const r of STRING_ROUTES) {
    const m = r.path.exec(path);
    if (m !== null && BigInt(m[1]) <= MAX_INT64) return r;
  }
  return undefined;
}

// Go's unicode.IsSpace at either end (strings.TrimSpace): JS \s plus U+0085. U+FEFF, which JS also counts, is Cf and refused anyway.
const EDGE_SPACE = /^[\s\u0085]|[\s\u0085]$/u;
// The broker's hiddenRune: control (Cc), format (Cf), line separator (Zl), paragraph separator (Zp).
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const LONE_SURROGATE = /\p{Cs}/u; // with the u flag only an unpaired surrogate matches: Go would decode it as U+FFFD

/** The broker's searchText, counted in runes (code points), not UTF-16 units. */
export function searchText(s: string): boolean {
  if (LONE_SURROGATE.test(s) || EDGE_SPACE.test(s) || HIDDEN.test(s)) return false;
  let runes = 0;
  for (const _ of s) if (++runes > MAX_SEARCH_RUNES) return false;
  return runes >= MIN_SEARCH_RUNES;
}

/** The broker's categoryList: a comma-separated list of SEARCH_CATEGORIES, each at most once, no empty item. */
export function categoryList(s: string): boolean {
  const items = s.split(',');
  return items.every((c, i) => SEARCH_CATEGORIES.includes(c) && items.indexOf(c) === i);
}

/**
 * Picks the plugin's `query` for `path`: undefined when absent (and the route needs none). A string passes only on a
 * declared key of a string route; a refusal message names the key, never the value (a search term is user text and the
 * host's refusal log writes the message).
 */
export function pickEsiQuery(path: string, raw: unknown): EsiQuery | undefined {
  const route = stringRoute(path);
  if (raw === undefined) {
    if (route !== undefined) throw bad(`query needs ${Object.keys(route.keys).sort().join(' and ')} on this route`);
    return undefined;
  }
  if (!isObj(raw)) throw bad('query must be an object');
  const keys = Object.keys(raw);
  if (keys.length > MAX_QUERY_KEYS) throw bad(`query has at most ${MAX_QUERY_KEYS} keys`);
  // No prototype and defineProperty: a `__proto__` key stays a plain own key (and is refused), it never reaches the prototype.
  const q: EsiQuery = Object.create(null);
  for (const k of keys) {
    if (k === '__proto__') throw bad('query key __proto__ is not allowed');
    const v = raw[k];
    if (route !== undefined) {
      const kind = Object.hasOwn(route.keys, k) ? route.keys[k] : undefined;
      if (kind === undefined) throw bad(`query.${k} is not allowed on this route`);
      if (typeof v !== 'string') throw bad(`query.${k} must be a string`);
      if (kind === 'search' && !searchText(v))
        throw bad(`query.${k} must be ${MIN_SEARCH_RUNES} to ${MAX_SEARCH_RUNES} characters with no control or format character and no leading or trailing space`);
      if (kind === 'categories' && !categoryList(v)) throw bad(`query.${k} must be a comma-separated list of ${SEARCH_CATEGORIES.join(', ')}, each once`);
    } else if (!(typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) {
      throw bad(`query.${k} must be a number or boolean`);
    }
    Object.defineProperty(q, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  if (route !== undefined) for (const k of Object.keys(route.keys)) if (!Object.hasOwn(q, k)) throw bad(`query.${k} is required on this route`);
  return q;
}
