// Node-only self-test of the private plugin sources store (market/sources.ts): node dist/selftest-market-sources.js
// The store runs on real files under a mkdtemp profile; the read seam (atomicfile's ReadIO) stands in for a file held by another process on
// Windows, the clock and the id source are seams too. No network: the check-time rules (public addresses, the signature) are elsewhere.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { canonicalOrigin, displayProblem } from './manifest';
import { PRODUCT_KEYS } from './trustkeys';
import { TEST_INDEX_KEYS, TEST_RELEASE_KEYS } from './buildinfo';
import { blake2b512 } from './blake2b';
import { parsePublicKey } from './minisign';
import type { MinisignKey } from './minisign';
import { downloadVerified as realDownload, fetchBounded as realFetch } from './fetchbounded';
import type { downloadVerified, fetchBounded, FetchResult } from './fetchbounded';
import type { LookupAll } from './ai/localaddr';
import { INDEX_EVERY_MS, INDEX_URL, MARKET_URL_PREFIX } from './market/indexformat';
import { MarketClient, MarketStateFile } from './market/client';
import { listingAdmit } from './market/admit';
import { Revocations } from './market/revocation';
import { InstallRecords } from './market/records';
import type { InstallRecord } from './market/records';
import { SOURCE_RETRY_MAX_MS, SOURCE_RETRY_MS, SourcePlugins, sourceHoldOf } from './market/sourceplugins';
import { appMarketDeps, appMarketSources, recordSourceIds, revocationSources } from './market/wire';
import type { ReadIO } from './atomicfile';
import {
  MAX_INDEX_URL, MAX_REMOVED_MARKERS, MAX_SOURCES, MAX_SOURCE_NAME, MarketSources, NAME_PROBLEM_REFUSALS, SOURCE_REFUSAL_COPY, SourceStore,
  checkIndexUrl, checkSource, checkSourceKeys, checkSourceName, recordSourceOf, refusalText, sourceKeyInfo, sourcePrefix, sourcesDamagedNotice, sourcesFile,
} from './market/sources';
import type { MarketSourcesDeps, PrivateSource, SourceRefusal, SourceRefusalCode, SourceRules, SourceStoreOptions, SourcedListing } from './market/sources';
import { selftest } from './selfcheck';

