// Node-only self-test of the plugin index format v1: node dist/selftest-market-index.js
// - market/indexformat.ts: the signed head (size caps, the signature with the keys given, the parser, the trusted comment of the parsed
//   `generated`, in that order), the content-addressed catalog (its size and SHA-256 against the head before one byte is parsed; the
//   failure rule: refuse the index, drop a listing, ignore a type, remove a category), and the permissions normalisation it shares with
//   the manifest parser (manifest.ts parsePermissions).
// - FR-v1-routes, FR-v1-shots: the /v1/ routes of the fake release server (test/fake-release/server.mjs, on 127.0.0.1), the shot files among them.
// Heads are signed here with the committed TEST keys (test-index; test-release only to show that it is refused) and a throwaway key
// made in memory as the standby. Nothing reaches the network.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { blake2b512 } from './blake2b';
import { parsePublicKey, type MinisignKey } from './minisign';
import { requested } from './grants';
import { parseManifest, parsePermissions, type ManifestV1 } from './manifest';
import {
  ARCHIVE_IDLE_MS, CATEGORIES, DEFAULT_INDEX_LIFETIME_DAYS, INDEX_EVERY_MS, INDEX_RETRY_MS, INDEX_TIMEOUT_MS, INDEX_URL, MARKET_URL_PREFIX,
  MAX_ARCHIVE_BYTES, MAX_CATALOG_BYTES, MAX_HEAD_BYTES, MAX_INDEX_LIFETIME_MS, MAX_INDEX_SIG_BYTES,
  SHOT_MAX, SHOT_MAX_BYTES, SHOT_MAX_PIXELS, SHOT_MAX_SIDE, SHOT_MIN_SIDE, SHOT_NAME_RE, SHOT_PATH_RE, shotPathOk, shotUrlOf, shotsProblem,
  catalogMatches, indexComment, listingDifference, listingProblem, parseCatalog, parseIndexHead, permissionsKey, verifyIndexHead, type Catalog, type IndexHead, type Listing,
} from './market/indexformat';
import { selftest } from './selfcheck';

