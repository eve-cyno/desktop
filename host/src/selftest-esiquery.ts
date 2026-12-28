// Node-only self-test of the esi.get query pick (hostapi/esiquery.ts, plugin API 1.34.0): node dist/selftest-esiquery.js
// A string value passes only on a key cynod's queryKeys declares a string for the route (search and categories on
// /characters/{character_id}/search), with the broker's limits (runes, not UTF-16 units); every other key keeps number or
// boolean. No network, no files.
import { pickEsiQuery } from './hostapi/esiquery';
import { selftest } from './selfcheck';

const suite = selftest('esiquery');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown): string => JSON.stringify(v);
const SEARCH = '/characters/90000001/search';

// The code and message of a refusal, or 'ok'.
function outcome(path: string, q: unknown): { code: string; message: string } {
  try {
    pickEsiQuery(path, q);
    return { code: 'ok', message: '' };
  } catch (e) {
    return { code: String((e as { code?: unknown }).code), message: String((e as Error).message) };
  }
}
const refused = (label: string, path: string, q: unknown, secret?: string): void => {
  const o = outcome(path, q);
  check(`EQ-refused ${label}`, o.code === 'bad_params', o.code);
  // A search string is user text: a refusal never quotes it (the host's refusal log writes the message).
  if (secret !== undefined) check(`EQ-refusal-quiet ${label}`, !o.message.includes(secret), o.message.length > 0 ? 'message quotes the value' : '');
};

// Declared strings pass, unchanged, and with no prototype.
{
  const q = pickEsiQuery(SEARCH, { search: 'Jita IV', categories: 'structure' });
  check('EQ-declared-string-passes', j(q) === j({ search: 'Jita IV', categories: 'structure' }), j(q));
  check('EQ-no-prototype', q !== undefined && Object.getPrototypeOf(q) === null);
  check('EQ-3-runes', outcome(SEARCH, { search: 'abc', categories: 'structure' }).code === 'ok');
  check('EQ-100-runes', outcome(SEARCH, { search: 'a'.repeat(100), categories: 'structure' }).code === 'ok');
  // Runes, not UTF-16 units: 100 astral characters are 200 units and pass; 2 astral characters are 4 units and are refused.
  check('EQ-100-astral-runes', outcome(SEARCH, { search: '\u{1F680}'.repeat(100), categories: 'structure' }).code === 'ok');
  refused('2 astral runes', SEARCH, { search: '\u{1F680}\u{1F680}', categories: 'structure' });
  // A query-string metacharacter is one value to the broker (url.Values.Encode escapes it): the host passes it as is.
  check('EQ-metachar-passes', outcome(SEARCH, { search: 'a&page=2#x', categories: 'structure' }).code === 'ok');
  check('EQ-inner-space-passes', outcome(SEARCH, { search: 'C-J6MT 1st', categories: 'structure' }).code === 'ok');
  // Leading zeros in the id: the broker's isDecimal and ParseInt take them, so the host does too.
  check('EQ-leading-zero-id', outcome('/characters/007/search', { search: 'abc', categories: 'structure' }).code === 'ok');
}

// A string on a numeric key, on any route, is refused; numbers and booleans keep passing there.
{
  refused('string on page', '/characters/1/assets', { page: '1' });
  refused('string on from_id', '/characters/1/wallet/transactions', { from_id: '7' });
  refused('string on include_completed', '/characters/1/industry/jobs', { include_completed: 'true' });
  refused('string on type_id (public)', '/markets/10000002/orders', { type_id: '34' });
  refused('search key on another route', '/characters/1/assets', { search: 'abc' });
  refused('categories on another route', '/corporations/1/structures', { categories: 'structure' });
  const n = pickEsiQuery('/characters/1/assets', { page: 2, include_completed: true });
  check('EQ-numbers-pass-elsewhere', j(n) === j({ page: 2, include_completed: true }), j(n));
  check('EQ-absent-elsewhere', pickEsiQuery('/characters/1/assets', undefined) === undefined);
}