const suite = selftest('market-sources');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const esc = (s: string): string => [...s].map(c => (c.codePointAt(0)! >= 0x20 && c.codePointAt(0)! < 0x7f ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`)).join('');
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? 'none');
const refusalsOf = (e: unknown): SourceRefusal[] => ((e as { refusals?: SourceRefusal[] })?.refusals ?? []);
const throws = (f: () => unknown): unknown => { try { f(); return null; } catch (e) { return e; } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sources-'));
let n = 0;
const profile = (): string => { const d = path.join(root, `p${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const RULES: SourceRules = { testBuild: false, officialPrefix: MARKET_URL_PREFIX };
const TEST_RULES: SourceRules = { testBuild: true, officialPrefix: 'http://127.0.0.1:8123/v1/' };

// A minisign public key line: 'Ed', an 8-byte key id, 32 key bytes (the parser does not check the curve point).
const mkKey = (): string => Buffer.concat([Buffer.from('Ed', 'latin1'), crypto.randomBytes(8), crypto.randomBytes(32)]).toString('base64');
const K1 = mkKey(), K2 = mkKey(), K3 = mkKey();
const src = (name: string, host: string, keys: string[] = [mkKey()]) => ({ name, indexUrl: `https://${host}/index.json`, keys });
const store = (file: string, o: Partial<SourceStoreOptions> = {}) => new SourceStore(file, { ...RULES, ...o });
const isTime = (s: string): boolean => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s) && Number.isFinite(Date.parse(s));

// Every log line of a block, so a test can show that no URL or name reaches the log.
function logsOf(f: () => void): string[] {
  const lines: string[] = [];
  const l = console.log, w = console.warn;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try { f(); } finally { console.log = l; console.warn = w; }
  return lines;
}

// ---- names (7.3) ------------------------------------------------------------------------------------------------------------------------

const nameCode = (raw: string, others: PrivateSource[] = []): string => { const r = checkSourceName(raw, others); return r.ok ? `ok:${r.name}` : r.refusal.code; };
const VAEL: PrivateSource = { id: '0123456789abcdef', name: 'Vael Industries', indexUrl: 'https://vael.example/index.json', keys: [K1], added: '2026-11-18T10:00:00.000Z' };
const CORVANE: PrivateSource = { id: 'fedcba9876543210', name: 'Corvane Group', indexUrl: 'https://src.corvane.example/index.json', keys: [K2], added: '2026-11-18T10:00:00.000Z' };

{
  const reserved = ['EVE-Cyno Marketplace', 'Marketplace', 'EVE-Cyno', 'Settings', 'eve cyno group', 'HOME'];
  const got = reserved.map(s => nameCode(s));
  check('SRC-name-reserved', got.every(c => c === 'name_reserved'), got.join());
  const r = checkSourceName('EVE-Cyno Marketplace', []);
  check('SRC-name-reserved copy', !r.ok && refusalText(r.refusal) === 'That name is too close to a name EVE-Cyno uses. Use the name of the group.', r.ok ? 'ok' : refusalText(r.refusal));
}
{
  const lookalike: string = 'EVE-Cуno Marketplace'; // Cyrillic small u (U+0443), which confusables.txt reads as y
  check('SRC-name-cyrillic-lookalike', lookalike !== 'EVE-Cyno Marketplace' && nameCode(lookalike) === 'name_reserved', `${esc(lookalike)} -> ${nameCode(lookalike)}`);
  check('SRC-name-cyrillic-lookalike alone', nameCode('Cуno Works') === 'ok:Cуno Works', nameCode('Cуno Works')); // a Cyrillic letter alone is no refusal
}
{
  const got = ['Vаel Industries', 'vael industries', 'VaeI Industries', ' Vael  Industries'.replace('  ', ' ').trim()].map(s => nameCode(s, [VAEL]));
  check('SRC-name-taken', got.every(c => c === 'name_taken'), got.join());
  const r = checkSourceName('Vаel Industries', [VAEL]);
  check('SRC-name-taken copy', !r.ok && r.refusal.other === 'Vael Industries' && refusalText(r.refusal) === 'A source called “Vael Industries” already exists.', r.ok ? 'ok' : refusalText(r.refusal));
  check('SRC-name-taken other names pass', nameCode('Vael Industries 2', [VAEL]) === 'ok:Vael Industries 2' && nameCode('Corvane Group', [VAEL]) === 'ok:Corvane Group');
  const cjk: PrivateSource = { ...VAEL, name: '日本' };
  check('SRC-name-taken empty fold', nameCode('日本', [cjk]) === 'name_taken' && nameCode('中国', [cjk]) === 'ok:中国', `${nameCode('日本', [cjk])} ${nameCode('中国', [cjk])}`);
}
{
  const l41 = 'x'.repeat(41), l40 = 'y'.repeat(40);
  const r = checkSourceName(l41, []);
  check('SRC-name-display-too-long', !r.ok && r.refusal.code === 'name_too_long' && r.refusal.count === 41 && refusalText(r.refusal) === 'The name is too long: 40 characters at most (this one has 41).', r.ok ? 'ok' : `${r.refusal.code} ${refusalText(r.refusal)}`);
  check('SRC-name-display-40-accepted', nameCode(l40) === `ok:${l40}`);
  const board = checkSourceName('Northern Logistics and Industry Alliance of the Delve', []);
  check('SRC-name-display-too-long board', !board.ok && refusalText(board.refusal) === 'The name is too long: 40 characters at most (this one has 53).', board.ok ? 'ok' : refusalText(board.refusal));
  const astral = '\u{1F680}'.repeat(40); // code points, not UTF-16 units
  check('SRC-name-display-counts-code-points', nameCode(astral) === `ok:${astral}`, nameCode(astral));
}
const INVISIBLE = 'Use letters, numbers, symbols or punctuation only. Control, bidirectional, zero-width and other invisible characters are not allowed.';
for (const [label, name] of [['control', 'Brask\u0007Logistics'], ['bidi', 'Brask‮Logistics'], ['zero-width', 'Brask​Logistics'], ['braille-blank', '⠀⠀']] as const) {
  const r = checkSourceName(name, []);
  check(`SRC-name-display-${label}`, !r.ok && r.refusal.code === 'name_invisible' && refusalText(r.refusal) === INVISIBLE, `${esc(name)} -> ${r.ok ? 'ok' : r.refusal.code}`);
}
{
  const r = checkSourceName('Bŕ̂́ask', []);
  check('SRC-name-display-marks', !r.ok && r.refusal.code === 'name_marks' && refusalText(r.refusal) === 'No more than 2 combining marks in a row.', r.ok ? 'ok' : r.refusal.code);
  check('SRC-name-display-two-marks-accepted', nameCode('Bŕ̂ask') === 'ok:Bŕ̂ask');
  const v = checkSourceName('́́', []);
  check('SRC-name-display-no-visible', !v.ok && v.refusal.code === 'name_no_visible' && refusalText(v.refusal) === 'The name must contain a letter, number, symbol or punctuation mark.', v.ok ? 'ok' : v.refusal.code);
}
{
  const got = ['', '   ', '\t'].map(s => nameCode(s));
  const r = checkSourceName(' ', []);
  check('SRC-name-blank', got.every(c => c === 'name_blank') && !r.ok && refusalText(r.refusal) === 'Type a name.', got.join());
  check('SRC-name-trim', nameCode('  Brask Logistics  ') === 'ok:Brask Logistics', nameCode('  Brask Logistics  '));
  const quoted: PrivateSource = { ...VAEL, name: 'Brask "Logistics"' };
  const q = checkSourceName('Brask "Logistics"', [quoted]);
  check('SRC-name-quotes', nameCode('Brask "Logistics"') === 'ok:Brask "Logistics"' && !q.ok && refusalText(q.refusal) === 'A source called “Brask ”Logistics”” already exists.', q.ok ? 'ok' : refusalText(q.refusal));
  const dollar = refusalText({ field: 'name', code: 'name_taken', other: 'A $& B $1' });
  check('SRC-name-copy-no-pattern', dollar === 'A source called “A $& B $1” already exists.', dollar);
}
{
  // Each of the four displayProblem messages (at the name's 40) maps to its S2 copy line: a changed message is a missing key here.
  const S2: [string, string, SourceRefusalCode, string][] = [
    ['too-long', 'z'.repeat(41), 'name_too_long', 'The name is too long: 40 characters at most (this one has {n}).'],
    ['invisible', 'a​b', 'name_invisible', INVISIBLE],
    ['marks', 'á́́', 'name_marks', 'No more than 2 combining marks in a row.'],
    ['no-visible', '́', 'name_no_visible', 'The name must contain a letter, number, symbol or punctuation mark.'],
  ];
  const msgs = S2.map(([, input]) => displayProblem(input, MAX_SOURCE_NAME));
  const keys = Object.keys(NAME_PROBLEM_REFUSALS).sort();
  check('SRC-name-copy-map messages', msgs.every(m => m !== null) && new Set(msgs).size === 4 && JSON.stringify([...msgs].sort()) === JSON.stringify(keys), `${JSON.stringify(msgs)} vs ${JSON.stringify(keys)}`);
  for (let i = 0; i < S2.length; i++) {
    const [label, , code, copy] = S2[i];
    const m = msgs[i] ?? '';
    check(`SRC-name-copy-map ${label}`, Object.hasOwn(NAME_PROBLEM_REFUSALS, m) && NAME_PROBLEM_REFUSALS[m] === code && SOURCE_REFUSAL_COPY[code] === copy, `${m} -> ${NAME_PROBLEM_REFUSALS[m]} -> ${SOURCE_REFUSAL_COPY[code]}`);
  }
  // The numbers in the copy are the code's: 40 is displayProblem's bound, 2 marks pass and 3 do not.
  check('SRC-name-copy-map numbers', MAX_SOURCE_NAME === 40 && displayProblem('a'.repeat(41), MAX_SOURCE_NAME) === 'must be 1-40 characters'
    && displayProblem('á́', MAX_SOURCE_NAME) === null && displayProblem('á́́', MAX_SOURCE_NAME) !== null);
}

// ---- index URLs (7.6) -------------------------------------------------------------------------------------------------------------------

const urlCode = (raw: string, others: PrivateSource[] = [], rules: SourceRules = RULES): string => { const r = checkIndexUrl(raw, others, rules); return r.ok ? `ok:${r.indexUrl}` : r.refusal.code; };
const refuses = (label: string, code: string, urls: string[], rules: SourceRules = RULES) => {
  const got = urls.map(u => urlCode(u, [], rules));
  check(label, got.every(c => c === code), urls.map((u, i) => `${esc(u)} -> ${got[i]}`).filter((_, i) => got[i] !== code).join('; '));
};
const H = 'https://plugins.example.org';
refuses('SRC-url-not-https', 'url_not_https', ['http://plugins.example.org/index.json', 'ftp://plugins.example.org/index.json', 'file:///index.json', 'wss://plugins.example.org/index.json']);
refuses('SRC-url-port', 'url_parts', [`${H}:8443/index.json`, `${H}:443/index.json`, `${H}:/index.json`, 'https://plugins.brask.example:8443/index.json']);
refuses('SRC-url-userinfo', 'url_parts', ['https://user@plugins.example.org/index.json', 'https://user:pw@plugins.example.org/index.json', 'https://@plugins.example.org/index.json', 'https://:pw@plugins.example.org/index.json']);
refuses('SRC-url-query', 'url_parts', [`${H}/index.json?x=1`, `${H}/index.json?`, `${H}/a?b/index.json`]);
refuses('SRC-url-fragment', 'url_parts', [`${H}/index.json#top`, `${H}/index.json#`]);
refuses('SRC-url-ip-literal', 'url_bad_host', ['https://192.168.1.20/plugins/index.json', 'http://192.168.1.20/plugins/index.json', 'https://8.8.8.8/index.json',
  'https://[::1]/index.json', 'https://[2001:4860::8888]/index.json', 'https://0x7f.1/index.json', 'https://2130706433/index.json', 'https://127.0.0.1:8123/index.json']);
refuses('SRC-url-localhost', 'url_bad_host', ['https://localhost/index.json', 'https://a.localhost/index.json', 'http://localhost/index.json']);
// API 1.36.0: a manifest may name local hosts with `localNetwork`; a marketplace source never may.
check('SRC-lan-strict: canonicalOrigin takes no local origin, so a source on this computer or the local network stays refused',
  ['http://localhost', 'https://localhost', 'http://192.168.1.20', 'https://192.168.1.20', 'https://[::1]', 'http://nas.example', 'https://nas'].every(o => { try { canonicalOrigin(o); return false; } catch { return true; } })
    && ['http://nas.example/index.json', 'http://10.0.0.5/index.json', 'https://nas/index.json', 'http://nas/index.json'].every(u => !urlCode(u).startsWith('ok:')));
refuses('SRC-url-not-dns', 'url_bad_host', ['https://plugins/index.json', 'https://plugins.example.org./index.json', 'https://plug_ins.example.org/index.json', 'https://-a.example.org/index.json']);
{
  const pad = (len: number): string => { const head = `${H}/`, tail = '/index.json'; return head + 'a'.repeat(len - head.length - tail.length) + tail; };
  const u300 = pad(MAX_INDEX_URL), u301 = pad(MAX_INDEX_URL + 1);
  check('SRC-url-too-long', u301.length === 301 && urlCode(u301) === 'url_too_long' && refusalText({ field: 'indexUrl', code: 'url_too_long' }) === 'The address is too long: 300 characters at most (this one has over 300).', urlCode(u301));
  check('SRC-url-300-accepted', u300.length === 300 && urlCode(u300) === `ok:${u300}`, urlCode(u300));
}
refuses('SRC-url-path', 'url_path', [`${H}/plugins.json`, `${H}/index.json/`, `${H}/index.jsonx`, `${H}/xindex.json`, `${H}/`, H, `${H}/index.JSON`]);
refuses('SRC-url-official', 'url_official', ['https://plugins.eve-cyno.dev/index.json', 'https://eve-cyno.dev/index.json', 'https://plugins.eve-cyno.dev/v1/index.json', 'https://a.b.eve-cyno.dev/x/index.json']);
check('SRC-url-official boundary', urlCode('https://noteve-cyno.dev/index.json') === 'ok:https://noteve-cyno.dev/index.json' && urlCode('https://eve-cyno.dev.example.org/index.json').startsWith('ok:'));
refuses('SRC-url-not-canonical', 'url_not_canonical', ['https://Plugins.Example.org/index.json', `${H}/a/../index.json`, `${H}/./index.json`, 'https://plugins.example.org\\index.json',
  'https:plugins.example.org/index.json', 'https:/plugins.example.org/index.json', 'https://bücher.example/index.json', `${H}/a b/index.json`, 'HTTPS://plugins.example.org/index.json']);
refuses('SRC-url-percent-unreserved-refused', 'url_not_canonical', [`${H}/%61/index.json`, `${H}/a/%7E/index.json`, `${H}/%7e/index.json`, `${H}/a%2D/index.json`, `${H}/%2E%2E/index.json`, `${H}/%30%5F/index.json`]);
// Hex case is insensitive (RFC 3986 6.2.2.1): a lowercase escape of a kept octet collides with the uppercase one, so it is refused with the uppercase hint.
refuses('SRC-url-percent-case-refused', 'url_not_canonical', [`${H}/%c3%bc/index.json`, `${H}/a%2fb/index.json`, `${H}/a%5cb/index.json`]);
check('SRC-url-percent-case-hint', ['%c3%bc', 'a%2fb', 'a%5cb'].every(p => { const r = checkIndexUrl(`${H}/${p}/index.json`, [], RULES); return !r.ok && r.refusal.href === `${H}/${p.replace(/%[0-9a-f]{2}/g, m => m.toUpperCase())}/index.json`; }));
check('SRC-url-percent-case-taken', (() => { const r = checkIndexUrl(`${H}/%c3%bc/index.json`, [{ ...CORVANE, indexUrl: `${H}/%C3%BC/index.json` }], RULES); return !r.ok && r.refusal.code === 'url_not_canonical'; })());
check('SRC-url-percent-unreserved-hint', checkIndexUrl(`${H}/%61/index.json`, [], RULES).ok === false && JSON.stringify(checkIndexUrl(`${H}/%61/index.json`, [], RULES)).includes(`${H}/a/index.json`), JSON.stringify(checkIndexUrl(`${H}/%61/index.json`, [], RULES)));
// A reserved or non-ASCII octet keeps its escape: the address is already canonical, the same one the URL parser makes.
check('SRC-url-percent-reserved-kept', urlCode(`${H}/a%20b/index.json`) === `ok:${H}/a%20b/index.json` && urlCode(`${H}/a%2Fb/index.json`) === `ok:${H}/a%2Fb/index.json`
  && urlCode(`${H}/%C3%BC/index.json`) === `ok:${H}/%C3%BC/index.json`, [`${H}/a%20b/index.json`, `${H}/a%2Fb/index.json`, `${H}/%C3%BC/index.json`].map(u => urlCode(u)).join());
refuses('SRC-url-malformed', 'url_malformed', ['', '   ', 'not a url', 'https://', 'plugins.example.org/index.json']);
{
  const r = checkIndexUrl('https://src.corvane.example/index.json', [CORVANE], RULES);
  check('SRC-url-taken', !r.ok && r.refusal.code === 'url_taken' && r.refusal.other === 'Corvane Group' && refusalText(r.refusal) === 'This address is already added as “Corvane Group”.', r.ok ? 'ok' : refusalText(r.refusal));
  check('SRC-url-taken other folder', urlCode('https://src.corvane.example/b/index.json', [CORVANE]) === 'ok:https://src.corvane.example/b/index.json');
}
{
  const ok = ['https://plugins.brask.example/eve-cyno/index.json', 'https://cdn.group.example/ostrel/index.json', 'https://a.example/index.json', 'https://xn--bcher-kva.example/index.json', ' https://a.example/x/index.json '];
  const got = ok.map(u => urlCode(u));
  check('SRC-url-accepted', got.every((c, i) => c === `ok:${ok[i].trim()}`), got.join());
  check('SRC-url-prefix', sourcePrefix('https://plugins.brask.example/eve-cyno/index.json') === 'https://plugins.brask.example/eve-cyno/' && sourcePrefix('https://a.example/index.json') === 'https://a.example/');
}
{
  const lb = 'http://127.0.0.1:8124/private/index.json';
  check('SRC-url-loopback-test-build', urlCode(lb, [], TEST_RULES) === `ok:${lb}` && urlCode('https://a.example/index.json', [], TEST_RULES) === 'ok:https://a.example/index.json', urlCode(lb, [], TEST_RULES));
  check('SRC-url-loopback-product-refused', urlCode(lb) === 'url_bad_host', urlCode(lb));
  refuses('SRC-url-loopback-test-build refused forms', 'url_parts', ['http://127.0.0.1/private/index.json', 'http://127.0.0.1:8124/private/index.json?x', 'http://u@127.0.0.1:8124/private/index.json', 'http://127.0.0.1:8124/private/index.json#'], TEST_RULES);
  check('SRC-url-loopback-test-build path', urlCode('http://127.0.0.1:8124/private/list.json', [], TEST_RULES) === 'url_path');
  check('SRC-url-loopback-test-build official', urlCode('http://127.0.0.1:8123/v1/index.json', [], TEST_RULES) === 'url_official', urlCode('http://127.0.0.1:8123/v1/index.json', [], TEST_RULES));
  check('SRC-url-loopback-test-build only 127.0.0.1', urlCode('http://localhost:8124/index.json', [], TEST_RULES) === 'url_bad_host' && urlCode('http://127.0.0.2:8124/index.json', [], TEST_RULES) === 'url_bad_host');
}

// ---- keys (7.6) -------------------------------------------------------------------------------------------------------------------------

const keyCode = (lines: string[]): string => { const r = checkSourceKeys(lines); return r.ok ? `ok:${r.keys.length}` : r.refusal.code; };
{
  const product = [...PRODUCT_KEYS.release, ...PRODUCT_KEYS.index];
  const got = product.map(k => keyCode([k]));
  check('SRC-key-product', product.length === 4 && got.every(c => c === 'key_product'), got.join());
  const pub = `untrusted comment: minisign public key 38CDA934D4E16F2B\r\n${PRODUCT_KEYS.index[0]}\r\n`;
  const raw = Buffer.from(PRODUCT_KEYS.index[1], 'base64');
  crypto.randomBytes(8).copy(raw, 2); // the standby index key's 32 bytes under another key id: known by its fingerprint, not its id
  const r = checkSourceKeys([raw.toString('base64')]);
  check('SRC-key-product forms', keyCode([pub]) === 'key_product' && keyCode([K1, PRODUCT_KEYS.release[0]]) === 'key_product' && !r.ok && r.refusal.code === 'key_product'
    && refusalText(r.refusal) === 'That is an EVE-Cyno key. Paste the key the group published.', `${keyCode([pub])} ${r.ok ? 'ok' : r.refusal.code}`);
  const testKeys = [...TEST_RELEASE_KEYS, ...TEST_INDEX_KEYS];
  check('SRC-key-test-keys', testKeys.every(k => keyCode([k]) === 'key_product'), `${testKeys.length} test keys`);
}
{
  const two = checkSourceKeys([K1, K2]);
  check('SRC-key-two', two.ok && two.keys.length === 2 && two.keys[0] === K1 && two.keys[1] === K2);
  const three = checkSourceKeys([K1, K2, K3]);
  check('SRC-key-three-refused', !three.ok && three.refusal.code === 'key_too_many' && refusalText(three.refusal) === 'Add at most two keys: a primary and a standby.', three.ok ? 'ok' : three.refusal.code);
  check('SRC-key-blank-ignored', keyCode(['', K1, '  ']) === 'ok:1' && keyCode([]) === 'key_bad' && keyCode(['  ']) === 'key_bad');
  const short = checkSourceKeys(['RWTW2t1dSxS60R6N3/e7/o7USYEBiSZTj7x9']); // the board's short key
  const sig = Buffer.concat([Buffer.from('ED', 'latin1'), crypto.randomBytes(40)]).toString('base64');
  check('SRC-key-bad', !short.ok && short.refusal.code === 'key_bad' && refusalText(short.refusal) === 'That is not a complete minisign public key. Paste the whole line.'
    && keyCode(['not a key']) === 'key_bad' && keyCode([sig]) === 'key_bad' && keyCode([K1 + '=']) === 'key_bad' && keyCode([`${K1}\n${K2}`]) === 'key_bad');
  check('SRC-key-duplicate', keyCode([K1, K1]) === 'key_duplicate' && keyCode([`untrusted comment: x\n${K1}`, K1]) === 'key_duplicate');
  const fromPub = checkSourceKeys([`untrusted comment: minisign public key\r\n${K2}\r\n`]);
  check('SRC-key-canonical', fromPub.ok && fromPub.keys.length === 1 && fromPub.keys[0] === K2, fromPub.ok ? fromPub.keys[0] : fromPub.refusal.code);
  // The checklist's fingerprint rule (SHA-256 of the 32 key bytes) and minisign's key id, on the product keys of "The signing keys".
  const idx = sourceKeyInfo(PRODUCT_KEYS.index[0]), rel = sourceKeyInfo(PRODUCT_KEYS.release[0]);
  check('SRC-key-fingerprint', idx.keyId === '38CDA934D4E16F2B' && idx.fingerprint === 'e83163d23dcb807af48d0d0477445e84d4d88b076c17a75e76770f908e84b053'
    && rel.keyId === 'AFF5AB971948ED90' && rel.fingerprint === 'a69aa1ed82ef26febd1970b7fa64cbd479f163a708f63fef4c4766c32d2aea23', JSON.stringify([idx, rel]));
}
{
  // The Add dialog's first refusal board: each field refused at once, with its own copy.
  const r = checkSource({ name: 'EVE-Cyno Marketplace', indexUrl: 'http://192.168.1.20/plugins/index.json', keys: ['RWTW2t1dSxS60R6N3/e7/o7USYEBiSZTj7x9'] }, [], RULES);
  const texts = r.ok ? [] : r.refusals.map(x => `${x.field}:${refusalText(x)}`);
  check('SRC-check-every-field', !r.ok && JSON.stringify(texts) === JSON.stringify([
    'name:That name is too close to a name EVE-Cyno uses. Use the name of the group.',
    'indexUrl:Use a public host name, not an IP address or localhost.',
    'keys:That is not a complete minisign public key. Paste the whole line.',
  ]), JSON.stringify(texts));
  const ok = checkSource({ name: ' Brask ', indexUrl: 'https://plugins.brask.example/eve-cyno/index.json', keys: [K1, K2] }, [], RULES);
  check('SRC-check-ok', ok.ok && ok.value.name === 'Brask' && ok.value.indexUrl === 'https://plugins.brask.example/eve-cyno/index.json' && ok.value.keys.length === 2);
}
{
  const codes = Object.keys(SOURCE_REFUSAL_COPY) as SourceRefusalCode[];
  check('SRC-copy-every-code', codes.length >= 20 && codes.every(c => typeof SOURCE_REFUSAL_COPY[c] === 'string' && SOURCE_REFUSAL_COPY[c].length > 0), String(codes.length));
  check('SRC-copy-full-from-constants', SOURCE_REFUSAL_COPY.sources_full === `You can have at most ${MAX_SOURCES} private sources. Each one is checked every ${INDEX_EVERY_MS / 3_600_000} hours. Remove one to add another.`
    && SOURCE_REFUSAL_COPY.sources_full === 'You can have at most 8 private sources. Each one is checked every 4 hours. Remove one to add another.', SOURCE_REFUSAL_COPY.sources_full);
}

{
  // url_not_canonical shows the address the code computed, as text.
  const form = (u: string): string => { const r = checkIndexUrl(u, [], RULES); return r.ok ? 'ok' : r.refusal.code === 'url_not_canonical' ? refusalText(r.refusal) : r.refusal.code; };
  const say = (href: string): string => `Use the address in this form: ${href}.`;
  check('SRC-url-canonical-copy upper-case host', form('https://Plugins.Example.org/index.json') === say(`${H}/index.json`), form('https://Plugins.Example.org/index.json'));
  check('SRC-url-canonical-copy dot segments', form(`${H}/a/./b/index.json`) === say(`${H}/a/b/index.json`) && form(`${H}/a/../index.json`) === say(`${H}/index.json`)
    && form(`${H}/a/b/../c/index.json`) === say(`${H}/a/c/index.json`), form(`${H}/a/b/../c/index.json`));
  check('SRC-url-canonical-copy percent-encoding', form(`${H}/a b/index.json`) === say(`${H}/a%20b/index.json`) && form(`${H}/%2e/index.json`) === say(`${H}/index.json`)
    && form(`${H}/caf\u00e9/index.json`) === say(`${H}/caf%C3%A9/index.json`), form(`${H}/%2e/index.json`));
  check('SRC-url-canonical-copy trailing dot', form(`${H}/a./../index.json`) === say(`${H}/index.json`) && form('https://plugins.example.org./index.json') === 'url_bad_host', form(`${H}/a./../index.json`));
  check('SRC-url-canonical-copy text, never a pattern', form(`${H}/a$&/./index.json`) === say(`${H}/a$&/index.json`) && SOURCE_REFUSAL_COPY.url_not_canonical === 'Use the address in this form: {href}.', form(`${H}/a$&/./index.json`));
  check('SRC-copy-one-pass: a name that reads like a placeholder stays as typed', refusalText({ field: 'name', code: 'name_taken', other: 'A {href} {n}' }) === 'A source called “A {href} {n}” already exists.', refusalText({ field: 'name', code: 'name_taken', other: 'A {href} {n}' }));
  check('SRC-url-malformed copy stays', SOURCE_REFUSAL_COPY.url_malformed === 'Starts with https://, ends in /index.json.' && form('not a url') === 'url_malformed');
  check('SRC-key-duplicate copy', SOURCE_REFUSAL_COPY.key_duplicate === 'These two keys are the same. Paste a different standby key, or leave it empty.'
    && refusalText({ field: 'keys', code: 'key_duplicate' }) === 'These two keys are the same. Paste a different standby key, or leave it empty.'
    && SOURCE_REFUSAL_COPY.key_duplicate !== SOURCE_REFUSAL_COPY.key_too_many);
}
// ---- the store (7.1) --------------------------------------------------------------------------------------------------------------------

const readFile = (f: string): Record<string, unknown> => JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
const asideOf = (dir: string): string[] => fs.readdirSync(dir).filter(f => /^sources\.json\.corrupt-\d+(-\d+)?$/.test(f));

{
  const d = profile(), file = sourcesFile(d);
  const s = store(file);
  check('SRC-store-path', file === path.join(d, 'market', 'sources.json'));
  check('SRC-store-missing', s.status() === 'missing' && s.list().length === 0 && !fs.existsSync(path.join(d, 'market')), s.status());
  const a = s.add(src('Vael Industries', 'vael.example'));
  const b = s.add({ name: '  Corvane Group ', indexUrl: ' https://src.corvane.example/index.json ', keys: [K1, `untrusted comment: x\n${K2}`] });
  const f = readFile(file);
  const shape = JSON.stringify(Object.keys(f)) === JSON.stringify(['schema', 'sources', 'removed']) && f.schema === 1 && Array.isArray(f.removed) && (f.removed as unknown[]).length === 0;
  const entries = f.sources as Record<string, unknown>[];
  check('SRC-store-file-shape', shape && entries.length === 2 && entries.every(e => JSON.stringify(Object.keys(e)) === JSON.stringify(['id', 'name', 'indexUrl', 'keys', 'added'])), JSON.stringify(f));
  check('SRC-store-trimmed', b.name === 'Corvane Group' && b.indexUrl === 'https://src.corvane.example/index.json' && b.keys.length === 2 && b.keys[1] === K2, JSON.stringify(b));
  check('SRC-store-id', /^[0-9a-f]{16}$/.test(a.id) && /^[0-9a-f]{16}$/.test(b.id) && a.id !== b.id && isTime(a.added), `${a.id} ${b.id} ${a.added}`);
  if (process.platform !== 'win32') check('SRC-store-mode', (fs.statSync(file).mode & 0o777) === 0o600, (fs.statSync(file).mode & 0o777).toString(8));
  const again = store(file);
  check('SRC-store-roundtrip', again.status() === 'ok' && JSON.stringify(again.list()) === JSON.stringify(s.list()) && JSON.stringify(again.list()) === JSON.stringify([a, b]), JSON.stringify(again.list()));
  const l = again.list(); l[0].keys.push('x'); l[0].name = 'changed';
  check('SRC-store-copies', again.list()[0].keys.length === 1 && again.list()[0].name === 'Vael Industries' && again.get(a.id)?.name === 'Vael Industries' && again.get('0000000000000000') === undefined);
  const dup = throws(() => again.add(src('Vаel Industries', 'other.example')));
  check('SRC-store-add-refused', codeOf(dup) === 'refused' && refusalsOf(dup).map(x => x.code).join() === 'name_taken' && again.list().length === 2, `${codeOf(dup)} ${JSON.stringify(refusalsOf(dup))}`);
  const dupUrl = throws(() => again.add(src('Other', 'src.corvane.example')));
  check('SRC-store-add-url-taken', codeOf(dupUrl) === 'refused' && refusalsOf(dupUrl)[0]?.code === 'url_taken' && refusalsOf(dupUrl)[0]?.other === 'Corvane Group');
  const chk = again.check({ name: 'Corvane Group', indexUrl: 'https://src.corvane.example/index.json', keys: [K3] }, b.id);
  check('SRC-store-check-except', chk.ok, chk.ok ? '' : JSON.stringify(chk.refusals));
}
{
  // Ids: random, 16 lower hex, never one in use or among the removal markers (a reused id would hand old plugins to a new source).
  const d = profile(), file = sourcesFile(d);
  const ids = ['aaaaaaaaaaaaaaaa', 'aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'AAAAAAAAAAAAAAAA', 'short', 'aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'];
  let i = 0;
  const s = store(file, { io: { randomId: () => ids[i++] } });
  const a = s.add(src('A', 'a.example'));
  s.remove(a.id);
  const b = s.add(src('B', 'b.example'));
  const c = s.add(src('C', 'c.example'));
  check('SRC-store-id-unique', a.id === 'aaaaaaaaaaaaaaaa' && b.id === 'bbbbbbbbbbbbbbbb' && c.id === 'cccccccccccccccc', `${a.id} ${b.id} ${c.id}`);
}
{
  // Never an id an install record names either (a record bound to an id the store forgot, after a damaged file or an
  // evicted marker, would be handed to the new source); while the records are held the id is not known to be free: busy, nothing written.
  const d = profile(), file = sourcesFile(d);
  const ids = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'];
  let i = 0, held = false;
  const asked: number[] = [];
  const s = store(file, { io: { randomId: () => ids[i++] }, inUse: () => { asked.push(i); if (held) throw Object.assign(new Error('held'), { code: 'busy' }); return ['aaaaaaaaaaaaaaaa']; } });
  const a = s.add(src('A', 'a.example'));
  held = true;
  const e = throws(() => s.add(src('B', 'b.example')));
  const written = fs.readFileSync(file, 'utf8');
  check('SRC-store-id-records: a new id is never one an install record names; held records refuse the add (busy) and nothing is written',
    a.id === 'bbbbbbbbbbbbbbbb' && codeOf(e) === 'busy' && s.list().length === 1 && JSON.parse(written).sources.length === 1 && asked.length === 2, JSON.stringify({ a: a.id, e: codeOf(e), asked }));
}
{
  const d = profile(), file = sourcesFile(d);
  const s = store(file);
  for (let i = 0; i < MAX_SOURCES; i++) s.add(src(`Group ${i}`, `g${i}.example`));
  const before = fs.readFileSync(file, 'utf8');
  const e = throws(() => s.add(src('EVE-Cyno', 'g9.example')));
  check('SRC-store-cap', MAX_SOURCES === 8 && s.list().length === 8 && codeOf(e) === 'refused' && JSON.stringify(refusalsOf(e)) === JSON.stringify([{ field: 'sources', code: 'sources_full' }])
    && fs.readFileSync(file, 'utf8') === before, `${codeOf(e)} ${JSON.stringify(refusalsOf(e))}`);
  s.remove(s.list()[3].id);
  check('SRC-store-cap-after-remove', s.add(src('Group 9', 'g9.example')).name === 'Group 9' && s.list().length === 8);
}
{
  const d = profile(), file = sourcesFile(d);
  let now = Date.parse('2026-11-18T12:00:00.000Z');
  const s = store(file, { io: { now: () => now } });
  const a = s.add(src('Vael Industries', 'vael.example')), b = s.add(src('Corvane Group', 'src.corvane.example'));
  now += 60_000;
  const m = s.remove(a.id);
  check('SRC-store-remove-marker', m.id === a.id && m.removed === '2026-11-18T12:01:00.000Z' && s.list().length === 1 && JSON.stringify(s.removed()) === JSON.stringify([m]), JSON.stringify(s.removed()));
  const again = store(file);
  check('SRC-store-binding', again.bindingOf(a.id) === 'removed' && again.bindingOf(b.id) === 'bound' && again.bindingOf(undefined) === 'official' && again.bindingOf('0123456789abcdef') === 'unknown',
    `${again.bindingOf(a.id)} ${again.bindingOf(b.id)} ${again.bindingOf(undefined)}`);
  const e = throws(() => again.remove('0123456789abcdef')), before = fs.readFileSync(file, 'utf8');
  check('SRC-store-not-found', codeOf(e) === 'not_found' && codeOf(throws(() => again.setKeys('0123456789abcdef', [K1]))) === 'not_found' && fs.readFileSync(file, 'utf8') === before);
  const re = again.add(src('Vael Industries', 'vael.example', a.keys));
  check('SRC-store-readd-new-id', re.id !== a.id && again.bindingOf(a.id) === 'removed' && again.bindingOf(re.id) === 'bound' && re.indexUrl === a.indexUrl, `${re.id} ${a.id}`);
  const before2 = again.get(b.id)!;
  const ch = again.setKeys(b.id, [`untrusted comment: new\n${K3}`, K1]);
  check('SRC-store-set-keys', ch.id === b.id && ch.name === b.name && ch.indexUrl === b.indexUrl && ch.added === before2.added && JSON.stringify(ch.keys) === JSON.stringify([K3, K1])
    && JSON.stringify(store(file).get(b.id)?.keys) === JSON.stringify([K3, K1]));
  const pk = throws(() => again.setKeys(b.id, [PRODUCT_KEYS.index[0]])), three = throws(() => again.setKeys(b.id, [K1, K2, K3]));
  check('SRC-store-set-keys-refused', codeOf(pk) === 'refused' && refusalsOf(pk)[0]?.code === 'key_product' && refusalsOf(three)[0]?.code === 'key_too_many' && JSON.stringify(again.get(b.id)?.keys) === JSON.stringify([K3, K1]));
}
{
  const d = profile(), file = sourcesFile(d);
  const s = store(file);
  const ids: string[] = [];
  for (let i = 0; i <= MAX_REMOVED_MARKERS; i++) { const x = s.add(src(`Group ${i}`, `g${i}.example`)); ids.push(x.id); s.remove(x.id); }
  const r = store(file).removed();
  check('SRC-store-marker-cap', MAX_REMOVED_MARKERS === 32 && r.length === 32 && r[0].id === ids[1] && r[31].id === ids[32] && store(file).bindingOf(ids[0]) === 'unknown' && store(file).bindingOf(ids[1]) === 'removed', `${r.length}`);
}
{
  // A write that fails changes nothing in memory, logs its code only, and the next write goes through.
  const d = profile(), file = sourcesFile(d);
  let fail = true;
  const s = store(file, { io: { write: (f, data) => { if (fail) throw Object.assign(new Error('denied'), { code: 'EACCES' }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } } });
  let e: unknown = null;
  const logs = logsOf(() => { e = throws(() => s.add(src('Vael Industries', 'vael.example'))); });
  check('SRC-store-write-fail', codeOf(e) === 'EACCES' && s.list().length === 0 && !fs.existsSync(file) && logs.join('\n') === 'MARKET sources_write_failed EACCES', `${codeOf(e)} ${JSON.stringify(logs)}`);
  fail = false;
  check('SRC-store-write-fail-then-ok', s.add(src('Vael Industries', 'vael.example')).name === 'Vael Industries' && store(file).list().length === 1);
}
{
  // Unknown fields (a later version's) are dropped, never a reason to set the file aside.
  const d = profile(), file = sourcesFile(d);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 1, extra: true, sources: [{ ...VAEL, colour: 'red' }], removed: [{ id: CORVANE.id, removed: VAEL.added, why: 'x' }] }));
  const s = store(file);
  s.add(src('Brask', 'brask.example'));
  const f = readFile(file);
  check('SRC-store-unknown-fields', s.status() === 'ok' && asideOf(path.dirname(file)).length === 0 && !('extra' in f) && !('colour' in (f.sources as Record<string, unknown>[])[0])
    && !('why' in (f.removed as Record<string, unknown>[])[0]) && s.bindingOf(CORVANE.id) === 'removed', JSON.stringify(f));
}

// ---- a damaged file: set aside, an empty list, one notice; nothing uninstalled -----------------------

const NOTICE = { title: 'Plugin sources could not be read.', body: 'Plugins from them stay off until you add their sources again.' };
{
  const d = profile(), file = sourcesFile(d), dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const bad = '{"schema":1,"sources":[{"id":"0123456789abcdef","name":"Vael Indus';
  fs.writeFileSync(file, bad);
  const notices: { title: string; body: string }[] = [];
  let s!: SourceStore;
  const logs = logsOf(() => { s = store(file, { onDamaged: x => notices.push(x) }); s.list(); s.status(); s.list(); });
  const aside = asideOf(dir);
  check('SRC-store-corrupt-aside', !fs.existsSync(file) && aside.length === 1 && fs.readFileSync(path.join(dir, aside[0]), 'utf8') === bad && s.status() === 'damaged' && s.list().length === 0
    && s.setAside() && s.bindingOf('0123456789abcdef') === 'unknown', `${aside.join()} ${s.status()}`);
  check('SRC-store-corrupt-notice', notices.length === 1 && JSON.stringify(notices[0]) === JSON.stringify(NOTICE) && JSON.stringify(sourcesDamagedNotice()) === JSON.stringify(NOTICE), JSON.stringify(notices));
  check('SRC-store-corrupt-log', logs.includes('MARKET sources_damaged') && !logs.some(x => /Vael|example|sources\.json/.test(x)), JSON.stringify(logs));
  const a = s.add(src('Vael Industries', 'vael.example'));
  const next = store(file, { onDamaged: x => notices.push(x) });
  check('SRC-store-corrupt-then-add', a.name === 'Vael Industries' && fs.existsSync(file) && asideOf(dir).length === 1 && next.status() === 'ok' && next.list().length === 1 && !next.setAside() && notices.length === 1);
}
{
  // A file that parses but breaks a rule of the store is damaged too, and set aside the same way.
  const good = { id: '0123456789abcdef', name: 'Vael Industries', indexUrl: 'https://vael.example/index.json', keys: [K1], added: '2026-11-18T10:00:00.000Z' };
  const other = { ...good, id: 'fedcba9876543210', name: 'Corvane Group', indexUrl: 'https://src.corvane.example/index.json' };
  const marker = { id: '1111111111111111', removed: '2026-11-18T10:00:00.000Z' };
  const many = (k: number) => Array.from({ length: k }, (_, i) => ({ ...good, id: i.toString(16).padStart(16, '0'), name: `Group ${i}`, indexUrl: `https://g${i}.example/index.json` }));
  const markers = (k: number) => Array.from({ length: k }, (_, i) => ({ ...marker, id: (0x10000 + i).toString(16).padStart(16, '0') }));
  const cases: [string, unknown][] = [
    ['array', []], ['schema-2', { schema: 2, sources: [], removed: [] }], ['no-removed', { schema: 1, sources: [] }], ['sources-object', { schema: 1, sources: {}, removed: [] }],
    ['nine', { schema: 1, sources: many(9), removed: [] }], ['dup-id', { schema: 1, sources: [good, { ...other, id: good.id }], removed: [] }],
    ['bad-id', { schema: 1, sources: [{ ...good, id: '0123456789ABCDEF' }], removed: [] }], ['reserved-name', { schema: 1, sources: [{ ...good, name: 'EVE-Cyno Marketplace' }], removed: [] }],
    ['untrimmed-name', { schema: 1, sources: [{ ...good, name: ' Vael' }], removed: [] }], ['dup-name', { schema: 1, sources: [good, { ...other, name: 'Vаel Industries' }], removed: [] }],
    ['bad-url', { schema: 1, sources: [{ ...good, indexUrl: 'https://Vael.example/index.json' }], removed: [] }], ['dup-url', { schema: 1, sources: [good, { ...other, indexUrl: good.indexUrl }], removed: [] }],
    ['product-key', { schema: 1, sources: [{ ...good, keys: [PRODUCT_KEYS.index[0]] }], removed: [] }], ['three-keys', { schema: 1, sources: [{ ...good, keys: [K1, K2, K3] }], removed: [] }],
    ['no-keys', { schema: 1, sources: [{ ...good, keys: [] }], removed: [] }], ['pub-text-key', { schema: 1, sources: [{ ...good, keys: [`untrusted comment: x\n${K1}`] }], removed: [] }],
    ['bad-added', { schema: 1, sources: [{ ...good, added: 'yesterday' }], removed: [] }], ['33-markers', { schema: 1, sources: [], removed: markers(33) }],
    ['bad-marker', { schema: 1, sources: [], removed: [{ id: 'x', removed: marker.removed }] }], ['marker-of-live', { schema: 1, sources: [good], removed: [{ ...marker, id: good.id }] }],
    ['dup-marker', { schema: 1, sources: [], removed: [marker, marker] }], ['key-number', { schema: 1, sources: [{ ...good, keys: [1] }], removed: [] }],
  ];
  const bad: string[] = [];
  for (const [label, v] of cases) {
    const d = profile(), file = sourcesFile(d);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(v));
    let s!: SourceStore, notes = 0;
    logsOf(() => { s = store(file, { onDamaged: () => { notes++; } }); s.list(); });
    if (!(s.status() === 'damaged' && asideOf(path.dirname(file)).length === 1 && !fs.existsSync(file) && notes === 1)) bad.push(`${label}:${s.status()}`);
  }
  check('SRC-store-corrupt-shapes', bad.length === 0, bad.join());
  const d = profile(), file = sourcesFile(d);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 1, sources: many(8), removed: markers(32) }));
  check('SRC-store-file-at-the-limits', store(file).status() === 'ok' && store(file).list().length === 8 && store(file).removed().length === 32);
}
if (process.platform !== 'win32' && process.getuid?.() !== 0) {
  // The damaged file could not be moved (a folder without write access): it is never written over, so it is never lost.
  const d = profile(), file = sourcesFile(d), dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, 'not json');
  fs.chmodSync(dir, 0o500);
  try {
    let s!: SourceStore, notes = 0;
    logsOf(() => { s = store(file, { onDamaged: () => { notes++; } }); s.list(); });
    const e = throws(() => s.add(src('Vael Industries', 'vael.example')));
    check('SRC-store-corrupt-not-moved', s.status() === 'damaged' && notes === 1 && codeOf(e) === 'busy' && fs.readFileSync(file, 'utf8') === 'not json', `${s.status()} ${codeOf(e)}`);
  } finally { fs.chmodSync(dir, 0o700); }
} else console.log('SKIP SRC-store-corrupt-not-moved: needs a POSIX folder permission a non-root user cannot bypass');