const suite = selftest('market-index');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.replace(/\r?\n/g, ' | ').slice(0, 700) : ''}`);
};
const J = JSON.stringify;
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const codeOf = (f: () => unknown): string => { try { f(); return 'none'; } catch (e) { return String((e as { code?: unknown }).code ?? 'nocode'); } };
const errOf = (f: () => unknown): string => { try { f(); return ''; } catch (e) { return String((e as Error).message); } };
const KEYS_DIR = path.resolve(__dirname, '..', 'test', 'keys');

// ---- signers: the committed TEST keys (minisign's secret-key layout) and a throwaway standby ------------------------------------------
type Signer = { key: MinisignKey; sign(data: Buffer, trusted: string): string };
const mkSigner = (priv: crypto.KeyObject, id: Buffer, key: MinisignKey): Signer => ({
  key,
  sign(data, trusted) {
    const sig = crypto.sign(null, blake2b512(data), priv), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), priv);
    return ['untrusted comment: signature from selftest-market-index (TEST key)', Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64'),
      `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
  },
});
function testSigner(name: 'test-index' | 'test-release'): Signer {
  const body = Buffer.from(fs.readFileSync(path.join(KEYS_DIR, `${name}.key`), 'utf8').split(/\r?\n/)[1], 'base64');
  const id = body.subarray(54, 62), seed = body.subarray(62, 94), pub = body.subarray(94, 126);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });
  return mkSigner(priv, Buffer.from(id), parsePublicKey(fs.readFileSync(path.join(KEYS_DIR, `${name}.pub`), 'utf8'))); // the committed .pub: what a test build trusts
}
function throwawaySigner(): Signer {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8);
  return mkSigner(privateKey, id, { keyId: Buffer.from(id).reverse().toString('hex').toUpperCase(), publicKey: Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url') });
}
const INDEX = testSigner('test-index'), RELEASE = testSigner('test-release'), STANDBY = throwawaySigner();
const INDEX_KEYS = [INDEX.key, STANDBY.key];
const COMMENT = (generated: string) => `eve-cyno-index v1 ${generated}`; // literal on purpose: a drift in indexComment shows here

// ---- samples ------------------------------------------------------------------------------------------------------------------------
const G = '2026-10-23T12:00:00Z', E60 = '2026-12-22T12:00:00Z';
const at = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString().replace(/\.000Z$/, 'Z');
const P = MARKET_URL_PREFIX;
const arch = (name: string, prefix = P, size = 1234, s = 'ab'.repeat(32)) => ({ url: `${prefix}archives/${name}`, sha256: s, size });
const PERMS = { characters: 'selected', esi: ['esi-location.read_location.v1'], network: ['https://api.example.com'], overlays: true };
type Obj = Record<string, unknown>;
const pluginVersion = (version: string, prefix = P, over: Obj = {}): Obj => ({
  version, released: '2026-10-01', changes: `Release ${version}.\nSecond line.`, archive: arch(`dev.example.intel-${version}.zip`, prefix), engines: '^1.0.0', permissions: PERMS, ...over,
});
const pluginListing = (id = 'dev.example.intel', over: Obj = {}, prefix = P): Obj => ({
  id, type: 'plugin', name: 'Intel Board', author: 'Example Author', firstParty: false, summary: 'Shows intel channel reports on a map',
  description: 'A board of intel reports.\n\nIt reads chat logs.', categories: ['intel', 'tools'], source: 'https://github.com/example/intel',
  versions: [pluginVersion('1.0.0', prefix), pluginVersion('1.10.0', prefix), pluginVersion('1.2.0', prefix)], // not newest first: the parser orders them
  ...over,
});
const themeListing = (id = 'dev.example.themes', over: Obj = {}, prefix = P): Obj => ({ // no firstParty: false by default
  id, type: 'theme', name: 'Dusk Themes', author: 'Example Author', summary: 'Two dark themes', description: '', categories: ['themes'], source: null,
  versions: [{ version: '2.0.0', released: '2026-10-10', changes: '', archive: arch('dev.example.themes-2.0.0.zip', prefix), engines: '^1.0.0', permissions: { overlays: true } }],
  ...over,
});
const REVOKED = [
  { id: 'dev.example.bad', versions: ['0.1.0', '0.2.0-beta.1'], reason: 'Sends chat logs to a third party', date: '2026-10-22' },
  { id: 'dev.example.worse', versions: '*', reason: 'Malware', date: '2026-10-21' },
];
const catalogOf = (o: { generated?: string; plugins?: unknown[]; revoked?: unknown[]; extra?: Obj } = {}): Obj => ({
  schema: 1, generated: o.generated ?? G, plugins: o.plugins ?? [pluginListing(), themeListing()], revoked: o.revoked ?? REVOKED, ...(o.extra ?? {}),
});
const bytesOf = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8');
const headOf = (cat: Buffer, o: { generated?: string; expires?: string; catalog?: unknown; flags?: unknown; extra?: Obj; prefix?: string } = {}): Obj => ({
  schema: 1, generated: o.generated ?? G, expires: o.expires ?? E60,
  catalog: o.catalog ?? { url: `${o.prefix ?? P}catalog/${sha(cat)}.json`, sha256: sha(cat), size: cat.length },
  ...(o.flags !== undefined ? { flags: o.flags } : {}), ...(o.extra ?? {}),
});
const CAT = bytesOf(catalogOf());
const HEAD = parseOr(() => parseIndexHead(bytesOf(headOf(CAT))));
function parseOr(f: () => IndexHead): IndexHead {
  try { return f(); } catch { return { schema: 1, generated: G, expires: E60, catalog: { url: `${P}catalog/${sha(CAT)}.json`, sha256: sha(CAT), size: CAT.length }, flags: {} }; }
}
/** Parses `catalog` (an object or bytes) against a head made for exactly those bytes. */
const parseCat = (catalog: unknown, o: { prefix?: string; admit?: (l: Listing) => boolean; tag?: (l: Listing) => Listing | null; generated?: string } = {}): Catalog => {
  const b = Buffer.isBuffer(catalog) ? catalog : bytesOf(catalog);
  const head: IndexHead = { schema: 1, generated: o.generated ?? G, expires: E60, catalog: { url: `${o.prefix ?? P}catalog/${sha(b)}.json`, sha256: sha(b), size: b.length }, flags: {} };
  return parseCatalog(b, head, { ...(o.prefix ? { prefix: o.prefix } : {}), ...(o.admit ? { admit: o.admit } : {}), ...(o.tag ? { tag: o.tag } : {}) });
};
const catCode = (catalog: unknown) => codeOf(() => parseCat(catalog));
/** parseCat for the drop counts: a refused index gives `dropped: -1` (so a check fails on its own label instead of ending the group). */
const safeCat = (catalog: unknown, o: Parameters<typeof parseCat>[1] = {}): Catalog => {
  try { return parseCat(catalog, o); } catch { return { schema: 1, generated: '', plugins: [], revoked: [], dropped: -1, shotsDropped: -1 }; }
};
const ids = (c: Catalog) => c.plugins.map(l => l.id);

// ---- the head --------------------------------------------------------------------------------------------------------------------------
function headChecks(): void {
  check('IX-constants', MARKET_URL_PREFIX === 'https://plugins.eve-cyno.dev/v1/' && INDEX_URL === 'https://plugins.eve-cyno.dev/v1/index.json'
    && MAX_HEAD_BYTES === 16_384 && MAX_INDEX_SIG_BYTES === 16_384 && MAX_CATALOG_BYTES === 4_194_304 && MAX_ARCHIVE_BYTES === 33_554_432
    && MAX_INDEX_LIFETIME_MS === 7_776_000_000 && MAX_INDEX_LIFETIME_MS === 90 * 86_400_000 && DEFAULT_INDEX_LIFETIME_DAYS === 60
    && INDEX_TIMEOUT_MS === 30_000 && ARCHIVE_IDLE_MS === 60_000 && INDEX_EVERY_MS === 14_400_000 && INDEX_RETRY_MS === 600_000
    && J(CATEGORIES) === J(['intel', 'industry', 'fleet', 'fitting', 'logistics', 'tools', 'themes']) && indexComment(G) === COMMENT(G));

  const h = headOf(CAT), b = bytesOf(h);
  const ok = verifyIndexHead(b, INDEX.sign(b, COMMENT(G)), INDEX_KEYS);
  check('IX-head-ok', ok.ok && ok.keyId === INDEX.key.keyId && J(ok.head) === J({ ...h, flags: {} }), J(ok));
  const sb = verifyIndexHead(b, STANDBY.sign(b, COMMENT(G)), INDEX_KEYS);
  check('IX-head-standby-key', sb.ok && sb.keyId === STANDBY.key.keyId && sb.keyId !== INDEX.key.keyId, J(sb));
  const ub = bytesOf(headOf(CAT, { extra: { mirror: 'https://elsewhere.example/', future: { a: [1, 2] } } }));
  const uk = verifyIndexHead(ub, INDEX.sign(ub, COMMENT(G)), INDEX_KEYS);
  check('IX-head-unknown-key-ignored', uk.ok && J(Object.keys(uk.head)) === J(['schema', 'generated', 'expires', 'catalog', 'flags']), J(uk));
  // The same head signed with the TEST release key: an index verifies only with the keys given (the index keys), so it fails; the
  // control shows the signature itself is good.
  const rk = verifyIndexHead(b, RELEASE.sign(b, COMMENT(G)), INDEX_KEYS);
  check('IX-head-release-key-refused', !rk.ok && rk.reason === 'verify_failed' && verifyIndexHead(b, RELEASE.sign(b, COMMENT(G)), [RELEASE.key]).ok, J(rk));
  // The comment must be exactly indexComment of the parsed `generated`: another time, the expiry time, another prefix or a release
  // comment fail.
  const comments = [COMMENT('2026-10-23T12:00:01Z'), COMMENT(E60), `eve-cyno-index v2 ${G}`, `eve-cyno-index v1 ${G} `, 'eve-cyno-desktop release stable 0.1.0'];
  const cm = comments.map(c => verifyIndexHead(b, INDEX.sign(b, c), INDEX_KEYS));
  check('IX-head-comment-mismatch', cm.every(r => !r.ok && r.reason === 'verify_failed'), J(cm));

  const headCode = (head: unknown) => codeOf(() => parseIndexHead(bytesOf(head)));
  const signedReason = (head: unknown) => { const x = bytesOf(head); const r = verifyIndexHead(x, INDEX.sign(x, COMMENT(G)), INDEX_KEYS); return r.ok ? 'ok' : r.reason; };
  check('IX-head-schema-2', headCode(headOf(CAT, { extra: { schema: 2 } })) === 'bad_index' && headCode(headOf(CAT, { extra: { schema: '1' } })) === 'bad_index'
    && signedReason(headOf(CAT, { extra: { schema: 2 } })) === 'bad_index' && headCode([headOf(CAT)]) === 'bad_index' && codeOf(() => parseIndexHead(Buffer.from('{"schema":1'))) === 'bad_index'
    && codeOf(() => parseIndexHead(Buffer.from([0x7b, 0xff, 0x7d]))) === 'bad_index');
  const window = [
    headCode(headOf(CAT, { expires: G })), headCode(headOf(CAT, { expires: at(G, -1000) })), headCode(headOf(CAT, { expires: at(G, MAX_INDEX_LIFETIME_MS + 1000) })),
    headCode(headOf(CAT, { expires: at(G, 7_776_000_000) })), headCode(headOf(CAT, { expires: at(G, 1000) })),
  ];
  check('IX-head-expiry-window', J(window) === J(['bad_index', 'bad_index', 'bad_index', 'none', 'none']) && at(G, 7_776_000_000) === '2027-01-21T12:00:00Z', J(window));
  const times = ['2026-10-23T12:00:00.000Z', '2026-10-23T12:00:00+00:00', '2026-10-23T14:00:00+02:00', '2026-10-23 12:00:00Z', '2026-10-23T12:00Z',
    '2026-02-30T12:00:00Z', '2026-10-23T24:00:00Z', '2026-10-23t12:00:00z', 20261023];
  check('IX-head-time-format', times.every(t => headCode(headOf(CAT, { generated: t as string, expires: E60 })) === 'bad_index')
    && headCode(headOf(CAT, { expires: '2026-12-22T12:00:00.5Z' })) === 'bad_index' && headCode(headOf(CAT, { expires: '2026-12-22T13:00:00+01:00' })) === 'bad_index');
  const s = sha(CAT), base = `catalog/${s}.json`;
  const urls = [`https://plugins.eve-cyno.dev/v2/${base}`, `https://PLUGINS.eve-cyno.dev/v1/${base}`, `https://plugins.eve-cyno.dev:443/v1/${base}`,
    `https://plugins.eve-cyno.dev./v1/${base}`, `https://x@plugins.eve-cyno.dev/v1/${base}`, `https://plugins.eve-cyno.dev/v1/${base}?a=1`, `https://plugins.eve-cyno.dev/v1/${base}#x`,
    `http://plugins.eve-cyno.dev/v1/${base}`, `https://plugins.eve-cyno.dev/v1/catalog/${'0'.repeat(64)}.json`, `https://plugins.eve-cyno.dev/v1/catalog/${s}`,
    `https://plugins.eve-cyno.dev/v1/catalog//${s}.json`, `https://plugins.eve-cyno.dev/v1/x/../${base}`, `https://plugins.eve-cyno.dev/v1/catalog/${s.toUpperCase()}.json`, 7];
  const cu = urls.map(u => headCode(headOf(CAT, { catalog: { url: u, sha256: s, size: CAT.length } })));
  const TP = 'http://127.0.0.1:8080/v1/';
  // The prefix itself must be a canonical http(s) folder URL (the client passes MARKET_URL_PREFIX or the fake server's /v1/).
  const badPrefixes = ['https://plugins.eve-cyno.dev/v1', 'https://PLUGINS.eve-cyno.dev/v1/', 'ftp://plugins.eve-cyno.dev/v1/', 'https://x@plugins.eve-cyno.dev/v1/', 'v1/'];
  check('IX-head-catalog-url', cu.every(c => c === 'bad_index') && codeOf(() => parseIndexHead(bytesOf(headOf(CAT, { prefix: TP })), TP)) === 'none'
    && codeOf(() => parseIndexHead(bytesOf(headOf(CAT, { prefix: TP })))) === 'bad_index'
    && badPrefixes.every(bp => codeOf(() => parseIndexHead(bytesOf(headOf(CAT, { prefix: bp })), bp)) === 'bad_index'), J(cu));
  const shas = [s.toUpperCase(), s.slice(1), `${s.slice(1)}g`, '', 42];
  check('IX-head-sha-shape', shas.every(x => headCode(headOf(CAT, { catalog: { url: `${P}catalog/${String(x)}.json`, sha256: x, size: CAT.length } })) === 'bad_index'));

  // too_large: the head over 16 KiB (exactly 16 KiB passes), its signature over 16 KiB, a catalog declared over 4 MiB.
  const pad = (n: number) => { const x = bytesOf(headOf(CAT, { extra: { pad: '' } })); return bytesOf(headOf(CAT, { extra: { pad: 'x'.repeat(n - x.length) } })); };
  const at16 = pad(MAX_HEAD_BYTES), over16 = pad(MAX_HEAD_BYTES + 1);
  const big = verifyIndexHead(over16, INDEX.sign(over16, COMMENT(G)), INDEX_KEYS), exact = verifyIndexHead(at16, INDEX.sign(at16, COMMENT(G)), INDEX_KEYS);
  const longSig = INDEX.sign(b, COMMENT(G)) + '\n'.repeat(MAX_INDEX_SIG_BYTES); // blank lines after a signature: minisign accepts them, the cap does not
  const ls = verifyIndexHead(b, longSig, INDEX_KEYS);
  check('IX-head-too-large', at16.length === 16_384 && over16.length === 16_385 && codeOf(() => parseIndexHead(over16)) === 'too_large' && !big.ok && big.reason === 'too_large'
    && exact.ok && !ls.ok && ls.reason === 'too_large', `${J(big)} ${J(exact.ok)} ${J(ls)}`);
  const sizes = [MAX_CATALOG_BYTES + 1, MAX_CATALOG_BYTES, 0, -1, 1.5, '12', null].map(n => headCode(headOf(CAT, { catalog: { url: `${P}${base}`, sha256: s, size: n } })));
  check('IX-head-catalog-size', J(sizes) === J(['too_large', 'none', 'bad_index', 'bad_index', 'bad_index', 'bad_index', 'bad_index'])
    && signedReason(headOf(CAT, { catalog: { url: `${P}${base}`, sha256: s, size: MAX_CATALOG_BYTES + 1 } })) === 'too_large', J(sizes));
  const flagHead = (flags: unknown) => { try { return J(parseIndexHead(bytesOf(headOf(CAT, { flags }))).flags); } catch (e) { return String((e as { code?: unknown }).code); } };
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, i % 2 === 0]));
  const fl = [flagHead({ x: true }), flagHead({ 'safe-mode': false, a1: true }), flagHead(many(32)), flagHead({ x: 1 }), flagHead({ X: true }), flagHead({ a_b: true }), flagHead({ '1a': true }),
    flagHead({ ['a'.repeat(33)]: true }), flagHead(many(33)), flagHead([]), flagHead(null), flagHead('x')];
  const protoOf = (flags: unknown) => { try { return Object.getPrototypeOf(parseIndexHead(bytesOf(headOf(CAT, { flags }))).flags); } catch { return 'threw'; } };
  check('IX-flags', fl[0] === J({ x: true }) && fl[1] === J({ 'safe-mode': false, a1: true }) && fl[2] === J(many(32)) && fl.slice(3).every(c => c === 'bad_index')
    && flagHead(undefined) === '{}' && protoOf({ constructor: true }) === null && protoOf(undefined) === null, J(fl));
  // The order: the size cap before the signature, the signature before the parser, the parser before the comment.
  const broken = bytesOf(headOf(CAT, { extra: { schema: 2 } }));
  const o1 = verifyIndexHead(broken, RELEASE.sign(broken, COMMENT(G)), INDEX_KEYS); // a malformed head under a foreign signature: the signature fails first
  const o2 = verifyIndexHead(over16, RELEASE.sign(over16, COMMENT(G)), INDEX_KEYS); // too large and foreign: the size cap first
  const o3 = verifyIndexHead(broken, INDEX.sign(broken, COMMENT('2026-01-01T00:00:00Z')), INDEX_KEYS); // malformed, signed, wrong comment: the parser first
  const o4 = verifyIndexHead(b, 'not a signature', INDEX_KEYS);
  check('IX-head-order', !o1.ok && o1.reason === 'verify_failed' && !o2.ok && o2.reason === 'too_large' && !o3.ok && o3.reason === 'bad_index' && !o4.ok && o4.reason === 'verify_failed',
    J([o1, o2, o3, o4]));
}