// The search route takes exactly its declared keys: a numeric value there, an unknown key or a missing key is refused.
{
  refused('number on search', SEARCH, { search: 123, categories: 'structure' });
  refused('boolean on categories', SEARCH, { search: 'abc', categories: true });
  refused('unknown string key', SEARCH, { search: 'abc', categories: 'structure', strict: 'true' });
  refused('unknown number key', SEARCH, { search: 'abc', categories: 'structure', page: 1 });
  refused('unknown key elsewhere', '/characters/1/assets', { foo: 'bar' });
  refused('missing categories', SEARCH, { search: 'abc' });
  refused('missing search', SEARCH, { categories: 'structure' });
  refused('no query on search', SEARCH, undefined);
  refused('empty query on search', SEARCH, {});
  refused('proto key', SEARCH, JSON.parse('{"__proto__":"x","search":"abc","categories":"structure"}'));
}

// Categories: the closed set, each once, no empty item.
{
  for (const c of ['character', 'Structure', 'structure,structure', 'structure,', ',structure', '', 'structure ', 'structure,character'])
    refused(`categories ${j(c)}`, SEARCH, { search: 'abc', categories: c });
}

// search limits and hidden runes. The broker refuses a control (Cc) or format (Cf) character, a line or paragraph
// separator, a leading or trailing space, and invalid UTF-8 (a lone surrogate would reach Go as U+FFFD).
{
  const secret = 'Zq7HiddenTerm';
  const bad: Array<[string, string]> = [
    ['2 runes', 'ab'], ['101 runes', 'a'.repeat(101)], ['empty', ''], ['blank', '   '],
    ['NUL', `${secret}\u0000`], ['newline', `${secret}\nx`], ['CR', `x\r${secret}`], ['tab', `${secret}\tx`], ['DEL', `${secret}\u007f`], ['C1 NEL', `${secret}\u0085x`],
    ['zero width space', `${secret}\u200b`], ['bidi override', `\u202e${secret}`], ['BOM', `\ufeff${secret}`], ['soft hyphen', `${secret}\u00ady`],
    ['line separator', `${secret}\u2028x`], ['paragraph separator', `${secret}\u2029x`],
    ['leading space', ` ${secret}`], ['trailing space', `${secret} `], ['trailing NBSP', `${secret}\u00a0`], ['leading ideographic space', `\u3000${secret}`],
    ['lone high surrogate', `${secret}\ud800`], ['lone low surrogate', `\udc00${secret}`],
  ];
  for (const [label, s] of bad) refused(`search ${label}`, SEARCH, { search: s, categories: 'structure' }, s.length > 0 && s.trim().length > 0 ? secret : undefined);
}

// The path must match the template as the broker's matchTemplate does: segment for segment, a decimal id.
{
  for (const p of ['/characters/1/search/', '/characters/x/search', '/characters//search', '/characters/1/search?x=1', '/characters/1/search/../search',
    '/characters/-1/search', '/characters/1/searchx', '/v1/characters/1/search', 'characters/1/search', '/characters/1/search\n',
    '/characters/99999999999999999999/search', '/characters/9223372036854775808/search', '/characters/９/search'])
    refused(`path ${j(p)}`, p, { search: 'abc', categories: 'structure' });
  // int64 max still matches, as in the broker's strconv.ParseInt.
  check('EQ-path-int64-max', outcome('/characters/9223372036854775807/search', { search: 'abc', categories: 'structure' }).code === 'ok');
}

// The key-count cap and shapes still hold.
{
  refused('5 keys', SEARCH, { search: 'abc', categories: 'structure', a: 1, b: 2, c: 3 });
  refused('object value', SEARCH, { search: { toString: () => 'abc' }, categories: 'structure' });
  refused('array value', SEARCH, { search: ['abc'], categories: 'structure' });
  refused('string query', SEARCH, 'search=abc');
}

suite.end();
process.exit();