// A whole profile as bytes: every file and folder (path, kind, content hash), so a test can show what changed.
function tree(dir: string, base = dir, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name), rel = path.relative(base, p);
    if (e.isDirectory()) { out.push(`d ${rel}`); tree(p, base, out); }
    else out.push(`f ${rel} ${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`);
  }
  return out;
}
// A profile with two plugins from the marketplace (their folders, install records, state.json) and the sources file `sources` (or none).
function marketProfile(sources: string | null): { d: string; file: string; ids: string[] } {
  const d = profile(), market = path.join(d, 'market');
  fs.mkdirSync(market, { recursive: true });
  const ids = ['com.brask.jf-transport', 'com.vael.market-watch'];
  const records: Record<string, unknown> = {};
  for (const id of ids) {
    const dir = path.join(d, 'plugins', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0' }));
    fs.writeFileSync(path.join(dir, 'main.js'), '// plugin');
    const st = fs.lstatSync(dir, { bigint: true });
    records[id] = { version: '1.0.0', sha256: 'a'.repeat(64), firstParty: false, dev: String(st.dev), ino: String(st.ino), at: '2026-10-27T10:00:00.000Z' };
  }
  fs.writeFileSync(path.join(market, 'installed.json'), JSON.stringify(records, null, 2) + '\n');
  fs.writeFileSync(path.join(market, 'state.json'), JSON.stringify({ seen: { generated: '2026-10-27T10:00:00Z', catalog: 'b'.repeat(64) }, autoPlugins: true }, null, 2) + '\n');
  if (sources !== null) fs.writeFileSync(path.join(market, 'sources.json'), sources);
  return { d, file: path.join(market, 'sources.json'), ids };
}
{
  const { d, file, ids } = marketProfile('\u0000\u0001 damaged');
  const before = tree(d).filter(x => !x.includes('sources.json'));
  let s!: SourceStore;
  logsOf(() => { s = store(file); s.list(); });
  const afterRead = tree(d);
  const added = s.add(src('Vael Industries', 'vael.example'));
  const afterAdd = tree(d);
  const others = (t: string[]) => t.filter(x => !x.includes('sources.json'));
  const recs = new InstallRecords(path.join(d, 'market', 'installed.json'));
  check('SRC-store-corrupt-nothing-uninstalled', JSON.stringify(others(afterRead)) === JSON.stringify(before) && JSON.stringify(others(afterAdd)) === JSON.stringify(before)
    && ids.every(id => fs.existsSync(path.join(d, 'plugins', id, 'plugin.json')) && recs.get(id)?.version === '1.0.0')
    && afterRead.filter(x => x.includes('sources.json.corrupt-')).length === 1 && afterAdd.filter(x => x.includes('sources.json.corrupt-')).length === 1
    && s.bindingOf('0123456789abcdef') === 'unknown' && added.id !== '0123456789abcdef', JSON.stringify(afterAdd.filter(x => !before.includes(x))));
}
{
  // SRC-profile-0.1.0 (conventions.md): a 0.1.0 profile has no sources.json and records without a source: every plugin is official, nothing is
  // written, nothing is disabled, no notice.
  const { d, file, ids } = marketProfile(null);
  const before = tree(d);
  const stamp = fs.statSync(path.join(d, 'market')).mtimeMs;
  let notes = 0;
  const s = store(file, { onDamaged: () => { notes++; } });
  const recs = new InstallRecords(path.join(d, 'market', 'installed.json'));
  const bindings = ids.map(id => s.bindingOf((recs.get(id) as { source?: string } | undefined)?.source));
  check('SRC-profile-0.1.0', s.status() === 'missing' && s.list().length === 0 && s.removed().length === 0 && !s.setAside() && notes === 0 && bindings.every(b => b === 'official')
    && ids.every(id => recs.get(id) !== undefined) && JSON.stringify(tree(d)) === JSON.stringify(before) && fs.statSync(path.join(d, 'market')).mtimeMs === stamp, bindings.join());
}

// ---- a file held by another process (Windows): not "empty"; nothing written, moved or disabled; read again later ---------------------

{
  const d = profile(), file = sourcesFile(d);
  const first = store(file);
  const a = first.add(src('Vael Industries', 'vael.example')), b = first.add(src('Corvane Group', 'src.corvane.example'));
  first.remove(a.id);
  const bytes = fs.readFileSync(file, 'utf8');
  let held = true, reads = 0, now = 1_000_000, notes = 0;
  const io = {
    read: { readFileSync: (f: string, enc: 'utf8') => { reads++; if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); }, win32: true, sleep: () => {} },
    now: () => now,
  };
  let s!: SourceStore;
  const logs = logsOf(() => {
    s = store(file, { io, onDamaged: () => { notes++; } });
    s.list();
  });
  const add = throws(() => s.add(src('Brask', 'brask.example'))), rm = throws(() => s.remove(b.id)), keys = throws(() => s.setKeys(b.id, [K1])), chk = throws(() => s.check(src('Brask', 'brask.example')));
  check('SRC-store-busy', s.status() === 'busy' && s.list().length === 0 && s.removed().length === 0 && s.bindingOf(b.id) === 'busy' && s.bindingOf(a.id) === 'busy' && s.bindingOf(undefined) === 'official'
    && [add, rm, keys, chk].every(e => codeOf(e) === 'busy') && notes === 0, `${s.status()} ${[add, rm, keys, chk].map(codeOf).join()}`);
  check('SRC-store-busy-untouched', fs.readFileSync(file, 'utf8') === bytes && asideOf(path.dirname(file)).length === 0 && fs.readdirSync(path.dirname(file)).length === 1, fs.readdirSync(path.dirname(file)).join());
  check('SRC-store-busy-log', logs.filter(x => x === 'MARKET sources_busy').length === 1 && !logs.some(x => /Vael|example/.test(x)), JSON.stringify(logs));
  const r0 = reads;
  held = false;
  s.list(); s.status();
  const within = reads === r0 && s.status() === 'busy';
  now += 1000;
  check('SRC-store-busy-retry', within && s.status() === 'ok' && s.list().length === 1 && s.bindingOf(b.id) === 'bound' && s.bindingOf(a.id) === 'removed' && reads > r0 && notes === 0, `within=${within} ${s.status()} reads=${reads - r0}`);
  check('SRC-store-busy-then-write', s.add(src('Brask', 'brask.example')).name === 'Brask' && store(file).list().length === 2);
}

// ---- the index clients: MarketSources over in-memory indexes signed here, a fake clock and recorded timers ----------

type Signer = { line: string; key: MinisignKey; sign(data: Buffer, trusted: string): string };
/** A throwaway minisign key made in the run (a group's own key: never one the app pins). */
function newSigner(): Signer {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8);
  const line = Buffer.concat([Buffer.from('Ed', 'latin1'), id, Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')]).toString('base64');
  return {
    line, key: parsePublicKey(line),
    sign(data, trusted) {
      const sig = crypto.sign(null, blake2b512(data), privateKey), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), privateKey);
      return ['untrusted comment: selftest-market-sources', Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64'), `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
    },
  };
}
const UA = 'EVE-Cyno/0.9.0';
const J = JSON.stringify;
const DAY = 86_400_000;
let clock = Date.parse('2026-11-18T12:00:00Z');
const stamp = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
type Req = { url: string; publicOnly: boolean; lookup: boolean; loopback: boolean; ua: string; inm: string | null };
type Obj = Record<string, unknown>;

/** One index served from memory under `prefix`: the head (signed by `signer`, or by `signWith`), its catalogs, and the requests it saw. */
class Idx {
  head: Buffer | null = null;
  sig = '';
  readonly cats = new Map<string, Buffer>();
  readonly reqs: Req[] = [];
  /**
   * A server that tells installs apart. Each 200 of the head carries a new tag (`tags`: tag -> the head's SHA-256), and a request whose
   * If-None-Match names a tag handed out with the head served now gets a 304 (`notModified` counts them): the tag comes back as an id.
   */
  etags = false;
  readonly tags = new Map<string, string>();
  notModified = 0;
  constructor(readonly prefix: string, readonly signer: Signer) {}
  get url(): string { return `${this.prefix}index.json`; }
  publish(plugins: unknown[], o: { revoked?: unknown[]; signWith?: Signer; catalogPrefix?: string } = {}): void {
    clock += 60_000;
    const generated = stamp(clock - 1000);
    const cat = Buffer.from(J({ schema: 1, generated, plugins, revoked: o.revoked ?? [] }));
    this.cats.set(sha(cat), cat);
    this.head = Buffer.from(J({ schema: 1, generated, expires: stamp(clock + 60 * DAY), catalog: { url: `${o.catalogPrefix ?? this.prefix}catalog/${sha(cat)}.json`, sha256: sha(cat), size: cat.length } }));
    this.sig = (o.signWith ?? this.signer).sign(this.head, `eve-cyno-index v1 ${generated}`);
  }
  answer(url: string, o: Parameters<typeof fetchBounded>[1]): FetchResult {
    this.reqs.push({ url, publicOnly: o.publicOnly !== undefined, lookup: o.publicOnly?.lookup !== undefined, loopback: o.allowLoopbackHttp === true, ua: o.userAgent, inm: o.etag ?? null });
    if (url === this.url && this.head && this.etags) {
      const inm = o.etag ?? null;
      if (inm !== null && this.tags.get(inm) === sha(this.head)) { this.notModified++; return { ok: true, status: 304 }; }
      const tag = `"uid-${crypto.randomBytes(4).toString('hex')}-${this.tags.size + 1}"`;
      this.tags.set(tag, sha(this.head));
      return { ok: true, status: 200, body: this.head, etag: tag };
    }
    if (url === this.url) return this.head ? { ok: true, status: 200, body: this.head, etag: null } : { ok: false, error: 'http_status', status: 404 };
    if (url === `${this.url}.minisig`) return this.head ? { ok: true, status: 200, body: Buffer.from(this.sig), etag: null } : { ok: false, error: 'http_status', status: 404 };
    const m = /\/catalog\/([0-9a-f]{64})\.json$/.exec(url);
    const c = m && url.startsWith(this.prefix) ? this.cats.get(m[1]) : undefined;
    return c ? { ok: true, status: 200, body: c, etag: null } : { ok: false, error: 'http_status', status: 404 };
  }
}
/** One fetch for every index: each request goes to the index whose prefix it starts with (none: 404). */
const net = (idxs: Idx[]): typeof fetchBounded => (async (url: string, o: Parameters<typeof fetchBounded>[1]) => {
  const i = idxs.find(x => url.startsWith(x.prefix));
  return i ? i.answer(url, o) : { ok: false, error: 'http_status', status: 404 };
}) as typeof fetchBounded;

const listing = (prefix: string, id: string, o: { type?: 'plugin' | 'theme'; firstParty?: boolean; name?: string; author?: string } = {}): Obj => ({
  id, type: o.type ?? 'plugin', name: o.name ?? `Plugin ${id.split('.').pop()}`, author: o.author ?? 'Brask Tools', ...(o.firstParty ? { firstParty: true } : {}),
  summary: 'A plugin.', description: '', categories: [o.type === 'theme' ? 'themes' : 'tools'], source: null,
  versions: [{ version: '1.0.0', released: '2026-11-01', changes: '', archive: { url: `${prefix}archives/${id}-1.0.0.zip`, sha256: 'ab'.repeat(32), size: 100 },
    ...(o.type === 'theme' ? {} : { engines: '^1.0.0', permissions: {} }) }],
});