// ---- the catalog -----------------------------------------------------------------------------------------------------------------------
function catalogChecks(): void {
  let c: Catalog | null = null;
  try { c = parseCatalog(CAT, HEAD); } catch (e) { check('IX-catalog-ok', false, String((e as Error).message)); }
  if (c) {
    const [p, t] = c.plugins;
    const want = pluginListing() as { versions: Obj[] } & Obj;
    check('IX-catalog-ok', c.schema === 1 && c.generated === G && c.dropped === 0 && c.shotsDropped === 0 && J(ids(c)) === J(['dev.example.intel', 'dev.example.themes'])
      && p.type === 'plugin' && J(p.versions.map(v => v.version)) === J(['1.10.0', '1.2.0', '1.0.0']) && p.name === want.name && p.author === want.author && p.firstParty === false
      && p.summary === want.summary && p.description === want.description && J(p.categories) === J(['intel', 'tools']) && p.source === want.source
      && J(p.versions[2]) === J({ ...want.versions[0], permissions: { ...PERMS, storage: { quotaMB: 5 } } })
      && t.type === 'theme' && t.firstParty === false && t.source === null && J(t.versions) === J([{ version: '2.0.0', released: '2026-10-10', changes: '', archive: arch('dev.example.themes-2.0.0.zip') }])
      && J(c.revoked) === J(REVOKED) && J(Object.keys(c)) === J(['schema', 'generated', 'plugins', 'revoked', 'dropped', 'shotsDropped'])
      && J(Object.keys(p)) === J(['id', 'type', 'name', 'author', 'firstParty', 'summary', 'description', 'categories', 'source', 'versions']), J(c).slice(0, 600));
  }
  // The size and the SHA-256 are checked against the head before one byte is parsed: a flipped first byte (which also makes it no JSON)
  // fails on the hash, not on the JSON; so does one byte more; over 4 MiB is too_large.
  const flipped = Buffer.from(CAT); flipped[0] ^= 0x20;
  const longer = Buffer.concat([CAT, Buffer.from(' ')]);
  const huge = Buffer.alloc(MAX_CATALOG_BYTES + 1, 0x20);
  check('IX-catalog-hash-mismatch', codeOf(() => parseCatalog(flipped, HEAD)) === 'bad_index' && /does not match the head/.test(errOf(() => parseCatalog(flipped, HEAD)))
    && /does not match the head/.test(errOf(() => parseCatalog(longer, HEAD))) && codeOf(() => parseCatalog(huge, HEAD)) === 'too_large'
    && !catalogMatches(flipped, HEAD) && !catalogMatches(longer, HEAD) && catalogMatches(CAT, HEAD) && /not JSON/.test(errOf(() => parseCat(Buffer.from('{"schema":1')))), errOf(() => parseCatalog(flipped, HEAD)));
  // The catalog's `generated` is not later than the head's (a re-signed head names the catalog it signed before): one second later is
  // refused, as is a non-strict stamp; the same time and an older one parse, and the catalog keeps its own time.
  check('IX-catalog-generated-mismatch', catCode(catalogOf({ generated: '2026-10-23T12:00:01Z' })) === 'bad_index' && catCode(catalogOf({ generated: '2026-10-23T12:00:00.000Z' })) === 'bad_index'
    && catCode(catalogOf({ generated: '2026-10-23 11:00:00Z' })) === 'bad_index' && codeOf(() => parseCat(catalogOf({ generated: E60 }), { generated: E60 })) === 'none');
  let older: Catalog | null = null;
  try { older = parseCat(catalogOf({ generated: '2026-08-01T00:00:00Z' })); } catch { /* checked below */ }
  check('IX-catalog-generated-older', older?.generated === '2026-08-01T00:00:00Z' && older.plugins.length === 2 && older.dropped === 0, J(older?.generated));
  check('IX-catalog-structure', [catalogOf({ extra: { schema: 2 } }), catalogOf({ extra: { plugins: {} } }), catalogOf({ extra: { revoked: null } }), [catalogOf()], 'x',
    catalogOf({ plugins: Array.from({ length: 2001 }, (_, i) => themeListing(`dev.example.t${i}`)) }), catalogOf({ revoked: Array.from({ length: 2001 }, () => REVOKED[1]) })].every(x => catCode(x) === 'bad_index')
    && catCode(catalogOf({ plugins: Array.from({ length: 2000 }, (_, i) => themeListing(`dev.example.t${i}`)), revoked: Array.from({ length: 2000 }, () => REVOKED[1]) })) === 'none');
  // Duplicate ids refuse the index: two plugins, a plugin and a theme, and a malformed listing that carries a listed id.
  check('IX-catalog-dup-id', catCode(catalogOf({ plugins: [pluginListing(), pluginListing()] })) === 'bad_index'
    && catCode(catalogOf({ plugins: [pluginListing('dev.example.same'), themeListing('dev.example.same')] })) === 'bad_index'
    && catCode(catalogOf({ plugins: [pluginListing(), pluginListing('dev.example.intel', { name: '' })] })) === 'bad_index');
  // Any malformed revocation refuses the whole index (never dropped: a revocation must not be lost silently).
  const badRevs: unknown[] = [
    { ...REVOKED[0], reason: undefined }, { ...REVOKED[0], reason: 'x'.repeat(201) }, { ...REVOKED[0], reason: 'two\nlines' }, { ...REVOKED[0], reason: '' },
    { ...REVOKED[0], versions: [] }, { ...REVOKED[0], versions: 'all' }, { ...REVOKED[0], versions: ['1.0'] }, { ...REVOKED[0], versions: ['1.0.0', '1.0.0'] }, { ...REVOKED[0], versions: [1] },
    { ...REVOKED[0], date: '2026-13-01' }, { ...REVOKED[0], date: '2026-10-22T00:00:00Z' }, { ...REVOKED[0], id: 'Bad.Id.x' }, { ...REVOKED[0], id: 'eve-cyno.host.x' }, { ...REVOKED[0], id: 7 },
    'dev.example.bad', null, { ...REVOKED[0], versions: [`1.0.0-${'a'.repeat(59)}`] },
  ];
  const rv = badRevs.map(r => catCode(catalogOf({ revoked: [REVOKED[1], r] })));
  check('IX-catalog-revoked-malformed', rv.every(x => x === 'bad_index') && catCode(catalogOf({ revoked: [{ ...REVOKED[0], extra: 1 }] })) === 'none'
    && catCode(catalogOf({ revoked: [{ ...REVOKED[0], versions: [`1.0.0-${'a'.repeat(58)}`] }] })) === 'none', J(rv));
  // One malformed listing is dropped and counted; the rest stay.
  const outside = pluginListing('dev.example.outside', { versions: [pluginVersion('1.0.0', P, { archive: arch('a.zip', 'https://evil.example/v1/') })] });
  const dr = safeCat(catalogOf({ plugins: [pluginListing(), outside, themeListing()] }));
  check('IX-catalog-entry-dropped', dr.dropped === 1 && J(ids(dr)) === J(['dev.example.intel', 'dev.example.themes']) && dr.revoked.length === 2, J([dr.dropped, ids(dr)]));
  // Archive and source URLs are compared in canonical form: case, userinfo, a default port, a trailing dot, a query, a fragment, dot
  // segments (plain or escaped), a backslash, http, a folder, another file type, another folder of the prefix.
  const host = 'plugins.eve-cyno.dev';
  const badArchives = [`https://${host.toUpperCase()}/v1/archives/a.zip`, `https://x@${host}/v1/archives/a.zip`, `https://${host}:443/v1/archives/a.zip`, `https://${host}./v1/archives/a.zip`,
    `https://${host}/v1/archives/a.zip?x=1`, `https://${host}/v1/archives/a.zip#x`, `https://${host}/v1/archives/../archives/a.zip`, `https://${host}/v1/archives/%2e%2e/a.zip`,
    `https://${host}\\v1/archives/a.zip`, `http://${host}/v1/archives/a.zip`, `https://${host}/v1/archives/sub/a.zip`, `https://${host}/v1/archives/a.tar`, `https://${host}/v1/archives/A.zip`,
    `https://${host}/v1/catalog/a.zip`, `https://${host}/v1/archives/.zip`, `https://${host}/v1/archives/-a.zip`, `https://${host}/v1/archives/${'a'.repeat(122)}.zip`, ` https://${host}/v1/archives/a.zip`];
  const au = badArchives.map(u => safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', { versions: [pluginVersion('1.0.0', P, { archive: { url: u, sha256: 'ab'.repeat(32), size: 1 } })] })] })).dropped);
  const badSources = ['http://github.com/example/intel', 'https://GitHub.com/example/intel', 'https://x:y@github.com/example', 'https://github.com:443/x', 'github.com/example', `https://github.com/${'a'.repeat(290)}`, 7, '',
    'https://github.com/x?', 'https://github.com/x?tab=1', 'https://github.com/x#readme', 'https://1.2.3.4/x', 'https://[::1]/x', 'https://localhost/x', 'https://a.localhost/x', 'https://github.com./x',
    'https://github.com:8443/x', 'https://intranet/x', 'https://git_hub.com/x'];
  const su = badSources.map(u => safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', { source: u })] })).dropped);
  const okNames = safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', { versions: [pluginVersion('1.0.0', P, { archive: arch(`${'a'.repeat(120)}.zip`) }), pluginVersion('1.0.1', P, { archive: arch('0.a-b..zip') })] })] }));
  check('IX-catalog-url-canonical', au.every(n => n === 1) && su.every(n => n === 1) && okNames.dropped === 0, `${J(au)} ${J(su)} ${okNames.dropped}`);
  const ut = safeCat(catalogOf({ plugins: [pluginListing(), { ...themeListing('dev.example.bundle'), type: 'bundle' }] }));
  check('IX-catalog-unknown-type-ignored', ut.dropped === 0 && J(ids(ut)) === J(['dev.example.intel']), J([ut.dropped, ids(ut)]));
  const uc = safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', { categories: ['pvp', 'intel', 'wormholes'] })] }));
  check('IX-catalog-unknown-category-removed', uc.dropped === 0 && J(uc.plugins[0]?.categories) === J(['intel']), J(uc.plugins[0]?.categories));
  // The listing's permissions go through the manifest's own normalisation: requested() of both is the same (a network host in
  // another letter case and with its default port included).
  const raw = { characters: 'all', network: ['https://API.Example.com', 'https://api.example.com:443', 'https://Other.example.org'], esi: ['esi-location.read_location.v1'], logs: ['chatlogs'], hotkeys: true };
  const pn = safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', { versions: [pluginVersion('1.0.0', P, { permissions: raw })] })] }));
  const lp = pn.plugins[0]?.versions[0]?.permissions;
  let viaManifest: ManifestV1 | null = null;
  try { viaManifest = parseManifest({ id: 'dev.example.x', name: 'X', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', permissions: raw }); } catch { /* checked below */ }
  check('IX-catalog-permissions-normalised', !!lp && !!viaManifest && J(requested({ ...viaManifest, permissions: lp })) === J(requested(viaManifest))
    && J(lp.network) === J(['https://api.example.com', 'https://other.example.org']) && J(lp) === J(parsePermissions(raw)) && J(lp) === J(viaManifest.permissions), J(lp));
  const pd = [{ network: ['https://discord.com'] }, { esi: ['esi-location.read_location.v1'] }, { characters: 'all', esi: ['esi-nothing.v1'] }, { bogus: true }, 'all', null]
    .map(p => safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', { versions: [pluginVersion('1.0.0', P, { permissions: p })] })] })).dropped);
  check('IX-catalog-permissions-refused', pd.every(n => n === 1)
    && codeOf(() => parsePermissions({ network: ['https://discord.com'] })) === 'shared_host' && codeOf(() => parsePermissions({ bogus: true })) === 'bad_manifest'
    && codeOf(() => parsePermissions('x')) === 'bad_manifest' && J(parsePermissions({})) === J({ storage: { quotaMB: 5 } }), J(pd));
  // admit: a listing it refuses is dropped and counted; it sees parsed listings (versions ordered); a throw counts as a refusal.
  const seen: Listing[] = [];
  const ad = safeCat(catalogOf(), { admit: l => { seen.push(l); return l.id !== 'dev.example.themes'; } });
  const thrown = safeCat(catalogOf(), { admit: l => { if (l.type === 'plugin') throw new Error('boom'); return true; } });
  check('IX-catalog-admit-hook', ad.dropped === 1 && J(ids(ad)) === J(['dev.example.intel']) && seen.length === 2 && seen[0].versions[0].version === '1.10.0'
    && thrown.dropped === 1 && J(ids(thrown)) === J(['dev.example.themes']), J([ad.dropped, ids(ad), thrown.dropped]));
  // Per-field caps and rules of a listing (each one drops that listing only).
  const variants: Obj[] = [
    { id: 'Dev.Example.X' }, { id: 'dev.example' }, { id: 'eve-cyno.host.x' }, { type: undefined }, { type: 7 }, { name: 'x'.repeat(61) }, { name: ' Intel' }, { name: 'In‮tel' }, { name: '' },
    { author: undefined }, { author: 'a'.repeat(61) }, { firstParty: 'yes' }, { summary: 's'.repeat(121) }, { summary: 'two\nlines' }, { description: 'd'.repeat(4001) }, { description: 'a\rb' },
    { description: 'a\u0007b' }, { categories: ['intel', 'industry', 'fleet', 'fitting', 'tools'] }, { categories: ['intel', 'intel'] }, { categories: [1] }, { categories: 'intel' },
    { source: undefined }, { versions: [] }, { versions: Array.from({ length: 51 }, (_, i) => pluginVersion(`1.0.${i}`)) }, { versions: [pluginVersion('1.0.0'), pluginVersion('1.0.0')] },
    { versions: [pluginVersion('1.0')] }, { versions: [pluginVersion('1.0.0', P, { released: '2026-10-01T00:00:00Z' })] }, { versions: [pluginVersion('1.0.0', P, { released: '2026-02-30' })] },
    { versions: [pluginVersion('1.0.0', P, { changes: 'c'.repeat(2001) })] }, { versions: [pluginVersion('1.0.0', P, { engines: 'not a range' })] }, { versions: [pluginVersion('1.0.0', P, { engines: undefined })] },
    { versions: [pluginVersion('1.0.0', P, { permissions: undefined })] }, { versions: [pluginVersion('1.0.0', P, { archive: { ...arch('a.zip'), size: MAX_ARCHIVE_BYTES + 1 } })] },
    { versions: [pluginVersion('1.0.0', P, { archive: { ...arch('a.zip'), size: 0 } })] }, { versions: [pluginVersion('1.0.0', P, { archive: { ...arch('a.zip'), sha256: 'AB'.repeat(32) } })] },
    { versions: [pluginVersion('1.0.0', P, { archive: undefined })] },
    { versions: [pluginVersion(`1.0.0-${'a'.repeat(59)}`)] }, { versions: [pluginVersion('1.0.0', P, { engines: `>=1.0.0-${'a'.repeat(57)}` })] }, // 65 characters: over MAX_VERSION, MAX_RANGE
  ];
  const vd = variants.map(v => safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', v), themeListing()] })).dropped);
  const keep = [{ name: 'Intel 📡 Board' }, { categories: [] }, { description: '' }, { description: `${'d'.repeat(3999)}é` }, { firstParty: true }, { summary: 'Zażółć gęślą jaźń' },
    { versions: Array.from({ length: 50 }, (_, i) => pluginVersion(`1.0.${i}`)) }, { versions: [pluginVersion('1.0.0', P, { archive: { ...arch('a.zip'), size: MAX_ARCHIVE_BYTES } })] },
    { versions: [pluginVersion('2.0.0-beta.1', P, { changes: 'c'.repeat(2000) })] },
    { versions: [pluginVersion(`1.0.0-${'a'.repeat(58)}`)] }, { versions: [pluginVersion('1.0.0', P, { engines: `>=1.0.0-${'a'.repeat(56)}` })] }] // 64 characters: at the caps
    .map(v => safeCat(catalogOf({ plugins: [pluginListing('dev.example.x', v)] })).dropped);
  check('IX-catalog-listing-rules', vd.every(n => n === 1) && keep.every(n => n === 0) && listingProblem(pluginListing()) === null
    && typeof listingProblem(outside) === 'string' && /archive/.test(listingProblem(outside) ?? ''), `${J(vd)} ${J(keep)} ${listingProblem(outside)}`);
  // Two versions equal once lowercased drop the listing, also when a third version sorts between them (ASCII order: rc.1, beta, RC.1) and when
  // only the build metadata differs; distinct prereleases of one case still parse.
  const caseOf = (vs: string[]) => {
    const l = pluginListing('dev.example.x', { versions: vs.map((v, i) => pluginVersion(v, P, { archive: arch(`v${i}.zip`) })) }); // archive names free of case and `+`
    return { dropped: safeCat(catalogOf({ plugins: [l, themeListing()] })).dropped, problem: listingProblem(l, P) };
  };
  const cv = { between: caseOf(['1.0.0-RC.1', '1.0.0-beta', '1.0.0-rc.1']), build: caseOf(['1.0.0-RC.1+a', '1.0.0-rc.1+b']), distinct: caseOf(['1.0.0-rc.1', '1.0.0-rc.2']) };
  const byCase = (r: { dropped: number; problem: string | null }) => r.dropped === 1 && r.problem === 'versions: a version is listed twice (letter case)';
  check('IX-catalog-version-case', byCase(cv.between) && byCase(cv.build) && cv.distinct.dropped === 0 && cv.distinct.problem === null, J(cv));
  // A synthetic 4 MiB catalog (2000 listings, three versions each, some non-ASCII text) parses in under a second.
  const many = (rep: number) => bytesOf(catalogOf({ plugins: Array.from({ length: 2000 }, (_, i) => pluginListing(`dev.example.p${i}`, {
    name: i % 5 === 0 ? `Wtyczka ${i} ✨` : `Plugin ${i}`,
    description: `${i % 7 === 0 ? 'Opis wtyczki: zażółć gęślą jaźń. ' : ''}${'Lorem ipsum dolor sit amet. '.repeat(rep)}\nSecond paragraph ${i}.`,
    versions: ['1.0.0', '1.1.0', '1.2.0'].map(v => pluginVersion(v, P, { archive: arch(`dev.example.p${i}-${v}.zip`) })),
  })) }));
  const unit = (many(1).length - many(0).length) / 1; // bytes one more repeat of the description adds over the whole catalog
  const bigCat = many(Math.floor((MAX_CATALOG_BYTES - 40_000 - many(0).length) / unit));
  const bigHead: IndexHead = { schema: 1, generated: G, expires: E60, catalog: { url: `${P}catalog/${sha(bigCat)}.json`, sha256: sha(bigCat), size: bigCat.length }, flags: {} };
  const t0 = process.hrtime.bigint();
  let parsed: Catalog | null = null;
  try { parsed = parseCatalog(bigCat, bigHead); } catch (e) { console.log(`INFO 4 MiB catalog: ${String((e as Error).message)}`); }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  check('IX-catalog-4mib', bigCat.length > 4_000_000 && bigCat.length <= MAX_CATALOG_BYTES && parsed !== null && parsed.dropped === 0 && parsed.plugins.length === 2000 && ms < 1000,
    `${bigCat.length} bytes, ${ms.toFixed(0)} ms, dropped ${parsed?.dropped}`);
}

// ---- screenshots ----------------------------------------------------------------------------------------
const SA = 'a1'.repeat(32), SB = 'b2'.repeat(32), SC = 'c3'.repeat(32), SD = 'd4'.repeat(32), SE = 'e5'.repeat(32), SF = 'f6'.repeat(32);
/** One catalog screenshot item; its URL names its own sha256 unless `over` says otherwise. */
const shotOf = (s = SA, ext = 'webp', over: Obj = {}, prefix = P): Obj => ({ url: `${prefix}shots/${s}.${ext}`, sha256: s, size: 50_000, width: 1280, height: 800, caption: 'The intel board', ...over });
/** A catalog of one plugin listing whose versions carry `shots` (undefined: no key) and a theme listing; what the parser made of it. */
function withShots(shots: unknown, o: { second?: unknown; theme?: boolean } = {}) {
  const v = (version: string, sh: unknown) => pluginVersion(version, P, sh === undefined ? {} : { screenshots: sh });
  const listing = o.theme
    ? themeListing('dev.example.x', { versions: [{ ...(themeListing() as { versions: Obj[] }).versions[0], ...(shots === undefined ? {} : { screenshots: shots }) }] })
    : pluginListing('dev.example.x', { versions: [v('1.0.0', shots), ...(o.second === undefined ? [] : [v('1.1.0', o.second)])] });
  const c = safeCat(catalogOf({ plugins: [listing, themeListing()] }));
  const l = c.plugins.find(x => x.id === 'dev.example.x');
  const v1 = l?.versions.find(x => x.version === (o.theme ? '2.0.0' : '1.0.0'));
  return { dropped: c.dropped, shotsDropped: c.shotsDropped, kept: l !== undefined, has: v1 !== undefined && Object.hasOwn(v1, 'screenshots'), shots: v1?.screenshots,
    second: l?.versions.find(x => x.version === '1.1.0')?.screenshots, problem: shotsProblem(v('1.0.0', shots), P) };
}
/** True when a version's shots are refused alone: the listing kept, its shots absent, one shot drop counted, no listing dropped. */
const shotsRefused = (r: ReturnType<typeof withShots>) => r.kept && !r.has && r.shotsDropped === 1 && r.dropped === 0 && r.problem !== null;
const shotsKept = (r: ReturnType<typeof withShots>) => r.kept && r.has && r.shotsDropped === 0 && r.dropped === 0 && r.problem === null;

function shotChecks(): void {
  check('IX-shot-constants', SHOT_MAX === 5 && SHOT_MAX_BYTES === 1_048_576 && SHOT_MIN_SIDE === 320 && SHOT_MAX_SIDE === 2560 && SHOT_MAX_PIXELS === 4_194_304
    && SHOT_PATH_RE.source === '^(shots\\/)?[a-z0-9][a-z0-9-]{0,60}\\.(png|webp)$' && SHOT_PATH_RE.flags === ''
    && SHOT_NAME_RE.source === '^[0-9a-f]{64}\\.(png|webp)$' && SHOT_NAME_RE.flags === '', `${SHOT_PATH_RE} ${SHOT_NAME_RE}`);
  // The entry's `path`, relative to the folder of the archive URL.
  const refusedPaths: unknown[] = ['../a.png', 'shots/../a.png', '/a.png', 'https://x/a.png', 'Shots/a.png', 'a.PNG', 'a.png?x', '%2e%2e/a.png', 'shots/sub/a.png',
    `${'a'.repeat(62)}.png`, '.png', 'shots/.png', '', 'a.jpg', 'a.png ', ' a.png', 'a.png\n', '-a.png', 'a.png#x', 'a:b.png', 'shots\\a.png', './a.png', 'a.avif', 7, null];
  const acceptedPaths = ['a.png', 'shots/a-1.webp', `${'a'.repeat(61)}.png`, `shots/${'0'.repeat(61)}.webp`, '0-.png'];
  check('IX-shot-path', refusedPaths.every(x => !shotPathOk(x)) && acceptedPaths.every(x => shotPathOk(x)),
    J({ wrongly: refusedPaths.filter(x => shotPathOk(x)), refused: acceptedPaths.filter(x => !shotPathOk(x)) }));
  const urlOf = (a: string, p: string) => { try { return shotUrlOf(a, p); } catch { return 'threw'; } };
  const DL = 'https://downloads.eve-cyno.dev/plugins/dev.example.x/1.0.0/dev.example.x-1.0.0.zip', GH = 'https://github.com/example/x/releases/download/v1.0.0/x-1.0.0.zip';
  check('IX-shot-url-of', urlOf(DL, 'shots/a-1.webp') === 'https://downloads.eve-cyno.dev/plugins/dev.example.x/1.0.0/shots/a-1.webp'
    && urlOf(GH, 'a.png') === 'https://github.com/example/x/releases/download/v1.0.0/a.png'
    && ['../a.png', '/a.png', 'https://x/a.png', '%2e%2e/a.png'].every(p => urlOf(DL, p) === 'threw'), J([urlOf(DL, 'shots/a-1.webp'), urlOf(GH, 'a.png'), urlOf(DL, '../a.png')]));

  // A valid version keeps every item with exactly the six fields, in order; an unknown key of an item is ignored.
  const five = [shotOf(SA), shotOf(SB, 'png'), shotOf(SC, 'webp', { caption: 'Zażółć gęślą jaźń 📡' }), shotOf(SD), shotOf(SE, 'webp', { future: { a: 1 } })];
  const ok = withShots(five);
  const want = five.map(x => { const { future: _f, ...rest } = x as Obj & { future?: unknown }; return rest; });
  check('IX-shot-valid', shotsKept(ok) && J(ok.shots) === J(want) && (ok.shots ?? []).every(x => J(Object.keys(x)) === J(['url', 'sha256', 'size', 'width', 'height', 'caption'])), J(ok));
  const absent = withShots(undefined);
  check('IX-shot-absent', absent.kept && !absent.has && absent.shotsDropped === 0 && absent.dropped === 0 && absent.problem === null, J(absent));
  // Count: 1..5; an empty array is an error (omit the key instead); not an array.
  const counts = { zero: withShots([]), one: withShots([shotOf()]), six: withShots([...five, shotOf(SF)]), obj: withShots({ 0: shotOf() }), nul: withShots(null), str: withShots('a.png') };
  check('IX-shot-count', shotsRefused(counts.zero) && shotsKept(counts.one) && shotsRefused(counts.six) && shotsRefused(counts.obj) && shotsRefused(counts.nul) && shotsRefused(counts.str)
    && counts.zero.problem === 'screenshots' && counts.six.problem === 'screenshots', J(counts));
  // The catalog URL: `${prefix}shots/<sha256>.<png|webp>`, canonical, its hex equal to the item's sha256.
  const badUrls = [`https://evil.example/v1/shots/${SA}.webp`, `${P}archives/${SA}.webp`, `${P}shots/${SB}.webp`, `${P}shots/${SA.toUpperCase()}.webp`, `${P}shots/${SA}.avif`,
    `${P}shots/${SA}.WEBP`, `${P}shots/${SA}`, `${P}shots/sub/${SA}.webp`, `${P}shots/../shots/${SA}.webp`, `${P}shots/%2e%2e/${SA}.webp`, `${P}shots/${SA}.webp?x=1`, `${P}shots/${SA}.webp#x`,
    `http://plugins.eve-cyno.dev/v1/shots/${SA}.webp`, `https://PLUGINS.eve-cyno.dev/v1/shots/${SA}.webp`, `https://plugins.eve-cyno.dev:443/v1/shots/${SA}.webp`, ` ${P}shots/${SA}.webp`, 7];
  const bu = badUrls.map(u => withShots([shotOf(SA, 'webp', { url: u })]));
  check('IX-shot-catalog-url', bu.every(shotsRefused) && bu.every(r => r.problem === 'screenshots[0].url') && shotsKept(withShots([shotOf(SA, 'png')])),
    J(bu.map(r => [r.kept, r.has, r.shotsDropped, r.problem])));
  const shaBad = [SA.toUpperCase(), SA.slice(1), '', 7].map(x => withShots([shotOf(SA, 'webp', { sha256: x })]));
  check('IX-shot-sha-shape', shaBad.every(shotsRefused) && shaBad.every(r => /^screenshots\[0\]\.(sha256|url)$/.test(r.problem ?? '')), J(shaBad.map(r => r.problem)));
  // Each limit at the edge and one past it.
  const lim = (over: Obj) => withShots([shotOf(SA, 'webp', over)]);
  const edges = [{ size: 1 }, { size: SHOT_MAX_BYTES }, { width: 320, height: 320 }, { width: 2560, height: 320 }, { width: 320, height: 2560 }, { width: 2048, height: 2048 },
    { width: 2560, height: 1638 }, { caption: 'c'.repeat(120) }, { caption: `${'ż'.repeat(119)}é` }, { caption: 'A' }];
  const past = [{ size: 0 }, { size: SHOT_MAX_BYTES + 1 }, { width: 319 }, { height: 319 }, { width: 2561, height: 320 }, { width: 320, height: 2561 }, { width: 2048, height: 2049 },
    { width: 2560, height: 1639 }, { caption: 'c'.repeat(121) }, { caption: `${'ż'.repeat(120)}é` }, { caption: '' }, { caption: ' lead' }, { caption: 'two\nlines' }, { caption: undefined },
    { size: 1.5 }, { size: '50000' }, { width: 1280.5 }, { height: '800' }, { width: -1280 }, { size: -1 }];
  const e = edges.map(lim), pa = past.map(lim);
  check('IX-shot-limits', e.every(shotsKept) && pa.every(shotsRefused), J({ edges: e.map(r => r.problem), past: pa.map(r => r.problem) }));
  check('IX-shot-problem-field', lim({ size: 0 }).problem === 'screenshots[0].size' && lim({ width: 319 }).problem === 'screenshots[0].width' && lim({ height: 2561 }).problem === 'screenshots[0].height'
    && lim({ width: 2048, height: 2049 }).problem === 'screenshots[0].pixels' && lim({ caption: '' }).problem === 'screenshots[0].caption'
    && withShots([shotOf(SA), shotOf(SB, 'webp', { width: 1 })]).problem === 'screenshots[1].width' && withShots([shotOf(SA), 'x']).problem === 'screenshots[1]'
    && shotsProblem(pluginVersion('1.0.0'), P) === null && shotsProblem(pluginVersion('1.0.0', P, { screenshots: [shotOf()] })) === null,
    J([lim({ size: 0 }).problem, lim({ width: 2048, height: 2049 }).problem, withShots([shotOf(SA), 'x']).problem]));
  // Two items of one version may not share a sha256; the same sha256 in two versions of one listing is legal.
  const dup = withShots([shotOf(SA), shotOf(SB), shotOf(SA, 'png')]);
  const across = withShots([shotOf(SA)], { second: [shotOf(SA)] });
  check('IX-shot-dup-sha', shotsRefused(dup) && dup.problem === 'screenshots[2].sha256' && shotsKept(across) && J(across.second) === J([shotOf(SA)]), J({ dup, across }));
  // A bad field drops only that version's shots: the other version keeps its own.
  const oneBad = withShots([], { second: [shotOf(SB)] });
  check('IX-shot-per-version', shotsRefused(oneBad) && J(oneBad.second) === J([shotOf(SB)]), J(oneBad));
  // A catalog whose shots use a future shape (an .avif name, 8 items, a 4000 px side, an extra key) keeps the listing without shots.
  const future = withShots(Array.from({ length: 8 }, (_, i) => shotOf(String(i).repeat(64), i === 0 ? 'avif' : 'webp', { width: 4000, height: 2250, animated: true })));
  check('IX-shot-future-shape', shotsRefused(future) && future.shotsDropped === 1, J(future));
  // A theme version may carry shots.
  const theme = withShots([shotOf(SA), shotOf(SB, 'png')], { theme: true });
  const badTheme = withShots([], { theme: true });
  check('IX-shot-theme', theme.kept && theme.has && theme.shotsDropped === 0 && J(theme.shots) === J([shotOf(SA), shotOf(SB, 'png')]) && badTheme.kept && !badTheme.has && badTheme.shotsDropped === 1,
    J({ theme, badTheme }));
  // Shot drops of a listing that is itself dropped are not counted (the listing is, in `dropped`). The listing parses in full (its
  // versions too, so its shots were dropped) and only `admit` refuses it.
  const shotless = () => pluginListing('dev.example.x', { versions: [pluginVersion('1.0.0', P, { screenshots: [] })] });
  const twoOf = () => catalogOf({ plugins: [shotless(), themeListing()] });
  const gone = safeCat(twoOf(), { admit: l => l.id !== 'dev.example.x' });
  check('IX-shot-listing-dropped', gone.dropped === 1 && gone.shotsDropped === 0 && J(ids(gone)) === J(['dev.example.themes']), J([gone.dropped, gone.shotsDropped, ids(gone)]));
  // `tag` (a private source) runs before `admit`: a listing it refuses (null or a throw) is dropped and its shot drops are not counted.
  const tagNull = safeCat(twoOf(), { tag: l => (l.id === 'dev.example.x' ? null : l) });
  check('IX-shot-tag-null', tagNull.dropped === 1 && tagNull.shotsDropped === 0 && J(ids(tagNull)) === J(['dev.example.themes']),
    J([tagNull.dropped, tagNull.shotsDropped, ids(tagNull)]));
  const tagThrow = safeCat(twoOf(), { tag: l => { if (l.id === 'dev.example.x') throw new Error('no'); return l; } });
  check('IX-shot-tag-throw', tagThrow.dropped === 1 && tagThrow.shotsDropped === 0 && J(ids(tagThrow)) === J(['dev.example.themes']),
    J([tagThrow.dropped, tagThrow.shotsDropped, ids(tagThrow)]));
  // What `tag` makes is what `admit` sees and what lands in `plugins`; a kept listing's shot drops count.
  const seenByAdmit: string[] = [];
  const tagged = safeCat(twoOf(), { tag: l => ({ ...l, name: `Tagged ${l.name}` }), admit: l => { seenByAdmit.push(l.name); return true; } });
  check('IX-shot-tag-changed', tagged.dropped === 0 && tagged.shotsDropped === 1 && tagged.plugins.every(l => l.name.startsWith('Tagged '))
    && seenByAdmit.length === 2 && seenByAdmit.every(n => n.startsWith('Tagged ')), J({ names: tagged.plugins.map(l => l.name), seenByAdmit, shots: tagged.shotsDropped }));
}

// ---- optional permissions in a listing --------------------------------------------------------------------------
function optionalChecks(): void {
  const IMG = 'https://images.evetech.net';
  const OPT_PERMS = { ...PERMS, optional: { network: ['https://Images.EveTech.net:443/'], esi: ['esi-skills.read_skills.v1'] } };
  const listing = (permissions: Obj, engines = '^1.17.0') => pluginListing('dev.example.intel', { versions: [pluginVersion('1.0.0', P, { permissions, engines })] });
  const one = (permissions: Obj, engines?: string) => safeCat(catalogOf({ plugins: [listing(permissions, engines)] }));
  const c = one(OPT_PERMS);
  const v = c.plugins[0]?.versions[0];
  const opt = (v?.permissions as Record<string, unknown> | undefined)?.optional;
  const man = (permissions: Obj): ManifestV1 | null => {
    try { return parseManifest({ id: 'dev.example.intel', name: 'Intel Board', author: 'Example Author', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17.0' }, main: 'index.html', permissions }); }
    catch { return null; }
  };
  const withOpt = man(OPT_PERMS), without = man(PERMS), other = man({ ...PERMS, optional: { network: [IMG], esi: ['esi-clones.read_implants.v1'] } });
  const l = c.plugins[0];
  check('MI-opt-listing: a listing version with permissions.optional parses, its origins canonical like the manifest\'s',
    c.dropped === 0 && J(opt) === J({ esi: ['esi-skills.read_skills.v1'], network: [IMG] }), J({ dropped: c.dropped, opt }));
  check('MI-opt-listing: permissionsKey differs when optional differs, and only then',
    withOpt !== null && without !== null && other !== null && v?.permissions !== undefined
      && permissionsKey(withOpt.permissions) === permissionsKey(v.permissions) && permissionsKey(withOpt.permissions) !== permissionsKey(without.permissions)
      && permissionsKey(withOpt.permissions) !== permissionsKey(other.permissions),
    J([withOpt?.permissions, v?.permissions]));
  check('MI-opt-listing: listingDifference says permissions for a manifest whose optional items are not the listing\'s',
    l !== undefined && v !== undefined && withOpt !== null && without !== null && other !== null
      && listingDifference(withOpt, l, v) === null && listingDifference(without, l, v) === 'permissions' && listingDifference(other, l, v) === 'permissions',
    l && v && withOpt && without ? J([listingDifference(withOpt, l, v), listingDifference(without, l, v)]) : 'no listing');
  const low = one(OPT_PERMS, '^1.0.0');
  check('MI-opt-engines: a listing version with optional items and an engines minimum below 1.17.0 is dropped (engines)',
    low.dropped === 1 && low.plugins.length === 0 && /engines/.test(listingProblem(listing(OPT_PERMS, '^1.0.0')) ?? '') && one(PERMS, '^1.0.0').dropped === 0,
    J({ dropped: low.dropped, problem: listingProblem(listing(OPT_PERMS, '^1.0.0')) }));
  check('MI-opt-engines: >=1.17.0 <2 and ~1.17.0 are kept; the key alone (empty) still needs it',
    one(OPT_PERMS, '>=1.17.0 <2.0.0').dropped === 0 && one(OPT_PERMS, '~1.17.0').dropped === 0 && one({ ...PERMS, optional: {} }, '^1.0.0').dropped === 1);
  check('MI-opt-listing: a shared host or an item in both lists drops the listing',
    one({ ...PERMS, optional: { network: ['https://discord.com'] } }).dropped === 1 && one({ ...PERMS, optional: { network: ['https://API.example.com'] } }).dropped === 1);
  // API 1.36.0: `localNetwork` in a listing follows the manifest's rules, the engines minimum included.
  const LAN = { ...PERMS, network: ['http://NAS.example:80/', 'http://192.168.1.20:8080'], localNetwork: true }, LAN_OPT = { ...PERMS, network: LAN.network, optional: { localNetwork: true } };
  const kept = one(LAN, '^1.36.0'), keptOpt = one(LAN_OPT, '^1.36.0');
  const permsOf = (x: typeof kept) => x.plugins[0]?.versions[0]?.permissions as Record<string, unknown> | undefined;
  check('MI-lan-listing: a listing version with localNetwork (required or optional) and ^1.36 is kept, its local origins canonical',
    kept.dropped === 0 && keptOpt.dropped === 0 && J(permsOf(kept)?.network) === J(['http://nas.example', 'http://192.168.1.20:8080']) && permsOf(kept)?.localNetwork === true
      && J(permsOf(keptOpt)?.optional) === J({ localNetwork: true }), J([kept.dropped, keptOpt.dropped, permsOf(kept)]));
  check('MI-lan-engines: the same listing with ^1.35 is dropped (engines), in both places and for false too',
    [LAN, LAN_OPT, { ...PERMS, localNetwork: false }, { ...PERMS, optional: { localNetwork: false } }].every(p => one(p, '^1.35.0').dropped === 1 && /engines/.test(listingProblem(listing(p, '^1.35.0')) ?? ''))
      && one({ ...PERMS, localNetwork: false }, '^1.36.0').dropped === 0, J([LAN, LAN_OPT].map(p => listingProblem(listing(p, '^1.35.0')))));
  check('MI-lan-off: local origins without localNetwork, and a public IP address with it, drop the listing',
    one({ ...PERMS, network: LAN.network }, '^1.36.0').dropped === 1 && one({ ...LAN, network: ['http://8.8.8.8'] }, '^1.36.0').dropped === 1);
  const keys = [LAN, LAN_OPT, { ...PERMS, network: ['https://nas.example'] }].map(p => permissionsKey(permsOf(one(p, '^1.36.0')) as never));
  check('MI-lan-key: permissionsKey tells required, optional and no localNetwork apart', new Set(keys).size === 3, J(keys));
}

// ---- the fake server's /v1/ routes -------------------------------------------------------------------------------------------------------
type Got = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };
const get = (url: string, headers: Record<string, string> = {}) => new Promise<Got>((resolve, reject) => {
  const r = http.get(url, { headers }, res => { const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })); });
  r.on('error', reject);
});
async function fakeServerChecks(): Promise<void> {
  const script = path.resolve(__dirname, '..', 'test', 'fake-release', 'server.mjs');
  const proc = cp.spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    const line = await new Promise<string>((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('fake server did not start')), 10_000);
      proc.stdout!.on('data', (c: Buffer) => { buf += c.toString(); const i = buf.indexOf('\n'); if (i >= 0) { clearTimeout(t); resolve(buf.slice(0, i)); } });
      proc.once('exit', () => { clearTimeout(t); reject(new Error('fake server exited')); });
    });
    const m = /^FAKE_RELEASE (\d+) ([0-9a-f]{32})$/.exec(line.trim());
    if (!m) throw new Error('fake server: bad first line');
    const origin = `http://127.0.0.1:${m[1]}`, token = m[2], prefix = `${origin}/v1/`;
    const ctl = (method: string, p: string, body?: unknown) => new Promise<string>((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const r = http.request({ hostname: '127.0.0.1', port: Number(m[1]), path: p, method, headers: { 'X-Control-Token': token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString()));
      });
      r.on('error', reject); r.end(data);
    });
    const zip = Buffer.concat([Buffer.from('PK\x03\x04'), crypto.randomBytes(2000)]);
    const catalog = catalogOf({ plugins: [pluginListing('dev.example.intel', {}, prefix), themeListing('dev.example.themes', {}, prefix)] });
    const scenario = (o: Obj = {}) => ({ index: { head: { schema: 1, generated: G, expires: E60 }, catalog, etag: '"v1-a"', archives: { 'dev.example.intel-1.2.0.zip': { data: zip.toString('base64') } }, ...o } });
    await ctl('POST', '/__control', scenario());
    await ctl('POST', '/__control/clear');
    const h = await get(`${prefix}index.json`), s = await get(`${prefix}index.json.minisig`);
    const v = verifyIndexHead(h.body, s.body.toString('utf8'), [INDEX.key], prefix);
    const cat = v.ok ? await get(v.head.catalog.url) : null;
    let parsedOk = false;
    try { parsedOk = !!cat && v.ok && parseCatalog(cat.body, v.head, { prefix }).plugins.length === 2; } catch { /* checked below */ }
    const a = await get(`${prefix}archives/dev.example.intel-1.2.0.zip`);
    const n304 = await get(`${prefix}index.json`, { 'If-None-Match': '"v1-a"' }), other = await get(`${prefix}index.json`, { 'If-None-Match': '"v1-b"' });
    const missing = [await get(`${prefix}catalog/${'0'.repeat(64)}.json`), await get(`${prefix}archives/none.zip`)];
    const log = JSON.parse(await ctl('GET', '/__control/log')) as { path: string; ifNoneMatch?: string | null }[];
    await ctl('POST', '/__control', scenario({ signWith: 'release' }));
    const rh = await get(`${prefix}index.json`), rs = await get(`${prefix}index.json.minisig`);
    const rv = verifyIndexHead(rh.body, rs.body.toString('utf8'), [INDEX.key], prefix), rc = verifyIndexHead(rh.body, rs.body.toString('utf8'), [RELEASE.key], prefix);
    await ctl('POST', '/__control', scenario({ catalogMode: 'wrong' }));
    const wh = await get(`${prefix}index.json`), ws = await get(`${prefix}index.json.minisig`);
    const wv = verifyIndexHead(wh.body, ws.body.toString('utf8'), [INDEX.key], prefix);
    const wc = wv.ok ? await get(wv.head.catalog.url) : null;
    await ctl('POST', '/__control', scenario({ headStatus: 404, sigStatus: 503 }));
    const gone = [await get(`${prefix}index.json`), await get(`${prefix}index.json.minisig`)];
    check('FR-v1-routes', h.status === 200 && h.headers.etag === '"v1-a"' && s.status === 200 && v.ok && v.keyId === INDEX.key.keyId && v.head.catalog.url.startsWith(`${prefix}catalog/`)
      && cat?.status === 200 && parsedOk && a.status === 200 && a.body.equals(zip)
      && n304.status === 304 && n304.body.length === 0 && n304.headers.etag === '"v1-a"' && other.status === 200 && other.body.equals(h.body) && missing.every(r => r.status === 404)
      && log.some(r => r.path === '/v1/index.json' && r.ifNoneMatch === '"v1-a"') && log.some(r => r.path === '/v1/index.json' && r.ifNoneMatch === null)
      && !rv.ok && rv.reason === 'verify_failed' && rc.ok
      && wv.ok && wc?.status === 200 && wc.body.length === wv.head.catalog.size && !catalogMatches(wc.body, wv.head) && codeOf(() => parseCatalog(wc.body, wv.head, { prefix })) === 'bad_index'
      && gone[0].status === 404 && gone[1].status === 503,
      J({ h: h.status, v, cat: cat?.status, parsedOk, a: a.status, n304: n304.status, other: other.status, missing: missing.map(r => r.status), rv, rc: rc.ok, wv: wv.ok, gone: gone.map(r => r.status) }));
    // FR-v1-shots: /v1/shots/<name> serves `shots[name]` with its exact bytes; an unknown name is 404 and a traversal name never gives file bytes (the file modes work as for archives).
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(300)]);
    const shotName = `${'a'.repeat(64)}.png`, wrongName = `${'b'.repeat(64)}.png`;
    await ctl('POST', '/__control', scenario({ shots: { [shotName]: { data: png.toString('base64') }, [wrongName]: { data: png.toString('base64'), mode: 'wrong' } } }));
    const sg = await get(`${prefix}shots/${shotName}`), sw = await get(`${prefix}shots/${wrongName}`), sn = await get(`${prefix}shots/${'c'.repeat(64)}.png`);
    const raw = (p: string) => new Promise<Got>((resolve, reject) => { // the path goes on the wire as written (a URL string would be normalised)
      const r = http.get({ hostname: '127.0.0.1', port: Number(m[1]), path: p }, res => { const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })); });
      r.on('error', reject);
    });
    const trav = [await raw('/v1/shots/..%2f..%2fserver.mjs'), await raw('/v1/shots/../index.json'), await raw('/v1/shots/%2e%2e/%2e%2e/server.mjs'), await raw('/v1/shots/')];
    check('FR-v1-shots', sg.status === 200 && sg.body.equals(png) && sw.status === 200 && sw.body.length === png.length && !sw.body.equals(png) && sn.status === 404
      && trav.every(r => (r.status === 404 || r.status === 400) && !r.body.includes('node:http') && !r.body.includes('"schema"')),
      J({ sg: sg.status, same: sg.body.equals(png), sw: sw.status, sn: sn.status, trav: trav.map(r => r.status) }));
  } finally {
    try { proc.stdin!.end(); } catch { /* gone */ }
    proc.kill();
  }
}

async function main(): Promise<void> {
  const group = async (name: string, f: () => void | Promise<void>) => { try { await f(); } catch (e) { check(name, false, `threw ${String((e as Error)?.stack ?? e)}`); } };
  await group('IX-head', headChecks);
  await group('IX-catalog', catalogChecks);
  await group('IX-shot', shotChecks);
  await group('MI-opt', optionalChecks);
  await group('FR-v1-routes', fakeServerChecks);
  suite.end();
  process.exit();
}
void main();