const OFFICIAL = newSigner();
const BRASK_PREFIX = 'https://plugins.brask.example/eve-cyno/', VAEL_PREFIX = 'https://vael.example/';
type Timer = { ms: number; fn: () => void; cancelled: boolean };
type SW = {
  d: string; market: string; store: SourceStore; official: MarketClient; officialIdx: Idx; brask: PrivateSource; vael: PrivateSource; braskIdx: Idx; vaelIdx: Idx;
  timers: Timer[]; on: { v: boolean }; bound: Map<string, string | null>; ms: MarketSources; make(): MarketSources;
};
/** A profile with the official index and two private sources (Brask, Vael), each served from memory; `make` is a start of the app. */
function sourcesWorld(o: { fetch?: (idxs: Idx[]) => typeof fetchBounded; download?: typeof downloadVerified; lookup?: LookupAll } = {}): SW {
  const d = profile(), market = path.join(d, 'market');
  const store = new SourceStore(sourcesFile(d), RULES);
  const braskIdx = new Idx(BRASK_PREFIX, newSigner()), vaelIdx = new Idx(VAEL_PREFIX, newSigner()), officialIdx = new Idx(MARKET_URL_PREFIX, OFFICIAL);
  const brask = store.add({ name: 'Brask Logistics', indexUrl: braskIdx.url, keys: [braskIdx.signer.line] });
  const vael = store.add({ name: 'Vael Industries', indexUrl: vaelIdx.url, keys: [vaelIdx.signer.line] });
  const w = { d, market, store, officialIdx, braskIdx, vaelIdx, brask, vael, timers: [], on: { v: true }, bound: new Map() } as unknown as SW;
  const later = (fn: () => void, ms: number): (() => void) => { const t: Timer = { ms, fn, cancelled: false }; w.timers.push(t); return () => { t.cancelled = true; }; };
  w.make = () => {
    const official = new MarketClient({
      dir: market, keys: [OFFICIAL.key], indexUrl: INDEX_URL, prefix: MARKET_URL_PREFIX, allowLoopbackHttp: false, userAgent: UA, fetch: net([officialIdx]),
      checkOn: () => w.on.v, now: () => clock, later, admit: listingAdmit,
    });
    w.official = official;
    w.ms = new MarketSources({
      official, store: new SourceStore(sourcesFile(d), RULES), dir: market, testBuild: false, userAgent: UA, checkOn: () => w.on.v, now: () => clock, later,
      fetch: (o.fetch ?? net)([braskIdx, vaelIdx]), download: o.download ?? (async () => ({ ok: false, error: 'http_status' })) as unknown as typeof downloadVerified,
      admit: listingAdmit, boundSource: id => w.bound.get(id), ...(o.lookup ? { lookup: o.lookup } : {}),
    });
    return w.ms;
  };
  w.make();
  return w;
}
const idsOf = (c: MarketClient | undefined): string[] => (c?.catalog()?.plugins ?? []).map(l => l.id);
const phaseOf = (c: MarketClient | undefined): string => { const s = c?.state(); return s ? (s.phase === 'error' ? `error:${s.reason}` : s.phase) : 'none'; };
async function logsOfA(f: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const l = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try { await f(); } finally { console.log = l; }
  return lines;
}

async function srcClients(): Promise<void> {
  const w = sourcesWorld();
  w.officialIdx.publish([listing(MARKET_URL_PREFIX, 'dev.evecyno.official.tools', { name: 'EVE-Cyno Helper', author: 'EVE-Cyno Team', firstParty: true }),
    listing(MARKET_URL_PREFIX, 'dev.evecyno.theme.dusk', { type: 'theme' })]);
  w.braskIdx.publish([
    listing(BRASK_PREFIX, 'com.brask.jf-transport', { firstParty: true }), // claims first-party with a name of its own
    listing(BRASK_PREFIX, 'com.brask.helper', { name: 'EVE-Cyno Helper', author: 'EVE-Cyno Team', firstParty: true }), // claims the host's names
    listing(BRASK_PREFIX, 'com.brask.night', { type: 'theme' }),
  ]);
  w.vaelIdx.publish([listing(VAEL_PREFIX, 'com.vael.market-watch')]);
  const ms = w.ms;
  check('SRC-client-visible nothing verified yet', !ms.visible() && ms.listings().length === 0);
  let logs: string[] = [];
  logs = await logsOfA(async () => { ms.load(); ms.start(); await ms.checkNow(); });
  const b = ms.client(w.brask.id), v = ms.client(w.vael.id);
  check('SRC-client-one-per-source', J(ms.sourceIds()) === J([w.brask.id, w.vael.id]) && ms.client(null) === w.official && b !== undefined && v !== undefined && b !== v
    && b !== w.official && ms.client('0123456789abcdef') === undefined, J(ms.sourceIds()));
  const files = (dir: string): string[] => ['index.json', 'index.json.minisig', 'catalog.json', 'state.json'].filter(f => fs.existsSync(path.join(dir, f)));
  check('SRC-client-own-cache each source caches in <market>/sources/<id>/, the official index in <market>/ as before',
    J(files(path.join(w.market, 'sources', w.brask.id))) === J(['index.json', 'index.json.minisig', 'catalog.json', 'state.json'])
      && files(path.join(w.market, 'sources', w.vael.id)).length === 4 && files(w.market).length === 4, J([files(path.join(w.market, 'sources', w.brask.id)), files(w.market)]));
  check('SRC-client-ok every source verified with its own key', phaseOf(w.official) === 'ok' && phaseOf(b) === 'ok' && phaseOf(v) === 'ok', `${phaseOf(w.official)} ${phaseOf(b)} ${phaseOf(v)}`);
  const catUrl = (i: Idx): string => J(JSON.parse(i.head!.toString()).catalog.url);
  check('SRC-client-requests a private source asks only its own index, signature and catalog, with the app\'s User-Agent',
    J(w.braskIdx.reqs.map(r => r.url)) === J([w.braskIdx.url, `${w.braskIdx.url}.minisig`, JSON.parse(catUrl(w.braskIdx))]) && [...w.braskIdx.reqs, ...w.vaelIdx.reqs, ...w.officialIdx.reqs].every(r => r.ua === UA),
    J(w.braskIdx.reqs.map(r => r.url)));
  check('SRC-client-public-only every private request is publicOnly (head, signature, catalog); the official index\'s never',
    w.braskIdx.reqs.length === 3 && w.vaelIdx.reqs.length === 3 && [...w.braskIdx.reqs, ...w.vaelIdx.reqs].every(r => r.publicOnly && !r.loopback) && w.officialIdx.reqs.every(r => !r.publicOnly),
    J([w.braskIdx.reqs, w.officialIdx.reqs]));
  const armed = w.timers.filter(t => !t.cancelled);
  check('SRC-client-schedule each client checks at start, then every 4 hours (one timer each)', armed.length === 3 && armed.every(t => t.ms === INDEX_EVERY_MS), J(armed.map(t => t.ms)));
  const bl = b?.catalog()?.plugins ?? [];
  check('SRC-client-firstparty-forced a private listing that claims first-party is held as not first-party, tagged with its source',
    J(bl.map(l => [l.id, l.firstParty, (l as SourcedListing).sourceId])) === J([['com.brask.jf-transport', false, w.brask.id]]), J(bl.map(l => [l.id, l.firstParty, (l as SourcedListing).sourceId])));
  check('SRC-client-reserved-name-dropped a private listing with the host\'s names and firstParty is dropped by the names rule; the official one is kept',
    !idsOf(b).includes('com.brask.helper') && idsOf(w.official).includes('dev.evecyno.official.tools') && w.official.catalog()?.plugins[0]?.firstParty === true, J([idsOf(b), idsOf(w.official)]));
  check('SRC-theme-dropped a private source\'s theme listing is dropped and counted; the official index keeps its theme',
    !idsOf(b).includes('com.brask.night') && b?.catalog()?.dropped === 2 && idsOf(w.official).includes('dev.evecyno.theme.dusk') && w.official.catalog()?.dropped === 0, J({ ids: idsOf(b), dropped: b?.catalog()?.dropped }));
  const all = ms.listings();
  check('SRC-client-listings the official index first, then each source in order, each private listing with its sourceId; frozen',
    J(all.map(l => [l.id, l.sourceId ?? null])) === J([['dev.evecyno.official.tools', null], ['dev.evecyno.theme.dusk', null], ['com.brask.jf-transport', w.brask.id], ['com.vael.market-watch', w.vael.id]])
      && all.every(l => Object.isFrozen(l)), J(all.map(l => [l.id, l.sourceId ?? null])));
  check('SRC-client-visible held', ms.visible());
  const leak = logs.filter(x => /example|brask|vael|Brask|Vael|https?:|\//.test(x));
  check('SRC-client-log a private source logs `MARKET source=<id> <phase>`, never a URL or a name; the official lines are unchanged',
    logs.includes(`MARKET source=${w.brask.id} ok`) && logs.includes(`MARKET source=${w.vael.id} ok`) && logs.includes(`MARKET source=${w.brask.id} catalog dropped=2`) && logs.includes('MARKET ok')
      && !logs.some(x => /^MARKET (checking|ok|idle)$/.test(x) && logs.filter(y => y === x).length > 2) && leak.length === 0, J(logs));

  // A start of the app: every source's cache verified at load(), before any plugin starts, with no request.
  const reqs = (): number => w.braskIdx.reqs.length + w.vaelIdx.reqs.length + w.officialIdx.reqs.length;
  const before = reqs();
  const again = w.make();
  again.load();
  const b2 = again.client(w.brask.id);
  check('SRC-client-load-before-start load() holds every source\'s verified cache (tagged, themes dropped), and sends nothing',
    reqs() === before && phaseOf(b2) === 'idle' && J((b2?.catalog()?.plugins ?? []).map(l => [l.id, l.firstParty, (l as SourcedListing).sourceId])) === J([['com.brask.jf-transport', false, w.brask.id]])
      && b2?.catalog()?.dropped === 2 && idsOf(again.client(w.vael.id)).length === 1 && again.visible(), `${reqs() - before} ${phaseOf(b2)} ${J(idsOf(b2))}`);
  again.stop();
  ms.stop();
  check('SRC-client-stop every schedule cancelled', w.timers.every(t => t.cancelled), J(w.timers.map(t => t.cancelled)));
}

async function srcClientKeys(): Promise<void> {
  // A private source verifies only with its own pinned keys: a head signed with another key (the official one here) is verify_failed.
  const w = sourcesWorld();
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')], { signWith: OFFICIAL });
  w.vaelIdx.publish([listing(VAEL_PREFIX, 'com.vael.market-watch')], { catalogPrefix: MARKET_URL_PREFIX }); // its head names a catalog on the official host
  w.officialIdx.publish([]);
  await w.ms.checkNow();
  check('SRC-client-keys a private source\'s head signed with any other key fails (verify_failed); nothing held',
    phaseOf(w.ms.client(w.brask.id)) === 'error:verify_failed' && w.ms.client(w.brask.id)?.catalog() === null && phaseOf(w.official) === 'ok', phaseOf(w.ms.client(w.brask.id)));
  check('SRC-client-prefix a head naming a URL outside the source\'s folder is refused (bad_index) before anything else is asked',
    phaseOf(w.ms.client(w.vael.id)) === 'error:bad_index' && w.vaelIdx.reqs.length === 2 && w.officialIdx.reqs.every(r => !r.publicOnly), `${phaseOf(w.ms.client(w.vael.id))} ${J(w.vaelIdx.reqs.map(r => r.url))}`);
  check('SRC-client-visible a source that failed shows nothing; the official index alone makes the marketplace visible only with a catalog',
    w.ms.visible() && w.ms.listings().length === 0, J(w.ms.listings().map(l => l.id)));
}

async function srcClientSwitch(): Promise<void> {
  // The one "Check for updates" switch: off, no source sends anything; on again (checkChanged), every source checks.
  const w = sourcesWorld();
  w.on.v = false;
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')]);
  w.vaelIdx.publish([listing(VAEL_PREFIX, 'com.vael.market-watch')]);
  w.ms.start();
  await w.ms.checkNow();
  const off = w.braskIdx.reqs.length + w.vaelIdx.reqs.length + w.officialIdx.reqs.length;
  w.on.v = true;
  w.ms.checkChanged();
  await w.ms.checkNow();
  check('SRC-client-check-switch off: no request from any source; on: each checks', off === 0 && w.braskIdx.reqs.length === 3 && w.vaelIdx.reqs.length === 3 && w.officialIdx.reqs.length > 0
    && w.ms.visible(), `off=${off} brask=${w.braskIdx.reqs.length}`);
  check('SRC-client-only-private a private source alone makes the marketplace visible', phaseOf(w.official) === 'error:unavailable' && idsOf(w.ms.client(w.brask.id)).length === 1 && w.ms.visible());
  w.ms.stop();
}

async function srcIdTaken(): Promise<void> {
  const w = sourcesWorld();
  const B = w.brask.id, V = w.vael.id;
  w.bound.set('com.official.thing', null).set('com.brask.jf-transport', B).set('com.gone.thing', 'deadbeefdeadbeef');
  const cases: [string, string | null, boolean][] = [
    ['com.nothing.installed', B, false], ['com.nothing.installed', null, false],
    ['com.official.thing', null, false], ['com.official.thing', B, true],
    ['com.brask.jf-transport', B, false], ['com.brask.jf-transport', V, true], ['com.brask.jf-transport', null, true],
    ['com.gone.thing', B, true], ['com.gone.thing', null, true],
  ];
  const bad = cases.filter(([id, s, want]) => w.ms.idTaken(id, s) !== want);
  check('SRC-client-id-taken a listing whose id is installed from another source (a removed one included) cannot install or update it', bad.length === 0, J(bad));
  const thrower = sourcesWorld();
  thrower.ms = new MarketSources({ ...(thrower.ms as unknown as { d: MarketSourcesDeps }).d, boundSource: () => { throw new Error('held'); } });
  check('SRC-client-id-taken in doubt (the binding could not be read) the id is taken', thrower.ms.idTaken('com.brask.jf-transport', B));
}

async function srcPublicOnlyReal(): Promise<void> {
  // The real fetchBounded and downloadVerified: a private source whose host answers a private address is refused before any connection.
  const asked: string[] = [];
  const lookup: LookupAll = async h => { asked.push(h); return [{ address: '10.0.0.7', family: 4 }]; };
  const w = sourcesWorld({ fetch: () => realFetch, download: realDownload, lookup });
  await w.ms.checkNow(w.brask.id);
  check('SRC-client-public-only-real a source whose host resolves to a private address: no connection, `offline`, nothing held',
    phaseOf(w.ms.client(w.brask.id)) === 'error:offline' && asked.length === 1 && asked[0] === 'plugins.brask.example' && w.ms.client(w.brask.id)?.catalog() === null, `${phaseOf(w.ms.client(w.brask.id))} ${J(asked)}`);
  const dest = path.join(w.d, 'a.zip');
  const r = await w.ms.downloadFor(w.brask.id)(`${BRASK_PREFIX}archives/x.zip`, dest, { size: 10, sha256: 'ab'.repeat(32), idleTimeoutMs: 5000, userAgent: UA });
  check('SRC-client-download-public-only a private source\'s archive download is publicOnly: refused `not_public`, nothing written',
    !r.ok && r.error === 'not_public' && asked.length === 2 && !fs.existsSync(dest) && !fs.existsSync(dest + '.part'), J(r));
  check('SRC-client-download-official the official index\'s download is the one given, unchanged', w.ms.downloadFor(null) === realDownload);
}

// A trial: the Add dialog's "Check the source" and Change key's check fetch the list with the keys given and keep nothing.
async function srcTrial(): Promise<void> {
  const w = sourcesWorld();
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport'), listing(BRASK_PREFIX, 'com.brask.helper'), listing(BRASK_PREFIX, 'com.brask.night', { type: 'theme' })]);
  const tmp = (): string[] => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('evecyno-source-'));
  w.ms.load(); // the clients exist (local only, no request)
  const before = tmp(), client0 = w.ms.client(w.brask.id), reqs0 = w.braskIdx.reqs.length;
  const ok = await w.ms.trial(w.braskIdx.url, [w.braskIdx.signer.line]);
  check('SRC-trial-ok the list is fetched and verified with the key given: its plugin listings counted, themes not', J(ok) === J({ ok: true, listings: 2 }), J(ok));
  check('SRC-trial-keeps-nothing nothing under the profile but sources.json, no temporary folder left, the source\'s own client untouched',
    J(fs.readdirSync(w.market)) === J(['sources.json']) && J(tmp()) === J(before) && w.ms.client(w.brask.id) === client0 && phaseOf(client0) === 'idle', `${J(fs.readdirSync(w.market))} ${J(tmp())} ${phaseOf(client0)}`);
  check('SRC-trial-requests a fresh fetch of the head, its signature and the catalog, each publicOnly, with the app\'s User-Agent',
    w.braskIdx.reqs.length - reqs0 === 3 && w.braskIdx.reqs.slice(reqs0).every(r => r.publicOnly && r.ua === UA), J(w.braskIdx.reqs.slice(reqs0).map(r => r.url)));
  const other = newSigner();
  const standby = await w.ms.trial(w.braskIdx.url, [other.line, w.braskIdx.signer.line]);
  check('SRC-trial-two-keys a list signed by the standby key verifies', standby.ok && standby.listings === 2, J(standby));
  const wrong = await w.ms.trial(w.braskIdx.url, [other.line]);
  check('SRC-trial-not-verified a list signed by another key: not_verified', J(wrong) === J({ ok: false, reason: 'not_verified' }), J(wrong));
  const none = await w.ms.trial(`${VAEL_PREFIX}index.json`, [w.vaelIdx.signer.line]);
  check('SRC-trial-unreachable an index nobody published (404): unreachable', J(none) === J({ ok: false, reason: 'unreachable' }), J(none));
  const bad = await w.ms.trial(w.braskIdx.url, ['not a key']);
  check('SRC-trial-bad-key a key that does not parse is unreachable, never a throw', J(bad) === J({ ok: false, reason: 'unreachable' }), J(bad));
  w.on.v = false;
  const reqs1 = w.braskIdx.reqs.length;
  const off = await w.ms.trial(w.braskIdx.url, [w.braskIdx.signer.line]);
  check('SRC-trial-checks-off the "Check for updates" switch off: checks_off, no request', J(off) === J({ ok: false, reason: 'checks_off' }) && w.braskIdx.reqs.length === reqs1, J(off));
  w.on.v = true;
  const asked: string[] = [];
  const priv = sourcesWorld({ fetch: () => realFetch, download: realDownload, lookup: async h => { asked.push(h); return [{ address: '10.0.0.7', family: 4 }]; } });
  const net10 = await priv.ms.trial(priv.braskIdx.url, [priv.braskIdx.signer.line]);
  check('SRC-trial-private-network a host that resolves to a private address: private_network, no connection', J(net10) === J({ ok: false, reason: 'private_network' }) && asked.length >= 1 && asked.every(h => h === 'plugins.brask.example'), J([net10, asked]));
  check('SRC-trial-no-leftover the failed trials left no temporary folder either', J(tmp()) === J(before), J(tmp()));
}

async function srcLoopbackTestBuild(): Promise<void> {
  // A test build's own private source on http://127.0.0.1 (loopback is never public): fetched over loopback HTTP without publicOnly; an
  // https source of a test build still goes publicOnly.
  const d = profile(), market = path.join(d, 'market');
  const store = new SourceStore(sourcesFile(d), TEST_RULES);
  const lb = new Idx('http://127.0.0.1:8124/private/', newSigner()), hs = new Idx(BRASK_PREFIX, newSigner());
  const a = store.add({ name: 'Loopback', indexUrl: lb.url, keys: [lb.signer.line] }), b = store.add({ name: 'Brask', indexUrl: hs.url, keys: [hs.signer.line] });
  lb.publish([listing(lb.prefix, 'com.loop.thing')]);
  hs.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')]);
  const official = new MarketClient({ dir: market, keys: [OFFICIAL.key], indexUrl: null, prefix: MARKET_URL_PREFIX, allowLoopbackHttp: false, userAgent: UA, fetch: net([]), checkOn: () => true, now: () => clock, later: () => () => {} });
  const dls: { publicOnly: boolean; loopback: boolean }[] = [];
  const download = (async (_u: string, _d: string, o: { publicOnly?: unknown; allowLoopbackHttp?: boolean }) => { dls.push({ publicOnly: o.publicOnly !== undefined, loopback: o.allowLoopbackHttp === true }); return { ok: true }; }) as unknown as typeof downloadVerified;
  const ms = new MarketSources({ official, store, dir: market, testBuild: true, userAgent: UA, checkOn: () => true, now: () => clock, later: () => () => {}, fetch: net([lb, hs]), download, admit: listingAdmit, boundSource: () => undefined });
  await ms.checkNow();
  const opts = { size: 10, sha256: 'ab'.repeat(32), idleTimeoutMs: 5000, userAgent: UA, allowLoopbackHttp: true };
  await ms.downloadFor(a.id)(`${lb.prefix}archives/x.zip`, path.join(d, 'x'), opts);
  await ms.downloadFor(b.id)(`${BRASK_PREFIX}archives/x.zip`, path.join(d, 'y'), opts);
  check('SRC-client-loopback-test-build a test build\'s loopback source: no publicOnly, loopback HTTP; its https source: publicOnly, no loopback',
    phaseOf(ms.client(a.id)) === 'ok' && phaseOf(ms.client(b.id)) === 'ok' && lb.reqs.length === 3 && lb.reqs.every(r => !r.publicOnly && r.loopback) && hs.reqs.every(r => r.publicOnly && !r.loopback)
      && J(dls) === J([{ publicOnly: false, loopback: true }, { publicOnly: true, loopback: false }]), J({ lb: lb.reqs, hs: hs.reqs, dls }));
}

async function srcSync(): Promise<void> {
  // The clients follow the store: an added source gets a client (loaded and started), Change key a new one (the cache that no longer
  // verifies is dropped at once), a removed source's client stops; a store held by another process changes nothing.
  const w = sourcesWorld();
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')]);
  w.vaelIdx.publish([listing(VAEL_PREFIX, 'com.vael.market-watch')]);
  w.ms.start();
  await w.ms.checkNow();
  const oldB = w.ms.client(w.brask.id)!, oldV = w.ms.client(w.vael.id)!;
  const third = new Idx('https://cdn.ostrel.example/plugins/', newSigner());
  third.publish([listing(third.prefix, 'com.ostrel.scan')]);
  const tracked = (w.ms as unknown as { d: MarketSourcesDeps }).d;
  (tracked as { fetch: typeof fetchBounded }).fetch = net([w.braskIdx, w.vaelIdx, third]);
  const writer = new SourceStore(sourcesFile(w.d), RULES);
  const t = writer.add({ name: 'Ostrel', indexUrl: third.url, keys: [third.signer.line] });
  const newKey = newSigner();
  writer.setKeys(w.brask.id, [newKey.line]);
  writer.remove(w.vael.id);
  const timersBefore = w.timers.length;
  const store2 = new SourceStore(sourcesFile(w.d), RULES);
  (tracked as { store: Pick<SourceStore, 'list' | 'status'> }).store = store2;
  w.ms.sync();
  for (let i = 0; i < 200 && w.timers.length < timersBefore + 2; i++) await new Promise<void>(r => setImmediate(r)); // start's first checks end
  const nb = w.ms.client(w.brask.id);
  check('SRC-client-sync-add an added source gets its client, loaded and started (its first check, then its schedule)',
    J(w.ms.sourceIds()) === J([w.brask.id, t.id]) && phaseOf(w.ms.client(t.id)) === 'ok' && idsOf(w.ms.client(t.id)).length === 1 && third.reqs.length === 3
      && w.timers.slice(timersBefore).some(x => !x.cancelled && x.ms === INDEX_EVERY_MS),
    `${J(w.ms.sourceIds())} ${phaseOf(w.ms.client(t.id))} ids=${J(idsOf(w.ms.client(t.id)))} reqs=${J(third.reqs.map(r => r.url))} timers=${J(w.timers.slice(timersBefore))}`);
  check('SRC-client-sync-change-key Change key: a new client, the cache signed with the old key no longer held',
    nb !== undefined && nb !== oldB && nb.catalog() === null && oldB.catalog() !== null, phaseOf(nb));
  check('SRC-client-sync-remove a removed source\'s client is stopped and gone', w.ms.client(w.vael.id) === undefined && !w.ms.sourceIds().includes(w.vael.id) && oldV.state().phase !== 'checking');
  let held = true;
  const busyStore = new SourceStore(sourcesFile(w.d), { ...RULES, io: { read: { readFileSync: (f: string, enc: 'utf8') => { if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); }, win32: true, sleep: () => {} } } });
  (tracked as { store: Pick<SourceStore, 'list' | 'status'> }).store = busyStore;
  logsOf(() => w.ms.sync());
  check('SRC-client-sync-busy a store held by another process is no empty list: every client stays', J(w.ms.sourceIds()) === J([w.brask.id, t.id]), J(w.ms.sourceIds()));
  held = false;
  w.ms.stop();
}

async function srcRevokeThemeIgnored(): Promise<void> {
  // A private source's revocations never touch a theme package: its Revocations gets no theme side. The official index's do.
  const w = sourcesWorld();
  const tid = 'dev.evecyno.theme.dusk';
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')], { revoked: [{ id: tid, versions: '*', reason: 'Bad colours', date: '2026-11-18' }] });
  w.officialIdx.publish([], { revoked: [{ id: tid, versions: '*', reason: 'Bad colours', date: '2026-11-18' }] });
  await w.ms.checkNow();
  const themes = (removed: string[]) => ({ addedIds: () => [tid], versionOf: () => '1.0.0', remove: async (id: string) => { removed.push(id); } });
  const registry = { applyRevocations: () => [], manifestOf: () => undefined };
  const viaPrivate: string[] = [], viaOfficial: string[] = [];
  const priv = w.ms.client(w.brask.id)!;
  new Revocations({ client: priv, registry, themes: w.ms.revocationThemes(w.brask.id, themes(viaPrivate)), state: new MarketStateFile(path.join(w.market, 'sources', w.brask.id, 'state.json')),
    notice: () => {}, nameOf: () => 'x' }).apply();
  new Revocations({ client: w.official, registry, themes: w.ms.revocationThemes(null, themes(viaOfficial)), state: new MarketStateFile(path.join(w.market, 'state.json')),
    notice: () => {}, nameOf: () => 'x' }).apply();
  await new Promise<void>(r => setImmediate(r));
  check('SRC-revoke-theme-ignored a private source revoking an added theme package\'s id removes nothing; the official index\'s revocation removes it',
    priv.catalog()?.revoked.length === 1 && viaPrivate.length === 0 && J(viaOfficial) === J([tid]) && w.ms.revocationThemes(w.brask.id, themes([])).addedIds().length === 0, J({ viaPrivate, viaOfficial }));
}

// ---- No ETag for a private source; a removed source's cache pruned, its record kept ------------------------

const cacheOf = (w: SW, sid: string): string => path.join(w.market, 'sources', sid);
const rawState = (dir: string): Obj => { const f = path.join(dir, 'state.json'); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) as Obj : {}; };
const cacheFiles = (dir: string): string[] => ['index.json', 'index.json.minisig', 'catalog.json'].filter(f => fs.existsSync(path.join(dir, f)));
const headInm = (i: Idx): (string | null)[] => i.reqs.filter(r => r.url === i.url).map(r => r.inm);

// A source that hands each install a tag of its own would read it back as If-None-Match at
// every check and after a restart, a stable id of the install. A private source's client sends none and stores none; the official index
// keeps its ETag and its 304.
async function srcEtag(): Promise<void> {
  const w = sourcesWorld();
  for (const i of [w.braskIdx, w.vaelIdx, w.officialIdx]) i.etags = true;
  w.officialIdx.publish([listing(MARKET_URL_PREFIX, 'dev.evecyno.official.tools', { name: 'EVE-Cyno Helper', author: 'EVE-Cyno Team', firstParty: true })]);
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')]);
  w.vaelIdx.publish([listing(VAEL_PREFIX, 'com.vael.market-watch')]);
  const phases = (ms: MarketSources): string[] => [phaseOf(ms.client(null)), phaseOf(ms.client(w.brask.id)), phaseOf(ms.client(w.vael.id))];
  w.ms.load();
  await w.ms.checkNow();
  const first = phases(w.ms);
  await w.ms.checkNow();
  const second = phases(w.ms);
  const stored = [rawState(cacheOf(w, w.brask.id)), rawState(cacheOf(w, w.vael.id))];
  w.ms.stop();
  const again = w.make(); // a restart: every cache and state.json read again
  again.load();
  await again.checkNow();
  const third = phases(again);
  again.stop();
  const ok = (p: string[]): boolean => p.every(x => x === 'ok');
  check('SRC-private-no-if-none-match a source that answers a new ETag to each request: no head request of a private source carries If-None-Match, on the second check or after a restart',
    ok(first) && ok(second) && ok(third) && J(headInm(w.braskIdx)) === J([null, null, null]) && J(headInm(w.vaelIdx)) === J([null, null, null])
      && w.braskIdx.notModified === 0 && w.braskIdx.tags.size === 3 && w.braskIdx.reqs.every(r => r.inm === null) && w.vaelIdx.reqs.every(r => r.inm === null),
    J({ first, second, third, brask: headInm(w.braskIdx), vael: headInm(w.vaelIdx) }));
  // Each layer alone: an etagless client given a fetch that passes every option on, and the source's own fetch handed an ETag.
  const raw = new Idx('https://raw.example/g/', newSigner());
  raw.etags = true;
  raw.publish([listing(raw.prefix, 'com.raw.thing')]);
  const rawDeps = { dir: path.join(w.d, 'raw'), keys: [raw.signer.key], indexUrl: raw.url, prefix: raw.prefix, allowLoopbackHttp: false,
    userAgent: UA, fetch: net([raw]), checkOn: () => true, now: () => clock, later: () => () => {}, etagless: true };
  const rawClient = (): MarketClient => new MarketClient(rawDeps);
  const rc = rawClient();
  rc.load();
  const rp = [(await rc.checkNow()).phase, (await rc.checkNow()).phase];
  rc.stop();
  const rc2 = rawClient();
  rc2.load();
  rp.push((await rc2.checkNow()).phase);
  rc2.stop();
  check('SRC-private-no-if-none-match client an etagless client whose fetch passes every option on still sends no If-None-Match (second check, after a restart)',
    rp.every(p => p === 'ok') && J(headInm(raw)) === J([null, null, null]), J({ rp, inm: headInm(raw) }));
  // Fail closed: a client built with `tag` (every private client) but without `etagless` is etagless all the same.
  const tagged = new Idx('https://tagged.example/g/', newSigner());
  tagged.etags = true;
  tagged.publish([listing(tagged.prefix, 'com.tagged.thing')]);
  const { etagless: _unused, ...plain } = rawDeps;
  const taggedDeps = { ...plain, dir: path.join(w.d, 'tagged'), keys: [tagged.signer.key], indexUrl: tagged.url, prefix: tagged.prefix, fetch: net([tagged]),
    tag: <L>(l: L): L => l };
  const tc = new MarketClient(taggedDeps);
  tc.load();
  const tp = [(await tc.checkNow()).phase, (await tc.checkNow()).phase];
  const memEtag = (tc as unknown as { etag: string | null }).etag;
  tc.stop();
  const tc2 = new MarketClient(taggedDeps);
  tc2.load();
  tp.push((await tc2.checkNow()).phase);
  const memEtag2 = (tc2 as unknown as { etag: string | null }).etag;
  tc2.stop();
  const taggedState = rawState(path.join(w.d, 'tagged'));
  check('SRC-private-no-if-none-match tagged a client built with `tag` but without `etagless` sends no If-None-Match, stores no ETag and holds none in memory',
    tp.every(p => p === 'ok') && J(headInm(tagged)) === J([null, null, null]) && !('etag' in taggedState) && taggedState.seen !== undefined
      && memEtag === null && memEtag2 === null,
    J({ tp, inm: headInm(tagged), state: taggedState, memEtag, memEtag2 }));
  const n0 = w.braskIdx.reqs.length;
  await (again.client(w.brask.id) as unknown as { d: { fetch: typeof fetchBounded } }).d.fetch(w.braskIdx.url, { maxBytes: 4096, timeoutMs: 1000, userAgent: UA, etag: '"uid-handed-in"' });
  check('SRC-private-no-if-none-match wrapper a private source\'s fetch drops an ETag it is handed', w.braskIdx.reqs.length === n0 + 1 && w.braskIdx.reqs[n0].inm === null, J(w.braskIdx.reqs.slice(n0)));
  const after = [rawState(cacheOf(w, w.brask.id)), rawState(cacheOf(w, w.vael.id))];
  check('SRC-private-no-etag-stored a private source\'s state.json holds no ETag after a check or a restart; its anti-rollback floor is kept',
    [...stored, ...after].every(s => !('etag' in s) && s.seen !== undefined), J({ stored, after }));
  const officialTag = [...w.officialIdx.tags.keys()][0];
  const officialState = rawState(w.market);
  check('SRC-official-etag-kept the official index still sends the ETag it was given and takes the 304, also after a restart',
    J(headInm(w.officialIdx)) === J([null, officialTag, officialTag]) && w.officialIdx.notModified === 2 && w.officialIdx.tags.size === 1
      && officialState.etag === officialTag && ok([first[0], second[0], third[0]]), J({ inm: headInm(w.officialIdx), notModified: w.officialIdx.notModified, etag: officialState.etag }));
}

/**
 * A client of one index on its own clock (the fetch window). `after.head` moves the clock right after the client read it once following the
 * head's 200 (that read is the window's start); `after.sig` and `after.catalog` move it as soon as that request was answered.
 */
function windowWorld(kind: 'etagless' | 'tagged' | 'official') {
  const idx = new Idx(`https://window-${kind}.example/g/`, newSigner());
  idx.publish([listing(idx.prefix, `com.window.${kind}`)]);
  const ww = { idx, t: clock, after: {} as Partial<Record<'head' | 'sig' | 'catalog', number>>, delays: [] as number[], dir: path.join(profile(), 'window'),
    deferred: 0 };
  const kindOf = (url: string): 'head' | 'sig' | 'catalog' => url === idx.url ? 'head' : url === `${idx.url}.minisig` ? 'sig' : 'catalog';
  const inner = net([idx]);
  const fetch = (async (url: string, o: Parameters<typeof fetchBounded>[1]) => {
    const r = await inner(url, o);
    const k = kindOf(url);
    if (k === 'head') ww.deferred = ww.after.head ?? 0; else ww.t += ww.after[k] ?? 0;
    return r;
  }) as typeof fetchBounded;
  const make = (): MarketClient => new MarketClient({
    dir: ww.dir, keys: [idx.signer.key], indexUrl: idx.url, prefix: idx.prefix, allowLoopbackHttp: false, userAgent: UA, fetch, checkOn: () => true,
    now: () => { const v = ww.t; ww.t += ww.deferred; ww.deferred = 0; return v; }, later: (_fn: () => void, ms: number) => { ww.delays.push(ms); return () => {}; },
    ...(kind === 'etagless' ? { etagless: true } : kind === 'tagged' ? { tag: <L>(l: L): L => l } : {}),
  });
  const sent = (from = 0): string[] => idx.reqs.slice(from).map(r => kindOf(r.url));
  return { ww, idx, make, sent };
}

async function srcFetchWindow(): Promise<void> {
  const S = 1000;
  for (const kind of ['etagless', 'tagged'] as const) {
    // A fresh client per case: the head's 200, then the clock moves before the sig request.
    const one = async (afterHead: number): Promise<{ phase: string; sent: string[]; logs: string[] }> => {
      const x = windowWorld(kind);
      x.ww.after = { head: afterHead };
      const c = x.make();
      c.load();
      const logs = await logsOfA(async () => { await c.checkNow(); });
      c.stop();
      return { phase: phaseOf(c), sent: x.sent(), logs: logs.filter(l => l.includes('fetch_window')) };
    };
    const inW = await one(59 * S);
    check(`SRC-fetch-window-in ${kind} 59 s after the head: the check succeeds and head, sig and catalog are sent`,
      inW.phase === 'ok' && J(inW.sent) === J(['head', 'sig', 'catalog']) && inW.logs.length === 0, J(inW));
    const edge = await one(60_000);
    check(`SRC-fetch-window-edge ${kind} exactly 60 000 ms after the head: accepted`,
      edge.phase === 'ok' && J(edge.sent) === J(['head', 'sig', 'catalog']), J(edge));
    const late = await one(61 * S);
    check(`SRC-fetch-window-sig ${kind} 61 s after the head: no sig request, the check ends offline, one log line without a URL`,
      late.phase === 'error:offline' && J(late.sent) === J(['head'])
      && late.logs.length === 1 && late.logs[0].endsWith('MARKET fetch_window step=sig') && !late.logs[0].includes('http'), J(late));
    const back = await one(-1 * S);
    check(`SRC-fetch-window-back ${kind} a clock that went back 1 s after the head: refused, the same as a late one`,
      back.phase === 'error:offline' && J(back.sent) === J(['head']) && back.logs.length === 1, J(back));

    // A held index, then a new catalog: 30 s after the head and 31 s after the sig, the catalog request would start 61 s after the head.
    const x = windowWorld(kind);
    const c = x.make();
    c.load();
    await c.checkNow();
    const held0 = J(c.state().held), cat0 = c.catalog(), seen0 = J(rawState(x.ww.dir).seen), ok0 = phaseOf(c);
    x.idx.publish([listing(x.idx.prefix, `com.window.${kind}`), listing(x.idx.prefix, `com.window.${kind}-two`)]);
    x.ww.t = clock;
    x.ww.after = { head: 30 * S, sig: 31 * S };
    const n0 = x.idx.reqs.length;
    const logs = (await logsOfA(async () => { await c.checkNow(); })).filter(l => l.includes('fetch_window'));
    const st = rawState(x.ww.dir);
    check(`SRC-fetch-window-catalog ${kind} a catalog request 61 s after the head is never sent; the held index, its catalog, seen and the install gate stay`,
      ok0 === 'ok' && phaseOf(c) === 'error:offline' && J(x.sent(n0)) === J(['head', 'sig']) && J(c.state().held) === held0 && c.catalog() === cat0
        && J(st.seen) === seen0 && c.installGate().ok && !('blocked' in st) && logs.length === 1 && logs[0].endsWith('MARKET fetch_window step=catalog'),
      J({ ok0, phase: phaseOf(c), sent: x.sent(n0), st, gate: c.installGate(), logs }));
    c.stop();

    // A held catalog the head names again: only the sig request follows the head, so a late clock after the sig refuses nothing.
    const h = windowWorld(kind);
    const hc = h.make();
    hc.load();
    await hc.checkNow();
    h.ww.after = { sig: 61 * S };
    const hn = h.idx.reqs.length;
    const hlogs = (await logsOfA(async () => { await hc.checkNow(); })).filter(l => l.includes('fetch_window'));
    check(`SRC-fetch-window-held ${kind} a held catalog the head names again: 61 s after the sig the check is ok, no catalog request, no window line`,
      phaseOf(hc) === 'ok' && J(h.sent(hn)) === J(['head', 'sig']) && hlogs.length === 0, J({ phase: phaseOf(hc), sent: h.sent(hn), hlogs }));
    hc.stop();

    // The schedule after a refusal: the next check comes INDEX_EVERY_MS later, not the 10 min verify retry.
    const sw = windowWorld(kind);
    sw.ww.after = { head: 61 * S };
    const sc = sw.make();
    await logsOfA(async () => {
      sc.start();
      for (let i = 0; i < 200 && sw.ww.delays.length === 0; i++) await new Promise(r => setImmediate(r));
    });
    check(`SRC-fetch-window-schedule ${kind} a refusal schedules the next check INDEX_EVERY_MS later, not INDEX_RETRY_MS`,
      phaseOf(sc) === 'error:offline' && J(sw.ww.delays) === J([INDEX_EVERY_MS]), J({ phase: phaseOf(sc), delays: sw.ww.delays }));
    sc.stop();
  }
  // The official client keeps no window: 120 s after the head it still fetches the catalog.
  const o = windowWorld('official');
  o.ww.after = { head: 120 * S };
  const oc = o.make();
  oc.load();
  const ologs = (await logsOfA(async () => { await oc.checkNow(); })).filter(l => l.includes('fetch_window'));
  check('SRC-fetch-window-official the official client 120 s after the head still sends the sig and catalog requests',
    phaseOf(oc) === 'ok' && J(o.sent()) === J(['head', 'sig', 'catalog']) && ologs.length === 0, J({ phase: phaseOf(oc), sent: o.sent(), ologs }));
  oc.stop();
}

async function srcEtagAtLoad(): Promise<void> {
  // A profile an earlier build wrote: the source's state.json carries the tag the source handed out for the head it holds.
  const w = sourcesWorld();
  w.braskIdx.etags = true;
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')]);
  await w.ms.checkNow(w.brask.id);
  w.ms.stop();
  const dir = cacheOf(w, w.brask.id), tag = [...w.braskIdx.tags.keys()][0];
  const seeded = new MarketStateFile(path.join(dir, 'state.json')).patch({ etag: tag }) && rawState(dir).etag === tag;
  const again = w.make();
  again.load();
  const loaded = rawState(dir);
  const n = w.braskIdx.reqs.length;
  await again.checkNow(w.brask.id);
  const asked = w.braskIdx.reqs.slice(n).filter(r => r.url === w.braskIdx.url).map(r => r.inm);
  again.stop();
  check('SRC-private-etag-cleared-at-load an ETag an earlier build stored for a private source leaves state.json at load (seen kept), and the next check sends none',
    seeded && !('etag' in loaded) && loaded.seen !== undefined && J(asked) === J([null]) && phaseOf(again.client(w.brask.id)) === 'ok'
      && !('etag' in rawState(dir)), J({ seeded, loaded, asked, phase: phaseOf(again.client(w.brask.id)) }));
}

/** A world whose two sources were checked (their caches written) and whose Brask state.json holds a revocation record and an earlier build's ETag. */
async function removedWorld(): Promise<{ w: SW; rec: Obj; seen: unknown; vael: string[]; official: string[] }> {
  const w = sourcesWorld();
  w.braskIdx.publish([listing(BRASK_PREFIX, 'com.brask.jf-transport')]);
  w.vaelIdx.publish([listing(VAEL_PREFIX, 'com.vael.market-watch')]);
  w.officialIdx.publish([]);
  w.ms.load();
  await w.ms.checkNow();
  const dir = cacheOf(w, w.brask.id);
  const rec = { generated: stamp(clock), catalog: 'a'.repeat(64), list: { 'com.brask.jf-transport': { versions: ['1.0.0'], reason: 'Sends the key away', date: '2026-11-18' } } };
  new MarketStateFile(path.join(dir, 'state.json')).patch({ revocations: rec, etag: '"uid-from-an-earlier-build"' });
  return { w, rec, seen: rawState(dir).seen, vael: tree(cacheOf(w, w.vael.id)), official: tree(w.market).filter(x => !x.includes('sources')) };
}
/** A start's Revocations over the sources `ms` has now, the plugin com.brask.jf-transport bound to `bound`. */
const revocationsOver = (w: SW, ms: MarketSources, bound: string): Revocations => new Revocations({
  client: w.official, registry: { applyRevocations: () => [], manifestOf: () => undefined }, themes: { addedIds: () => [], versionOf: () => null, remove: async () => {} },
  state: new MarketStateFile(path.join(w.market, 'state.json')), notice: () => {}, nameOf: () => 'x',
  sources: { sourceIds: () => ms.sourceIds(), client: sid => ms.client(sid), stateFile: sid => ms.stateFile(sid), onChange: () => () => {}, boundSource: id => (id === 'com.brask.jf-transport' ? bound : undefined) },
});

// Remove source (SourcePlugins.remove, as the Settings row does it) deletes the cached head, signature and catalog and the ETag of
// market/sources/<id>/; state.json keeps `seen` and `revocations`, so the source's revocation still holds its plugin and moves to it when added again.
async function srcRemovedCache(): Promise<void> {
  const { w, rec, seen, vael, official } = await removedWorld();
  const dir = cacheOf(w, w.brask.id);
  const had = cacheFiles(dir);
  const msStore = (w.ms as unknown as { d: MarketSourcesDeps }).d.store as SourceStore;
  const sp = new SourcePlugins({ store: msStore, records: new InstallRecords(path.join(w.market, 'installed.json')), sources: w.ms, adopt: () => true, apply: () => {}, later: () => () => {} });
  const logs = logsOf(() => { sp.remove(w.brask.id); });
  const st = rawState(dir);
  check('SRC-removed-cache-pruned removing a source deletes its cached head, signature and catalog and the ETag in its state.json; the other sources\' and the official caches stay',
    J(had) === J(['index.json', 'index.json.minisig', 'catalog.json']) && cacheFiles(dir).length === 0 && !('etag' in st) && w.ms.client(w.brask.id) === undefined
      && J(tree(cacheOf(w, w.vael.id))) === J(vael) && J(tree(w.market).filter(x => !x.includes('sources'))) === J(official) && !logs.some(x => /cache_prune_failed/.test(x)),
    J({ had, left: cacheFiles(dir), state: Object.keys(st), logs }));
  const rv = revocationsOver(w, w.ms, w.brask.id);
  const held = rv.revocationOf('com.brask.jf-transport', '1.0.0');
  const NEW = 'eeeeeeeeeeeeeeee';
  const carried = rv.adopt(w.brask.id, NEW, ['com.brask.jf-transport']);
  const moved = new MarketStateFile(path.join(w.market, 'sources', NEW, 'state.json')).read().revocations;
  check('SRC-removed-revocations-kept after the prune state.json keeps `seen` and `revocations`: the revocation still holds the plugin, and adopt() carries it to the source added again',
    J(st.seen) === J(seen) && J(st.revocations) === J(rec) && held?.reason === 'Sends the key away' && carried && J(Object.keys(moved?.list ?? {})) === J(['com.brask.jf-transport']),
    J({ seen: st.seen, revocations: st.revocations, held, carried, moved }));
  w.ms.stop();
}

// A source an earlier build removed left its cache behind; the store's first read at a start prunes it (the same as a removal).
async function srcRemovedAtStart(): Promise<void> {
  const { w, rec, seen, vael } = await removedWorld();
  w.ms.stop();
  const dir = cacheOf(w, w.brask.id);
  const file = sourcesFile(w.d);
  const sj = JSON.parse(fs.readFileSync(file, 'utf8')) as { sources: { id: string }[]; removed: { id: string; removed: string }[] };
  fs.writeFileSync(file, J({ ...sj, sources: sj.sources.filter(s => s.id !== w.brask.id), removed: [{ id: w.brask.id, removed: '2026-11-18T12:00:00.000Z' }] }));
  const had = cacheFiles(dir);
  const again = w.make();
  const logs = logsOf(() => { again.load(); });
  const st = rawState(dir);
  check('SRC-removed-pruned-at-start a removed source\'s cache left by an earlier build is pruned at the next start (head, signature, catalog, ETag); seen and revocations kept; the live source loads as before',
    had.length === 3 && cacheFiles(dir).length === 0 && !('etag' in st) && J(st.seen) === J(seen) && J(st.revocations) === J(rec) && again.client(w.brask.id) === undefined
      && J(tree(cacheOf(w, w.vael.id))) === J(vael) && idsOf(again.client(w.vael.id)).length === 1 && !logs.some(x => /cache_prune_failed/.test(x)),
    J({ had, left: cacheFiles(dir), state: Object.keys(st), vael: idsOf(again.client(w.vael.id)), logs }));
  again.stop();
}

// ---- the plugins of the private sources: holds, removal, re-add and rebinding -------

/** A profile with a real store and real install records; the index clients are a set of live source ids that sync() fills from the store. */
function pluginsWorld(o: { storeRead?: ReadIO; recordsRead?: ReadIO; recordsWrite?: (file: string, data: string) => void; adopt?: (from: string, to: string, ids: readonly string[]) => boolean; now?: () => number;
  later?: (fn: () => void, ms: number) => () => void } = {}) {
  const d = profile(), file = sourcesFile(d);
  const st = store(file, { io: { ...(o.storeRead ? { read: o.storeRead } : {}), ...(o.now ? { now: o.now } : {}) } });
  const recs = new InstallRecords(path.join(d, 'market', 'installed.json'), { ...(o.recordsRead ? { read: o.recordsRead } : {}), ...(o.recordsWrite ? { write: o.recordsWrite } : {}) });
  const live = new Set<string>(), calls: string[] = [], adopts: string[] = [];
  const fns = new Set<(sid: string | null) => void>();
  const sources = {
    client: (sid: string | null) => (sid !== null && live.has(sid) ? ({} as MarketClient) : undefined),
    sync: () => { calls.push('sync'); if (st.status() === 'busy') return; live.clear(); for (const s of st.list()) live.add(s.id); },
    onChange: (fn: (sid: string | null) => void) => { fns.add(fn); return () => { fns.delete(fn); }; },
  };
  const sp = new SourcePlugins({
    store: st, records: recs, sources: sources as unknown as MarketSources,
    adopt: (from, to, ids) => { calls.push('adopt'); adopts.push(`${from}>${to}:${ids.join(',')}`); return o.adopt ? o.adopt(from, to, ids) : true; },
    apply: () => { calls.push('apply'); },
    ...(o.later ? { later: o.later } : {}),
  });
  const rec = (s?: Pick<PrivateSource, 'id' | 'indexUrl' | 'keys'>): InstallRecord => ({ version: '1.0.0', sha256: 'ab'.repeat(32), firstParty: false, dev: '1', ino: '2', at: '2026-11-18T10:00:00.000Z', ...(s ? recordSourceOf(s) : {}) });
  return { d, file, st, recs, sp, live, calls, adopts, rec, fire: () => { for (const fn of [...fns]) fn(null); } };
}
const keyIdOf = (line: string): string => sourceKeyInfo(line).keyId;
const keyOf = (line: string): { keyId: string; fingerprint: string } => { const i = sourceKeyInfo(line); return { keyId: i.keyId, fingerprint: i.fingerprint }; };

async function srcPlugins(): Promise<void> {
  // sourceHoldOf: the hold the registry reads, one line per answer.
  {
    const recs = (b: unknown) => ({ boundSource: () => { if (b instanceof Error) throw b; return b as string | null | undefined | 'busy'; } });
    const st = (b: unknown) => ({ bindingOf: () => { if (b instanceof Error) throw b; return b as 'bound'; } });
    const A = '0123456789abcdef';
    const rows: [string, ReturnType<typeof sourceHoldOf>, ReturnType<typeof sourceHoldOf>][] = [
      ['no record', sourceHoldOf('x', { records: recs(undefined), store: st('unknown'), live: () => false }), null],
      ['official record', sourceHoldOf('x', { records: recs(null), store: st('unknown'), live: () => false }), null],
      ['bound and live', sourceHoldOf('x', { records: recs(A), store: st('bound'), live: s => s === A }), null],
      ['bound, no client yet', sourceHoldOf('x', { records: recs(A), store: st('bound'), live: () => false }), 'source_busy'],
      ['bound, no clients given', sourceHoldOf('x', { records: recs(A), store: st('bound') }), 'source_busy'],
      ['removed', sourceHoldOf('x', { records: recs(A), store: st('removed'), live: () => true }), 'source_removed'],
      ['unknown', sourceHoldOf('x', { records: recs(A), store: st('unknown'), live: () => true }), 'source_unknown'],
      ['store busy', sourceHoldOf('x', { records: recs(A), store: st('busy'), live: () => true }), 'source_busy'],
      ['records busy', sourceHoldOf('x', { records: recs('busy'), store: st('bound'), live: () => true }), 'source_busy'],
      ['records throw', sourceHoldOf('x', { records: recs(new Error('x')), store: st('bound'), live: () => true }), 'source_busy'],
      ['store throws', sourceHoldOf('x', { records: recs(A), store: st(new Error('x')), live: () => true }), 'source_busy'],
      ['store answers nonsense', sourceHoldOf('x', { records: recs(A), store: st('official'), live: () => true }), 'source_busy'],
      ['live throws', sourceHoldOf('x', { records: recs(A), store: st('bound'), live: () => { throw new Error('x'); } }), 'source_busy'],
      ['no store yet (main.ts before the sources)', sourceHoldOf('x', { records: recs(A) }), 'source_busy'],
      ['no store yet, official', sourceHoldOf('x', { records: recs(null) }), null],
    ];
    const bad = rows.filter(([, got, want]) => got !== want).map(([l, got]) => `${l}=${got}`);
    check('SRC-hold-of: removed, unknown, busy (a held file, no client yet, any read that fails); no record, an official one or a live source is never held', bad.length === 0, bad.join(' | '));
  }
  // Removal: the store keeps a marker, the clients follow, the plugins are held; nothing of them is touched.
  {
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1])), b = w.st.add(src('Corvane Group', 'src.corvane.example', [K2]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a)); w.recs.set('dev.vael.two', w.rec(a)); w.recs.set('dev.corvane.one', w.rec(b)); w.recs.set('dev.official.one', w.rec());
    const before = fs.readFileSync(path.join(w.d, 'market', 'installed.json'), 'utf8');
    const held0 = ['dev.vael.one', 'dev.corvane.one', 'dev.official.one'].map(id => w.sp.holdOf(id));
    w.calls.length = 0;
    let r!: ReturnType<SourcePlugins['remove']>;
    const logs = logsOf(() => { r = w.sp.remove(a.id); });
    check('SRC-remove-holds: the source leaves with a marker, its client stops, then its plugins are held (source_removed); another source\'s and official plugins are not',
      J(held0) === J([null, null, null]) && r.marker.id === a.id && J(r.off) === J(['dev.vael.one', 'dev.vael.two']) && w.st.bindingOf(a.id) === 'removed' && !w.live.has(a.id)
      && J(w.calls) === J(['sync', 'apply']) && w.sp.holdOf('dev.vael.one') === 'source_removed' && w.sp.holdOf('dev.vael.two') === 'source_removed'
      && w.sp.holdOf('dev.corvane.one') === null && w.sp.holdOf('dev.official.one') === null, J({ held0, r, calls: w.calls }));
    check('SRC-remove-records-kept: the install records are not rewritten (the binding data stays for a re-add)', fs.readFileSync(path.join(w.d, 'market', 'installed.json'), 'utf8') === before);
    check('SRC-remove-log: nothing of the source in the log', !logs.some(x => /Vael|vael|example/.test(x)), J(logs));
    const nf = throws(() => w.sp.remove(a.id));
    check('SRC-remove-not-found: a source not in the list', codeOf(nf) === 'not_found' && w.calls.filter(c => c === 'apply').length === 1, codeOf(nf));
    // Re-add with the same key: bound to the new id with the new keys, the revocations adopted first, then the holds applied.
    w.calls.length = 0;
    let back!: ReturnType<SourcePlugins['add']>;
    const logs2 = logsOf(() => { back = w.sp.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K1] }); });
    const r1 = w.recs.get('dev.vael.one');
    check('SRC-readd-same-key: re-adding the source (same URL, a shared key) binds its plugins to the new source and lifts their hold',
      back.source.id !== a.id && J(back.restored) === J(['dev.vael.one', 'dev.vael.two']) && back.rotated.length === 0 && back.failed === undefined
      && r1?.source === back.source.id && r1?.sourceUrl === a.indexUrl && J(r1?.sourceKeys) === J(recordSourceOf(back.source).sourceKeys)
      && w.sp.holdOf('dev.vael.one') === null && w.sp.holdOf('dev.vael.two') === null && w.recs.get('dev.corvane.one')?.source === b.id && w.recs.get('dev.official.one')?.source === undefined,
      J({ back, r1 }));
    check('SRC-readd-order: the client first, the revocations adopted before the rebinding, the holds applied last',
      J(w.calls) === J(['sync', 'adopt', 'apply']) && J(w.adopts) === J([`${a.id}>${back.source.id}:dev.vael.one,dev.vael.two`]), J({ calls: w.calls, adopts: w.adopts }));
    check('SRC-readd-log: the count by source id, never a URL or a name', logs2.includes(`MARKET source=${back.source.id} restored 2`) && !logs2.some(x => /Vael|vael|example/.test(x)), J(logs2));
    w.adopts.length = 0;
    const live = w.sp.orphansFor(a.indexUrl, [K1]), again = w.sp.restore(back.source.id);
    check('SRC-orphans-live-source: plugins bound to a live source are never taken back again (nothing listed, nothing adopted or rebound)',
      J(live) === J({ same: [], rotated: [] }) && again.restored.length === 0 && w.adopts.length === 0, J({ live, again }));
  }
  // The records change between the scan and the write (the revocations carried meanwhile): a plugin bound elsewhere by then is not taken.
  {
    let during: (() => void) | null = null;
    const w = pluginsWorld({ adopt: () => { during?.(); return true; } });
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1])), b = w.st.add(src('Corvane Group', 'src.corvane.example', [K2]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a)); w.recs.set('dev.vael.two', w.rec(a));
    w.sp.remove(a.id);
    during = () => { w.recs.set('dev.vael.one', w.rec(b)); };
    const r = w.sp.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K1] });
    check('SRC-readd-changed-meanwhile: only records still bound to the old source are rebound', J(r.restored) === J(['dev.vael.two']) && w.recs.get('dev.vael.one')?.source === b.id
      && w.recs.get('dev.vael.two')?.source === r.source.id, J({ r, one: w.recs.get('dev.vael.one')?.source }));
  }
  // A rotated key (same URL, no shared fingerprint): not bound unless confirmed; the old key id from the record shows in the frame.
  {
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1, K3]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a));
    w.sp.remove(a.id);
    const orphans = w.sp.orphansFor(a.indexUrl, [K2]), orphansSame = w.sp.orphansFor(a.indexUrl, [K2, K3]), orphansOther = w.sp.orphansFor('https://other.example/index.json', [K1]);
    check('SRC-orphans-for: the Add dialog learns what a URL and keys take back (same key, rotated with the old key ids, another URL nothing)',
      J(orphans) === J({ same: [], rotated: [{ id: 'dev.vael.one', keyIds: [keyIdOf(K1), keyIdOf(K3)], keys: [keyOf(K1), keyOf(K3)] }] }) && J(orphansSame) === J({ same: ['dev.vael.one'], rotated: [] })
      && J(orphansOther) === J({ same: [], rotated: [] }), J({ orphans, orphansSame, orphansOther }));
    const before = w.recs.get('dev.vael.one');
    w.adopts.length = 0;
    const r = w.sp.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K2] });
    check('SRC-rebind-fingerprint-differs-refused: a source whose key fingerprint differs is not given the plugins without the user\'s confirmation',
      r.restored.length === 0 && J(r.rotated) === J([{ id: 'dev.vael.one', keyIds: [keyIdOf(K1), keyIdOf(K3)], keys: [keyOf(K1), keyOf(K3)] }]) && J(w.recs.get('dev.vael.one')) === J(before)
      && w.sp.holdOf('dev.vael.one') === 'source_removed' && w.adopts.length === 0, J({ r, rec: w.recs.get('dev.vael.one') }));
    const nf = throws(() => w.sp.restore('ffffffffffffffff', { rotated: true }));
    // Confirmed later (S2 "Restore its plugins"): bound with the new keys.
    const c = w.sp.restore(r.source.id, { rotated: true });
    check('SRC-readd-rotated-confirmed (restore): confirmed, the plugins are bound to the new source with its keys',
      J(c.restored) === J(['dev.vael.one']) && c.rotated.length === 0 && w.recs.get('dev.vael.one')?.source === r.source.id
      && J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId)) === J([keyIdOf(K2)]) && w.sp.holdOf('dev.vael.one') === null && codeOf(nf) === 'not_found', J({ c, nf: codeOf(nf) }));
  }
  {
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a));
    w.sp.remove(a.id);
    const r = w.sp.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K2] }, { restore: true });
    check('SRC-readd-rotated-confirmed (add): the Add dialog confirmed, bound at once with the new keys',
      J(r.restored) === J(['dev.vael.one']) && r.rotated.length === 0 && w.recs.get('dev.vael.one')?.source === r.source.id && w.sp.holdOf('dev.vael.one') === null, J(r));
    // Another URL with the same key takes nothing.
    w.sp.remove(r.source.id);
    const o = w.sp.add({ name: 'Vael Mirror', indexUrl: 'https://mirror.vael.example/index.json', keys: [K2] }, { restore: true });
    check('SRC-readd-url-differs: another index URL with the same key takes nothing, confirmed or not', o.restored.length === 0 && o.rotated.length === 0 && w.sp.holdOf('dev.vael.one') === 'source_removed', J(o));
    const bad = throws(() => w.sp.add({ name: 'Vael Again', indexUrl: 'https://vael.example/index.json', keys: ['not a key'] }, { restore: true }));
    check('SRC-readd-wrong-key: a key line that does not parse is refused by the store; nothing is bound', codeOf(bad) === 'refused' && refusalsOf(bad).some(x => x.field === 'keys') && w.sp.holdOf('dev.vael.one') === 'source_removed', codeOf(bad));
  }
  // The store lost (deleted) or damaged: the plugins are of a source not known; re-adding the same URL and key brings them back.
  {
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.recs.set('dev.vael.one', w.rec(a));
    fs.rmSync(w.file);
    const w2st = store(w.file);
    const sp2 = new SourcePlugins({ store: w2st, records: w.recs, sources: { client: () => ({} as MarketClient), sync: () => {}, onChange: () => () => {} } as unknown as MarketSources, adopt: () => true, apply: () => {} });
    const held = sp2.holdOf('dev.vael.one');
    const r = sp2.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K1] });
    check('SRC-rebind-store-lost: a lost store holds the plugins (source_unknown); re-adding the same URL and key rebinds them from the install record',
      held === 'source_unknown' && J(r.restored) === J(['dev.vael.one']) && w.recs.get('dev.vael.one')?.source === r.source.id && sp2.holdOf('dev.vael.one') === null, J({ held, r }));
  }
  // Fail closed: the revocations not adopted, the records not written: the plugins stay where they were.
  {
    const w = pluginsWorld({ adopt: () => false });
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a));
    w.sp.remove(a.id);
    let r!: ReturnType<SourcePlugins['add']>;
    const logs = logsOf(() => { r = w.sp.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K1] }); });
    check('SRC-readd-adopt-failed: the old source\'s revocations could not be carried over: not bound, still held',
      r.restored.length === 0 && r.failed === 'revocations' && w.recs.get('dev.vael.one')?.source === a.id && w.sp.holdOf('dev.vael.one') === 'source_removed'
      && logs.includes(`MARKET source=${r.source.id} restore_failed revocations`), J({ r, logs }));
  }
  {
    let failWrite = false;
    const w = pluginsWorld({ recordsWrite: (f, data) => { if (failWrite) throw Object.assign(new Error('disk'), { code: 'ENOSPC' }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } });
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a));
    w.sp.remove(a.id);
    failWrite = true;
    const r = w.sp.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K1] });
    check('SRC-readd-write-failed: the records not written: not bound, still held, the source kept (the user can restore it later)',
      r.restored.length === 0 && r.failed === 'ENOSPC' && w.recs.get('dev.vael.one')?.source === a.id && w.sp.holdOf('dev.vael.one') === 'source_removed' && w.st.get(r.source.id) !== undefined, J(r));
    failWrite = false;
    const again = w.sp.restore(r.source.id);
    check('SRC-readd-restore-later: restore() binds them once the records can be written', J(again.restored) === J(['dev.vael.one']) && w.sp.holdOf('dev.vael.one') === null, J(again));
  }
  // An Add whose restore failed leaves the source kept and the plugins off; the next start() tries the restore again.
  {
    let failWrite = false;
    const w = pluginsWorld({ recordsWrite: (f, data) => { if (failWrite) throw Object.assign(new Error('disk'), { code: 'ENOSPC' }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } });
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a));
    w.sp.remove(a.id);
    failWrite = true;
    const r = w.sp.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K1] });
    const held = w.sp.holdOf('dev.vael.one') === 'source_removed';
    failWrite = false;
    const logs = logsOf(() => w.sp.start());
    check('SRC-restore-retried-at-start: the failed restore is tried again at start() and binds the plugins', r.failed === 'ENOSPC' && held
      && w.recs.get('dev.vael.one')?.source === r.source.id && w.sp.holdOf('dev.vael.one') === null && logs.includes(`MARKET source=${r.source.id} restored 1`), J({ r, logs }));
    // A rotated key is never taken at start: only the user's confirmation binds it.
    const w2 = pluginsWorld();
    const a2 = w2.st.add(src('Vael Industries', 'vael.example', [K1]));
    w2.sp.refresh();
    w2.recs.set('dev.vael.one', w2.rec(a2));
    w2.sp.remove(a2.id);
    const r2 = w2.sp.add({ name: 'Vael Industries', indexUrl: a2.indexUrl, keys: [K2] });
    w2.sp.start();
    // An orphan of another URL is never taken by a source at start.
    const w3 = pluginsWorld();
    const a3 = w3.st.add(src('Vael Industries', 'vael.example', [K1]));
    w3.sp.refresh();
    w3.recs.set('dev.vael.one', w3.rec(a3));
    w3.sp.remove(a3.id);
    w3.st.add(src('Corvane Group', 'src.corvane.example', [K1]));
    w3.sp.refresh();
    w3.sp.start();
    check('SRC-restore-start-other-url: start() binds nothing for a source of another URL', w3.recs.get('dev.vael.one')?.source === a3.id && w3.sp.holdOf('dev.vael.one') === 'source_removed');
    check('SRC-restore-start-not-rotated: start() never binds plugins under a rotated key', r2.restored.length === 0 && w2.recs.get('dev.vael.one')?.source === a2.id && w2.sp.holdOf('dev.vael.one') === 'source_removed', J(r2));
  }
  // Change key: the source keeps its id and plugins; every record of it keeps the new keys; another source's are untouched.
  {
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1])), b = w.st.add(src('Corvane Group', 'src.corvane.example', [K2]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a)); w.recs.set('dev.corvane.one', w.rec(b));
    const corvane = w.recs.get('dev.corvane.one');
    w.calls.length = 0;
    const r = w.sp.changeKey(a.id, [K3]);
    check('SRC-change-key-records: the source keeps its id; its records keep the new keys; the clients follow; the holds applied',
      r.source.id === a.id && J(r.rebound) === J(['dev.vael.one']) && J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId)) === J([keyIdOf(K3)])
      && w.recs.get('dev.vael.one')?.source === a.id && J(w.recs.get('dev.corvane.one')) === J(corvane) && J(w.calls) === J(['sync', 'apply']) && w.sp.holdOf('dev.vael.one') === null, J({ r, calls: w.calls }));
  }
  // Change key keeps the new key when the records cannot be written; the rewrite is tried again on refresh (its timer,
  // a client change) until it succeeds, and at the next start (a fresh SourcePlugins finds the records that differ from the store).
  {
    let failWrite = false;
    const timers: { fn: () => void; off: boolean }[] = [];
    const pending = () => timers.filter(t => !t.off).length;
    const tick = () => { const due = timers.filter(t => !t.off); timers.length = 0; for (const t of due) t.fn(); };
    const write = (f: string, data: string) => { if (failWrite) throw Object.assign(new Error('disk'), { code: 'ENOSPC' }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
    const w = pluginsWorld({ recordsWrite: write, later: fn => { const t = { fn, off: false }; timers.push(t); return () => { t.off = true; }; } });
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1])), b = w.st.add(src('Corvane Group', 'src.corvane.example', [K2]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a)); w.recs.set('dev.vael.two', w.rec(a)); w.recs.set('dev.corvane.one', w.rec(b));
    const corvane = w.recs.get('dev.corvane.one');
    failWrite = true;
    let r!: ReturnType<SourcePlugins['changeKey']>;
    const logs = logsOf(() => { r = w.sp.changeKey(a.id, [K3]); });
    const kidsOf = (id: string) => J(w.recs.get(id)?.sourceKeys?.map(k => k.keyId));
    const at0 = { failed: r.failed, store: w.st.get(a.id)?.keys.join() === K3, rec: kidsOf('dev.vael.one'), owed: pending() };
    tick(); // still not writable: tried again, still owed
    const at1 = { rec: kidsOf('dev.vael.one'), owed: pending() };
    failWrite = false;
    const logs2 = logsOf(() => tick());
    const at2 = { one: kidsOf('dev.vael.one'), two: kidsOf('dev.vael.two'), src: w.recs.get('dev.vael.one')?.source, owed: pending() };
    tick();
    check('SRC-rekey-retry: a record rewrite that failed keeps the new key, is tried again on refresh until it is written, then nothing is owed; another source\'s records are untouched',
      at0.failed === 'ENOSPC' && at0.store && at0.rec === J([keyIdOf(K1)]) && at0.owed === 1 && at1.rec === J([keyIdOf(K1)]) && at1.owed === 1
      && at2.one === J([keyIdOf(K3)]) && at2.two === J([keyIdOf(K3)]) && at2.src === a.id && at2.owed === 0 && pending() === 0 && J(w.recs.get('dev.corvane.one')) === J(corvane)
      && logs.some(l => l === `MARKET source=${a.id} rekey_failed ENOSPC`) && logs2.some(l => l === `MARKET source=${a.id} rekeyed 2`), J({ at0, at1, at2, logs, logs2 }));
    // the next start: records that differ from the store (a run that quit before the rewrite) are rewritten by the start's refresh
    failWrite = true;
    w.sp.changeKey(b.id, [K1]);
    w.sp.stop();
    failWrite = false;
    const sp2 = new SourcePlugins({ store: w.st, records: w.recs, sources: { client: () => ({} as MarketClient), sync: () => {}, onChange: () => () => {} } as unknown as MarketSources, adopt: () => true, apply: () => {},
      later: fn => { const t = { fn, off: false }; timers.push(t); return () => { t.off = true; }; } });
    const before = kidsOf('dev.corvane.one');
    sp2.refresh();
    check('SRC-rekey-retry-start: the start\'s refresh rewrites the records that differ from the store; nothing is owed after it',
      before === J([keyIdOf(K2)]) && kidsOf('dev.corvane.one') === J([keyIdOf(K1)]) && kidsOf('dev.vael.one') === J([keyIdOf(K3)]) && pending() === 0, J({ before, after: kidsOf('dev.corvane.one'), owed: pending() }));
  }
  // The first refresh fires from market.load(), before the staged updates; a rollback (confirmStarted) or a repair
  // (applyStaged) then writes back a record an earlier run kept, with the keys from before a Change key. start() (main.ts, after them)
  // rewrites it again.
  {
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.recs.set('dev.vael.one', w.rec(a));
    const prev = w.recs.get('dev.vael.one')!; // the record a staged update kept as its `prev`, before the Change key
    const b = w.st.setKeys(a.id, [K3]);
    w.recs.set('dev.vael.one', w.rec(b)); // the earlier run's Change key rewrote the records
    w.sp.refresh(); // market.load(): the first refresh, nothing differs yet
    w.recs.set('dev.vael.one', prev); // confirmStarted's rollback puts the old record back
    const rolled = J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId));
    const logs = logsOf(() => w.sp.start());
    const after = J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId));
    check('SRC-rekey-start-order: a record a rollback wrote back with the old keys after the first refresh gets the new keys at start()',
      rolled === J([keyIdOf(K1)]) && after === J([keyIdOf(K3)]) && w.recs.get('dev.vael.one')?.source === a.id && logs.includes(`MARKET source=${a.id} rekeyed 1`),
      J({ rolled, after, logs }));
  }
  // A rewrite that keeps failing logs rekey_failed once per code, not on every retry
  {
    let code: string | null = null;
    const timers: { fn: () => void; ms: number; off: boolean }[] = [];
    const waits: number[] = [];
    const tick = () => { const due = timers.filter(t => !t.off); timers.length = 0; for (const t of due) { waits.push(t.ms); t.fn(); } };
    const write = (f: string, data: string) => { if (code !== null) throw Object.assign(new Error('disk'), { code }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
    const w = pluginsWorld({ recordsWrite: write, later: (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return () => { t.off = true; }; } });
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a));
    code = 'ENOSPC';
    const logs = logsOf(() => { w.sp.changeKey(a.id, [K3]); tick(); tick(); tick(); code = 'EACCES'; tick(); tick(); code = null; tick(); });
    const failed = logs.filter(l => l.includes('rekey_failed'));
    check('SRC-rekey-log-once: a rewrite that keeps failing logs rekey_failed once per code, not on each retry; the rewrite done logs rekeyed; nothing is owed after it',
      J(failed) === J([`MARKET source=${a.id} rekey_failed ENOSPC`, `MARKET source=${a.id} rekey_failed EACCES`]) && logs.includes(`MARKET source=${a.id} rekeyed 1`)
      && J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId)) === J([keyIdOf(K3)]) && timers.filter(t => !t.off).length === 0, J(logs));
    // the retry backed off while it failed; once nothing was owed, the next failure's retry waits SOURCE_RETRY_MS again, and it logs again
    code = 'ENOSPC';
    const logs2 = logsOf(() => { w.sp.changeKey(a.id, [K1]); });
    const again = timers.filter(t => !t.off).map(t => t.ms);
    check('SRC-busy-retry-backoff-reset: the waits double while a retry is owed; once nothing is owed the next retry waits SOURCE_RETRY_MS again',
      J(waits) === J([5_000, 10_000, 20_000, 40_000, 80_000, 160_000]) && J(again) === J([SOURCE_RETRY_MS]) && logs2.includes(`MARKET source=${a.id} rekey_failed ENOSPC`),
      J({ waits, again, logs2 }));
    // a retry with the same code logs nothing; the user's own Change key (another key) logs its failure; a rewrite done on the retry clears what was logged, so a later
    // failure of the same code (a start's rewrite after a rollback) logs again
    const logs3 = logsOf(() => { tick(); w.sp.changeKey(a.id, [K2]); });
    code = null;
    tick();
    const oldRec = { ...w.rec(a), ...recordSourceOf({ id: a.id, indexUrl: a.indexUrl, keys: [K1] }) };
    w.recs.set('dev.vael.one', oldRec); // a rollback writes an older record back
    code = 'ENOSPC';
    const logs4 = logsOf(() => w.sp.start());
    code = null;
    tick();
    const fails = (l: string[]) => l.filter(x => x === `MARKET source=${a.id} rekey_failed ENOSPC`).length;
    check('SRC-rekey-log-again: a retry\'s same code is not logged again, a Change key\'s is; after a rewrite succeeded the same code is logged again',
      fails(logs3) === 1 && fails(logs4) === 1 && J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId)) === J([keyIdOf(K2)]) && timers.filter(t => !t.off).length === 0,
      J({ logs3, logs4 }));
    // a retry that finds nothing left to rewrite (another write gave the records the new keys first) clears what was logged too
    code = 'ENOSPC';
    const logs5 = logsOf(() => { w.sp.changeKey(a.id, [K3]); });
    code = null;
    w.recs.set('dev.vael.one', { ...w.rec(a), ...recordSourceOf({ id: a.id, indexUrl: a.indexUrl, keys: [K3] }) }); // e.g. an update's record write
    tick(); // nothing left to rewrite
    w.recs.set('dev.vael.one', oldRec);
    code = 'ENOSPC';
    const logs6 = logsOf(() => w.sp.start());
    code = null;
    tick();
    check('SRC-rekey-log-cleared: a retry with nothing left to rewrite clears what was logged; a later failure of the same code is logged again',
      fails(logs5) === 1 && fails(logs6) === 1 && J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId)) === J([keyIdOf(K3)]) && timers.filter(t => !t.off).length === 0,
      J({ logs5, logs6 }));
  }
  // The start's rewrite takes only a record whose index URL is its source's (a record of another URL is never
  // rebound without the user); a record of the same source id with another index URL keeps its URL and keys, and is logged (count only)
  {
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    const other = { id: a.id, indexUrl: 'https://other.example/index.json' };
    w.recs.set('dev.vael.one', w.rec(a)); // the source's URL, the old key: rewritten
    w.recs.set('dev.vael.moved', w.rec({ ...other, keys: [K1] })); // another URL, the old key
    w.st.setKeys(a.id, [K3]);
    const a3 = w.st.get(a.id)!;
    w.recs.set('dev.vael.urlonly', w.rec({ ...other, keys: [K3] })); // another URL, the new key
    w.recs.set('dev.vael.done', w.rec(a3)); // the source's URL and new key already: not written again
    const b = w.st.add(src('Corvane Group', 'src.corvane.example', [K2]));
    w.recs.set('dev.corvane.moved', w.rec({ id: b.id, indexUrl: 'https://elsewhere.example/index.json', keys: [K1] })); // its only record: another URL
    const moved = J(w.recs.get('dev.vael.moved')), urlonly = J(w.recs.get('dev.vael.urlonly')), cmoved = J(w.recs.get('dev.corvane.moved'));
    const logs = logsOf(() => { w.sp.refresh(); w.sp.start(); });
    const kids = J(w.recs.get('dev.vael.one')?.sourceKeys?.map(k => k.keyId));
    check('SRC-rekey-same-url: only a record with its source\'s index URL gets the new keys; one with another URL keeps its URL and keys; logged once, a count only',
      kids === J([keyIdOf(K3)]) && J(w.recs.get('dev.vael.moved')) === moved && J(w.recs.get('dev.vael.urlonly')) === urlonly && J(w.recs.get('dev.corvane.moved')) === cmoved
      && J(logs.filter(l => l.includes('rekeyed'))) === J([`MARKET source=${a.id} rekeyed 1`])
      && J(logs.filter(l => l.includes('rekey_skipped')).sort()) === J([`MARKET source=${a.id} rekey_skipped 2`, `MARKET source=${b.id} rekey_skipped 1`].sort())
      && !logs.some(l => l.includes('example')), J({ kids, logs, moved: w.recs.get('dev.vael.moved')?.sourceUrl }));
  }
  // A store held by another process (Windows): no client for it, its plugins held; a client change reads it again and lifts them.
  {
    let held = true, now = 1_000_000;
    const read: ReadIO = { readFileSync: (f, enc) => { if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); }, win32: true, sleep: () => {} };
    const first = pluginsWorld();
    const a = first.st.add(src('Vael Industries', 'vael.example', [K1]));
    first.recs.set('dev.vael.one', first.rec(a)); first.recs.set('dev.official.one', first.rec());
    const st = store(first.file, { io: { read, now: () => now } });
    const live = new Set<string>(), calls: string[] = [];
    const fns = new Set<(sid: string | null) => void>();
    const sources = {
      client: (sid: string | null) => (sid !== null && live.has(sid) ? ({} as MarketClient) : undefined),
      sync: () => { calls.push('sync'); if (st.status() === 'busy') return; for (const s of st.list()) live.add(s.id); },
      onChange: (fn: (sid: string | null) => void) => { fns.add(fn); return () => { fns.delete(fn); }; },
    };
    const sp = new SourcePlugins({ store: st, records: first.recs, sources: sources as unknown as MarketSources, adopt: () => true, apply: () => { calls.push('apply'); } });
    sources.sync();
    const orphansHeld = throws(() => sp.orphansFor(a.indexUrl, [K1]));
    check('SRC-store-busy-orphans: while the store is held, what a source would take back is not known (busy), never nothing', codeOf(orphansHeld) === 'busy', codeOf(orphansHeld));
    const whileHeld = [sp.holdOf('dev.vael.one'), sp.holdOf('dev.official.one')];
    for (const fn of fns) fn(null);
    const stillHeld = sp.holdOf('dev.vael.one');
    const callsHeld = calls.filter(c => c === 'apply').length;
    held = false; now += 1000;
    for (const fn of fns) fn(null);
    const after = sp.holdOf('dev.vael.one');
    for (const fn of fns) fn(null);
    check('SRC-store-busy-holds: a held store holds its plugins (source_busy), official ones run; once it reads, a client change makes the clients and applies the holds once',
      J(whileHeld) === J(['source_busy', null]) && stillHeld === 'source_busy' && callsHeld === 0 && after === null && calls.filter(c => c === 'apply').length === 1
      && calls.filter(c => c === 'sync').length === 2, J({ whileHeld, stillHeld, after, calls }));
    const e = throws(() => new SourcePlugins({ store: store(first.file, { io: { read: { ...read, readFileSync: () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); } } } }), records: first.recs, sources: sources as unknown as MarketSources, adopt: () => true, apply: () => {} }).remove(a.id));
    check('SRC-store-busy-remove: a held store removes nothing (busy)', codeOf(e) === 'busy', codeOf(e));
  }
  // The install records held: the holds fail closed, orphansFor says busy, a re-add keeps the source and binds nothing.
  {
    let held = false;
    const read: ReadIO = { readFileSync: (f, enc) => { if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); }, win32: true, sleep: () => {} };
    const w = pluginsWorld();
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.sp.refresh();
    w.recs.set('dev.vael.one', w.rec(a));
    w.sp.remove(a.id);
    const recs2 = new InstallRecords(path.join(w.d, 'market', 'installed.json'), { read });
    held = true;
    const sp2 = new SourcePlugins({ store: w.st, records: recs2, sources: { client: () => ({} as MarketClient), sync: () => {}, onChange: () => () => {} } as unknown as MarketSources, adopt: () => true, apply: () => {} });
    const ob = throws(() => sp2.orphansFor(a.indexUrl, [K1]));
    const r = sp2.add({ name: 'Vael Industries', indexUrl: a.indexUrl, keys: [K1] });
    const rm = sp2.remove(r.source.id);
    check('SRC-records-busy: the install records held: every installed plugin is held (fail closed), orphansFor and a re-add bind nothing (busy), remove says off is not known',
      sp2.holdOf('dev.vael.one') === 'source_busy' && sp2.holdOf('dev.anything') === 'source_busy' && codeOf(ob) === 'busy' && r.restored.length === 0 && r.failed === 'busy' && rm.off === null,
      J({ ob: codeOf(ob), r, rm }));
  }
}

// A held store or held install records are tried again on a timer, so the holds lift with "Check for updates" off (no
// index client changes then). The fake apply asks holdOf for each installed plugin, as the registry's applyRevocations does.
function busyWorld(o: { storeHeld: () => boolean; recsHeld?: () => boolean }) {
  const first = pluginsWorld();
  const a = first.st.add(src('Vael Industries', 'vael.example', [K1]));
  let now = 5_000_000;
  const held = (f: () => boolean): ReadIO => ({ readFileSync: (p, enc) => { if (f()) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(p, enc); }, win32: true, sleep: () => {} });
  const st = store(first.file, { io: { read: held(o.storeHeld), now: () => now } });
  const recs = new InstallRecords(path.join(first.d, 'market', 'installed.json'), { read: held(o.recsHeld ?? (() => false)) });
  const live = new Set<string>(), calls: string[] = [];
  const timers: { fn: () => void; ms: number; off: boolean }[] = [];
  const pending = () => timers.filter(t => !t.off);
  const sources = {
    client: (sid: string | null) => (sid !== null && live.has(sid) ? ({} as MarketClient) : undefined),
    sync: () => { calls.push('sync'); if (st.status() === 'busy') return; for (const s of st.list()) live.add(s.id); },
    onChange: () => () => {}, // "Check for updates" off: no index client ever changes
  };
  const ids: string[] = [], holds = new Map<string, string | null>();
  const sp: SourcePlugins = new SourcePlugins({
    store: st, records: recs, sources: sources as unknown as MarketSources, adopt: () => true,
    apply: () => { calls.push('apply'); for (const id of ids) holds.set(id, sp.holdOf(id)); },
    later: (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return () => { t.off = true; }; },
  });
  return {
    first, a, sp, live, calls, ids, holds, pending,
    /** One second or more later (the store reads a held file again only then), the due timers run. */
    tick: (): number => { now += 6_000; const due = pending(); timers.length = 0; for (const t of due) t.fn(); return due.length; },
    applies: () => calls.filter(c => c === 'apply').length, syncs: () => calls.filter(c => c === 'sync').length,
    register: () => { for (const id of ids) holds.set(id, sp.holdOf(id)); }, // startAll: the registry asks every installed plugin's hold
    sync: () => sources.sync(),
  };
}

async function srcBusyRetry(): Promise<void> {
  // the store held at start, a plugin bound to it
  {
    let storeHeld = false;
    const w = busyWorld({ storeHeld: () => storeHeld });
    w.first.recs.set('dev.vael.one', w.first.rec(w.a)); w.first.recs.set('dev.official.one', w.first.rec());
    w.ids.push('dev.vael.one', 'dev.official.one');
    storeHeld = true;
    w.sync(); // MarketSources.load: no client while the store is held
    w.register();
    w.sp.refresh(); // main.ts after revocations.apply()
    const at0 = { vael: w.holds.get('dev.vael.one'), official: w.holds.get('dev.official.one'), owed: w.pending().length, ms: w.pending()[0]?.ms };
    w.tick(); // still held: nothing applied, tried again
    const at1 = { applies: w.applies(), owed: w.pending().length };
    storeHeld = false;
    w.tick(); // it reads: the clients are made after it and the holds applied
    const at2 = { vael: w.holds.get('dev.vael.one'), official: w.holds.get('dev.official.one'), syncs: w.syncs(), applies: w.applies(), owed: w.pending().length };
    const ran = w.tick();
    check('SRC-busy-retry-store: a held store is read again on a timer with no index client change; once it reads, its clients are made and the holds lift; no retry is left',
      at0.vael === 'source_busy' && at0.official === null && at0.owed === 1 && at0.ms === SOURCE_RETRY_MS && at1.applies === 0 && at1.owed === 1
      && at2.vael === null && at2.official === null && at2.syncs === 2 && at2.applies === 1 && at2.owed === 0 && ran === 0, J({ at0, at1, at2, ran, calls: w.calls }));
  }
  // the install records held at start (Windows: a scanner holds installed.json): every installed plugin is held, the official one too
  {
    let recsHeld = false;
    const w = busyWorld({ storeHeld: () => false, recsHeld: () => recsHeld });
    w.first.recs.set('dev.vael.one', w.first.rec(w.a)); w.first.recs.set('dev.official.one', w.first.rec());
    w.ids.push('dev.vael.one', 'dev.official.one');
    recsHeld = true;
    w.sync();
    w.register();
    w.sp.refresh(); // the store reads: the clients are made and the holds applied; the records are held, so a retry is owed
    const at0 = { vael: w.holds.get('dev.vael.one'), official: w.holds.get('dev.official.one'), applies: w.applies(), owed: w.pending().length };
    w.tick(); // still held: applied again, still owed
    const at1 = { vael: w.holds.get('dev.vael.one'), applies: w.applies(), owed: w.pending().length };
    recsHeld = false;
    w.tick(); // they read: applied, the holds lift
    const at2 = { vael: w.holds.get('dev.vael.one'), official: w.holds.get('dev.official.one'), applies: w.applies(), owed: w.pending().length };
    const ran = w.tick();
    w.sp.refresh(); // an index client change after the holds lifted: nothing is owed, nothing applied again
    const extra = w.applies() - at2.applies;
    check('SRC-busy-retry-records: held install records hold every installed plugin (source_busy), applied again on a timer until they read; then the holds lift and no retry is left',
      at0.vael === 'source_busy' && at0.official === 'source_busy' && at0.applies === 1 && at0.owed === 1 && at1.vael === 'source_busy' && at1.applies === 2 && at1.owed === 1
      && at2.vael === null && at2.official === null && at2.applies === 3 && at2.owed === 0 && ran === 0 && extra === 0, J({ at0, at1, at2, ran, extra }));
  }
  // a store held at start with no plugin bound to it: nothing asks holdOf, yet the start's refresh tries it again until its clients are made
  {
    let storeHeld = true;
    const w = busyWorld({ storeHeld: () => storeHeld });
    w.sync();
    w.sp.refresh();
    const owed = w.pending().length;
    storeHeld = false;
    w.tick();
    check('SRC-busy-retry-start: the start\'s refresh tries a held store again with no plugin held; once it reads, its clients are made',
      owed === 1 && w.live.has(w.a.id) && w.syncs() === 2 && w.applies() === 1 && w.pending().length === 0, J({ owed, live: [...w.live], calls: w.calls }));
  }
  // stop() (the quit path): the owed retry is cancelled and nothing is tried again
  {
    const w = busyWorld({ storeHeld: () => true });
    w.first.recs.set('dev.vael.one', w.first.rec(w.a));
    w.ids.push('dev.vael.one');
    w.register();
    const owed = w.pending().length;
    w.sp.stop();
    w.calls.length = 0;
    w.sp.refresh();
    check('SRC-busy-retry-stop: stop() cancels the owed retry; a refresh after it does nothing', owed === 1 && w.pending().length === 0 && w.calls.length === 0, J({ owed, pending: w.pending().length, calls: w.calls }));
  }
  // The retry backs off (5 s, doubled each time, at most SOURCE_RETRY_MAX_MS) and starts at 5 s again once nothing is owed
  {
    let recsHeld = true;
    const w = busyWorld({ storeHeld: () => false, recsHeld: () => recsHeld });
    w.first.recs.set('dev.vael.one', w.first.rec(w.a));
    w.ids.push('dev.vael.one');
    w.sync();
    w.register();
    w.sp.refresh();
    const waits: number[] = [];
    for (let i = 0; i < 9; i++) { waits.push(w.pending()[0]?.ms ?? -1); w.tick(); }
    recsHeld = false;
    w.tick();
    const lifted = { vael: w.holds.get('dev.vael.one'), owed: w.pending().length };
    check('SRC-busy-retry-backoff: a retry waits 5 s, doubled each time up to SOURCE_RETRY_MAX_MS; the holds lift once the records read, nothing owed after',
      SOURCE_RETRY_MAX_MS === 300_000 && J(waits) === J([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000]) && lifted.vael === null && lifted.owed === 0,
      J({ waits, lifted }));
  }
  // a plugin bound to a source in the store whose index client was never made (client_failed): held (source_busy), but no retry is owed for
  // it, so apply() is not run again on a timer forever; a client change applies nothing either
  {
    const timers: { fn: () => void; ms: number; off: boolean }[] = [];
    const w = pluginsWorld({ later: (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return () => { t.off = true; }; } });
    const a = w.st.add(src('Vael Industries', 'vael.example', [K1]));
    w.recs.set('dev.vael.one', w.rec(a));
    w.sp.refresh();
    w.live.delete(a.id); // MarketSources.sync: client_failed, no client for it
    w.calls.length = 0;
    const hold = w.sp.holdOf('dev.vael.one');
    const owed = timers.filter(t => !t.off).length;
    for (let i = 0; i < 3; i++) { const due = timers.filter(t => !t.off); timers.length = 0; for (const t of due) t.fn(); }
    w.fire();
    check('SRC-busy-retry-no-client: a bound source with no index client holds its plugin (source_busy) but owes no retry; nothing is applied again',
      hold === 'source_busy' && owed === 0 && w.calls.filter(c => c === 'apply').length === 0, J({ hold, owed, calls: w.calls }));
  }
}

// Revocations.adopt: what the old source revoked joins the new source's record before its plugins move; fail closed.
async function srcAdopt(): Promise<void> {
  const d = profile();
  const fileOf = (sid: string): string => path.join(d, 'market', 'sources', sid, 'state.json');
  let busySid: string | null = null;
  const read: ReadIO = { readFileSync: (f, enc) => { if (busySid !== null && f === fileOf(busySid)) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); }, win32: true, sleep: () => {} };
  const revs = () => new Revocations({
    client: { catalog: () => null, onChange: () => () => {}, state: () => ({ phase: 'idle', held: null }) as never, installGate: () => ({ ok: false }) as never },
    registry: { applyRevocations: () => [], manifestOf: () => undefined }, themes: { addedIds: () => [], versionOf: () => null, remove: async () => {} },
    state: new MarketStateFile(path.join(d, 'market', 'state.json')), notice: () => {}, nameOf: () => 'x',
    sources: { sourceIds: () => [], client: () => undefined, stateFile: sid => new MarketStateFile(fileOf(sid), read, sid), onChange: () => () => {}, boundSource: () => undefined },
  });
  const R = (reason: string) => ({ versions: '*' as const, reason, date: '2026-11-18' });
  const A = 'aaaaaaaaaaaaaaaa', B = 'bbbbbbbbbbbbbbbb', C = 'cccccccccccccccc', D = 'dddddddddddddddd';
  const T1 = '2026-11-10T00:00:00Z', T2 = '2026-11-12T00:00:00Z', T3 = '2026-11-14T00:00:00Z';
  new MarketStateFile(fileOf(A)).patch({ revocations: { generated: T2, catalog: 'a'.repeat(64), list: { 'dev.x.one': R('one'), 'dev.x.two': R('two') } } });
  new MarketStateFile(fileOf(B)).patch({ revocations: { generated: T1, catalog: 'b'.repeat(64), list: { 'dev.x.own': R('own') } } });
  new MarketStateFile(fileOf(C)).patch({ revocations: { generated: T3, catalog: 'c'.repeat(64), list: {} } });
  const rv = revs();
  const okB = rv.adopt(A, B, ['dev.x.one', 'dev.x.none']);
  const b = new MarketStateFile(fileOf(B)).read().revocations;
  check('SRC-adopt-merge: the old source\'s revocations of the moved ids join the new record, its own entries kept, the newer head kept (only a fresh catalog that new lifts them)',
    okB && J(Object.keys(b?.list ?? {}).sort()) === J(['dev.x.one', 'dev.x.own']) && b?.generated === T2 && b?.catalog === 'a'.repeat(64)
    && rv.revocationOf('dev.x.one', '1.0.0', B)?.reason === 'one', J(b));
  const okC = rv.adopt(A, C, ['dev.x.two']);
  const c = new MarketStateFile(fileOf(C)).read().revocations;
  check('SRC-adopt-newer-to: a new record newer than the old one keeps its own head', okC && c?.generated === T3 && c?.catalog === 'c'.repeat(64) && J(Object.keys(c?.list ?? {})) === J(['dev.x.two']), J(c));
  const okNone = rv.adopt(A, D, ['dev.x.none']);
  check('SRC-adopt-nothing: nothing revoked to carry: true, nothing written', okNone && !fs.existsSync(fileOf(D)));
  busySid = A;
  const heldFrom = revs().adopt(A, D, ['dev.x.one']);
  busySid = D;
  const heldTo = revs().adopt(A, D, ['dev.x.one']);
  busySid = null;
  check('SRC-adopt-held: either record held by another process: false (the plugins stay where they are), nothing written', !heldFrom && !heldTo && !fs.existsSync(fileOf(D)), J({ heldFrom, heldTo }));
}

// wire.ts: the product's sources as main.ts makes them (the build kind's official prefix, the damaged-file notice, id_taken on held records).
async function srcWire(): Promise<void> {
  const d = profile();
  const env = { EVECYNO_TEST_INDEX_URL: 'http://127.0.0.1:8123/v1/index.json' };
  fs.mkdirSync(path.dirname(sourcesFile(d)), { recursive: true });
  fs.writeFileSync(sourcesFile(d), 'not json');
  const official = new MarketClient(appMarketDeps({ version: '0.9.0', userData: d, testBuild: true, env, checkOn: () => false }));
  let busy = false;
  const records = { boundSource: (id: string) => (busy ? 'busy' as const : id === 'dev.x' ? '0123456789abcdef' : undefined),
    entries: () => (busy ? 'busy' as const : [['dev.x', { version: '1.0.0', sha256: 'ab'.repeat(32), firstParty: false, dev: '1', ino: '2', at: '2026-11-18T10:00:00.000Z', source: '0123456789abcdef' }]] as [string, InstallRecord][]) };
  const notices: { title: string; body: string }[] = [];
  const { store: st, sources: ms } = appMarketSources({ version: '0.9.0', userData: d, testBuild: true, env, official, checkOn: () => false, records, onDamaged: n => { notices.push(n); } });
  logsOf(() => { ms.load(); });
  const off = throws(() => st.add({ name: 'Own', indexUrl: env.EVECYNO_TEST_INDEX_URL, keys: [K1] }));
  const own = st.add({ name: 'Own', indexUrl: 'http://127.0.0.1:8124/v1/index.json', keys: [K1] });
  ms.sync();
  const free = ms.idTaken('dev.y', null), taken = ms.idTaken('dev.x', null);
  busy = true;
  const held = ms.idTaken('dev.y', null);
  const sourcesBefore = fs.readFileSync(sourcesFile(d), 'utf8');
  const addHeld = throws(() => st.add({ name: 'Other', indexUrl: 'http://127.0.0.1:8125/v1/index.json', keys: [K2] }));
  const sourcesAfter = fs.readFileSync(sourcesFile(d), 'utf8');
  busy = false;
  const r0 = { version: '1.0.0', sha256: 'ab'.repeat(32), firstParty: false, dev: '1', ino: '2', at: '2026-11-18T10:00:00.000Z' };
  const idsOf = recordSourceIds({ entries: () => [['a.one', { ...r0, source: 'aaaaaaaaaaaaaaaa' }], ['a.two', { ...r0, source: 'aaaaaaaaaaaaaaaa' }], ['b.one', { ...r0, source: 'bbbbbbbbbbbbbbbb' }], ['off.one', r0]] });
  const idsHeld = throws(() => recordSourceIds({ entries: () => 'busy' }));
  check('SRC-wire-sources-id-records: appMarketSources hands the store the install records\' source ids (each once, none for an official record); held records refuse an add (busy), nothing written',
    codeOf(addHeld) === 'busy' && sourcesAfter === sourcesBefore && J(st.list().map(x => x.id)) === J([own.id]) && J(idsOf) === J(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']) && codeOf(idsHeld) === 'busy',
    J({ addHeld: codeOf(addHeld), idsOf, idsHeld: codeOf(idsHeld) }));
  const rs = revocationSources(ms, records);
  const heard: (string | null)[] = [];
  let tell: ((sid: string | null, s: never) => void) | null = null;
  revocationSources({ sourceIds: () => [], client: () => undefined, stateFile: () => { throw new Error('x'); }, onChange: fn => { tell = fn as never; return () => {}; } }, records)
    .onChange(s => { heard.push(s); });
  (tell as ((sid: string | null, s: never) => void) | null)?.(own.id, undefined as never);
  check('SRC-wire-sources: appMarketSources keeps sources.json in the profile (a damaged one set aside with the notice), refuses the build\'s own index prefix, makes the clients, reads held records as id_taken',
    J(notices) === J([sourcesDamagedNotice()]) && codeOf(off) === 'refused' && refusalsOf(off).some(r => r.code === 'url_official') && J(ms.sourceIds()) === J([own.id])
    && J(store(sourcesFile(d), TEST_RULES).list().map(s => s.id)) === J([own.id]) && !free && taken && held, J({ notices, off: refusalsOf(off), ids: ms.sourceIds(), free, taken, held }));
  check('SRC-wire-revocation-sources: revocationSources hands Revocations the clients, the state files, the changes and the binding',
    J(rs.sourceIds()) === J([own.id]) && rs.client(own.id) === ms.client(own.id) && rs.stateFile(own.id) !== undefined && rs.boundSource('dev.x') === '0123456789abcdef'
    && rs.boundSource('dev.y') === undefined && heard.includes(own.id), J({ heard }));
  ms.stop();
}

async function main(): Promise<void> {
  const runA = async (name: string, f: () => Promise<void>): Promise<void> => { try { await f(); } catch (e) { check(`${name} ran`, false, `threw ${codeOf(e)} ${String((e as Error)?.message ?? e)}`.slice(0, 300)); } };
  await runA('SRC-plugins', srcPlugins);
  await runA('SRC-busy-retry', srcBusyRetry);
  await runA('SRC-wire', srcWire);
  await runA('SRC-adopt', srcAdopt);
  await runA('SRC-client', srcClients);
  await runA('SRC-client-keys', srcClientKeys);
  await runA('SRC-client-check-switch', srcClientSwitch);
  await runA('SRC-client-id-taken', srcIdTaken);
  await runA('SRC-client-public-only-real', srcPublicOnlyReal);
  await runA('SRC-trial', srcTrial);
  await runA('SRC-client-loopback-test-build', srcLoopbackTestBuild);
  await runA('SRC-client-sync', srcSync);
  await runA('SRC-revoke-theme-ignored', srcRevokeThemeIgnored);
  await runA('SRC-private-etag', srcEtag);
  await runA('SRC-private-etag-cleared-at-load', srcEtagAtLoad);
  await runA('SRC-fetch-window', srcFetchWindow);
  await runA('SRC-removed-cache', srcRemovedCache);
  await runA('SRC-removed-pruned-at-start', srcRemovedAtStart);
  fs.rmSync(root, { recursive: true, force: true });
  suite.end();
  process.exit();
}
void main();
