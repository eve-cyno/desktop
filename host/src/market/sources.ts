// Private plugin sources: the store <userData>/market/sources.json and the rules a source passes before it is kept.
// A source is a group's own plugin index, readable by anyone who knows its URL: a name the user types, an index
// URL and 1 or 2 minisign public keys pinned when it is added (never fetched from the source, no trust on first use). The official index is
// not a source here: it keeps <userData>/market/ as it is, and a plugin whose install record names no source is official.
//
// File: {schema: 1, sources: [{id, name, indexUrl, keys, added}], removed: [{id, removed}]}, written whole and atomically (writeFileAtomic:
// a temporary file, fsync, rename, mode 0600), read once, lazily, every field checked by the same rules an add passes (readJsonDetailed).
// Unknown fields are dropped; the list in memory changes only once a write succeeded.
//  - id: 16 lower hex, random, never one in use or among the removal markers (a reused id would hand old plugins to another source); never
//    shown, never sent.
//  - name: trimmed (as the manifest's displayText does), then the host's one display-text rule displayProblem(name, 40); not one of the
//    host's names (reservedName, which folds homoglyphs through confusables.gen.ts: Cyrillic u reads y); not the same as another source's
//    after foldName, where an l counts as an I as in names.ts (a name with no letter the fold keeps compares by its NFKC form instead).
//  - indexUrl: at most 300 characters, canonical (new URL(u).href === u), https, a plain DNS host (canonicalOrigin: no IP literal, no
//    localhost, no trailing dot, LDH), default port, no userinfo, query or fragment, the path ends in /index.json, not eve-cyno.dev or a
//    name under it, not the official prefix, no two sources with the same prefix (the folder of the index URL). A test build also accepts
//    http://127.0.0.1:<port>/.../index.json, as marketConfig does. Whether the host resolves to public addresses is a check-time rule
//    (fetchBounded `publicOnly`), not the store's.
//  - keys: 1 or 2 base64 key lines, primary first (a pasted .pub file is kept as its key line); none the app pins itself (the product
//    release and index keys, and a test build's test keys), compared by fingerprint (the SHA-256 of the 32 key bytes, the rule of
//    docs/release-checklist.md), never by key id, which is a free label.
//  - removed: at most 32 markers (the oldest dropped), each the id of a source the user removed and when. They only tell "Source removed"
//    from "Source not known" (bindingOf); what rebinds a plugin to a source added again lives in its install record.
//    A removal also prunes the source's cache in <market>/sources/<id>/ (the folder next to this file): the head, its signature, the
//    catalog and an ETag in state.json go; state.json keeps `seen` and `revocations` (what the source revoked still applies to its plugins,
//    and adopt() carries it to the source added again). The first read at a start prunes the same for every marker (a removal of an earlier
//    build, or a prune that failed).
// A damaged file (not JSON, or a field that breaks a rule) is moved aside as sources.json.corrupt-<ms> (renamed, never deleted, kept for
// support) and the list starts empty; onDamaged posts one host notice. The plugins of its sources are the caller's: bindingOf
// answers `unknown` for their source ids, so they are turned off and never uninstalled. A damaged file that
// could not be moved is never written over: every write is `busy` until the next start tries again.
// A file held by another process (Windows) is not an empty one: the list reads as empty, bindingOf answers `busy` (its sources' plugins are
// held off as `source_busy` until it reads: sourceplugins.ts, which tries it again on a timer), every write is `busy`, and the file is read
// again at the next call one second or more later (as in client.ts).
// Log: `MARKET sources_damaged`, `MARKET sources_busy` (once until a read succeeds), `MARKET sources_write_failed <code>`,
// `MARKET source=<id> cache_prune_failed <code>`; never a URL, a name or a path.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';
import type { ReadIO } from '../atomicfile';
import type { LookupAll } from '../ai/localaddr';
import { TEST_INDEX_KEYS, TEST_RELEASE_KEYS } from '../buildinfo';
import type { downloadVerified, fetchBounded, PublicOnly } from '../fetchbounded';
import { canonicalOrigin, displayProblem } from '../manifest';
import { parsePublicKey } from '../minisign';
import type { MinisignKey } from '../minisign';
import { PRODUCT_KEYS } from '../trustkeys';
import { MarketClient, MarketStateFile } from './client';
import type { IndexState } from './client';
import { INDEX_EVERY_MS } from './indexformat';
import type { Listing } from './indexformat';
import { foldName, reservedName } from './names';
import type { RecordSource } from './records';
import type { RevocationDeps } from './revocation';

/** A design limit: each source adds one head request every 4 hours and a cache of up to 4 MiB. */
export const MAX_SOURCES = 8;
export const MAX_REMOVED_MARKERS = 32;
export const MAX_SOURCE_NAME = 40;
export const MAX_INDEX_URL = 300;
/** A primary and a standby, like the product keys. */
export const MAX_SOURCE_KEYS = 2;
/** The one domain that only the official index may use. */
const OFFICIAL_DOMAIN = 'eve-cyno.dev';
const BUSY_RETRY_MS = 1000;
// manifest.ts MAX_MARKS (displayProblem allows two combining marks in a row): the copy names it, SRC-name-copy-map holds it to displayProblem.
const COPY_MAX_MARKS = 2;

export type PrivateSource = { id: string; name: string; indexUrl: string; keys: string[]; added: string };
export type RemovedMarker = { id: string; removed: string };
/** What the Add dialog (or Change key) hands in: untrusted text, checked here. */
export type SourceInput = { name: string; indexUrl: string; keys: readonly string[] };
/** The build's rules: a test build also accepts a loopback index; `officialPrefix` is the official index's folder (marketConfig). */
export type SourceRules = { testBuild: boolean; officialPrefix: string };
export type SourceField = 'name' | 'indexUrl' | 'keys' | 'sources';
export type SourceRefusalCode =
  | 'name_blank' | 'name_too_long' | 'name_invisible' | 'name_marks' | 'name_no_visible' | 'name_reserved' | 'name_taken'
  | 'url_malformed' | 'url_too_long' | 'url_not_https' | 'url_parts' | 'url_bad_host' | 'url_official' | 'url_path' | 'url_not_canonical' | 'url_taken'
  | 'key_bad' | 'key_too_many' | 'key_duplicate' | 'key_product'
  | 'sources_full';
/**
 * One refusal of one field: `count` is the name's length (name_too_long), `other` the name of the source already holding it (the _taken codes),
 * `href` the address in its one canonical form (url_not_canonical: the code computed it, the Add dialog shows it as text).
 */
export type SourceRefusal = { field: SourceField; code: SourceRefusalCode; count?: number; other?: string; href?: string };
/** `refused` (with the refusals), `busy`, `not_found`, `no_id`, or a write's error code. */
export type SourceError = Error & { code: string; refusals?: SourceRefusal[] };
export type SourceCheck = { ok: true; value: { name: string; indexUrl: string; keys: string[] } } | { ok: false; refusals: SourceRefusal[] };

/**
 * displayProblem's four messages at the name's bound, each to its refusal (the design has one line of copy for each). Keyed by the exact
 * message, so a changed message in manifest.ts is a missing key, which SRC-name-copy-map reports.
 */
export const NAME_PROBLEM_REFUSALS: Readonly<Record<string, SourceRefusalCode>> = Object.freeze({
  [`must be 1-${MAX_SOURCE_NAME} characters`]: 'name_too_long',
  'control, format, separator, private-use and invisible characters are not allowed': 'name_invisible',
  'too many combining marks in a row': 'name_marks',
  'must contain a letter, number, symbol or punctuation mark': 'name_no_visible',
});

/**
 * The copy of each refusal, from the design of the sources dialogs (desktop-host-sources.html, snapshot 2026-11-18). `{n}` is the name's length,
 * `{name}` another source's name (refusalText quotes it), `{href}` the canonical address. Two codes have no line of their own on the boards
 * and take the nearest one: url_malformed the address hint; copy changes of 2026-11-18 (divergence.md): url_not_canonical names
 * the address to use, key_duplicate says the two keys are the same.
 */
export const SOURCE_REFUSAL_COPY: Readonly<Record<SourceRefusalCode, string>> = Object.freeze({
  name_blank: 'Type a name.',
  name_too_long: `The name is too long: ${MAX_SOURCE_NAME} characters at most (this one has {n}).`,
  name_invisible: 'Use letters, numbers, symbols or punctuation only. Control, bidirectional, zero-width and other invisible characters are not allowed.',
  name_marks: `No more than ${COPY_MAX_MARKS} combining marks in a row.`,
  name_no_visible: 'The name must contain a letter, number, symbol or punctuation mark.',
  name_reserved: 'That name is too close to a name EVE-Cyno uses. Use the name of the group.',
  name_taken: 'A source called “{name}” already exists.',
  url_malformed: 'Starts with https://, ends in /index.json.',
  url_too_long: `The address is too long: ${MAX_INDEX_URL} characters at most (this one has over ${MAX_INDEX_URL}).`,
  url_not_https: 'Use https://. A plain http:// address is not safe for plugins.',
  url_parts: 'Remove the port, user name, query and fragment. Use https://host/path/index.json.',
  url_bad_host: 'Use a public host name, not an IP address or localhost.',
  url_official: 'EVE-Cyno\'s own address cannot be added as a source.',
  url_path: 'The address must end in /index.json.',
  url_not_canonical: 'Use the address in this form: {href}.',
  url_taken: 'This address is already added as “{name}”.',
  key_bad: 'That is not a complete minisign public key. Paste the whole line.',
  key_too_many: 'Add at most two keys: a primary and a standby.', // MAX_SOURCE_KEYS
  key_duplicate: 'These two keys are the same. Paste a different standby key, or leave it empty.',
  key_product: 'That is an EVE-Cyno key. Paste the key the group published.',
  sources_full: `You can have at most ${MAX_SOURCES} private sources. Each one is checked every ${INDEX_EVERY_MS / 3_600_000} hours. Remove one to add another.`,
});

// A name inside a sentence's quotes: its own quote marks read as closing quotes, so it cannot close the sentence's early.
export const quoted = (name: string): string => name.replace(/["“]/g, '”');
/** The refusal's line of copy, its placeholders filled (a function replacement: a `$` in a name is never a pattern). */
export function refusalText(r: SourceRefusal): string {
  const t = SOURCE_REFUSAL_COPY[r.code] ?? '';
  // One pass: text a placeholder put in (a name that reads "{href}") is never read as a placeholder itself.
  return t.replace(/\{(n|name|href)\}/g, (_m, k: string) => (k === 'n' ? String(r.count ?? '') : k === 'name' ? quoted(r.other ?? '') : r.href ?? ''));
}

/** Why a trial of a source failed other than by a rule of the store: one line each, from the design; Change key has its own `not_verified`. */
export type TrialFailure = 'unreachable' | 'not_verified' | 'private_network' | 'checks_off';
export const SOURCE_FAILURE_COPY: Readonly<Record<TrialFailure, string>> = Object.freeze({
  unreachable: 'Could not reach the source. Check the address and your connection, then try again.',
  not_verified: 'The list is not signed by this key. Nothing was added. Ask the operators for the right key.',
  private_network: 'This address points to a private or local network. EVE-Cyno connects only to public addresses. Nothing was added.',
  checks_off: 'Update checks are off. This applies to every source.',
});
/** Change key's own line for a list that does not verify with the new key. */
export const KEY_CHANGE_NOT_VERIFIED_COPY = 'The list fetched just now is not signed by this key. The old key stays in use.';
/** What a trial found: the plugin listings the verified list carries, or why not. */
export type TrialResult = { ok: true; listings: number } | { ok: false; reason: TrialFailure };

/** The host notice of a damaged sources file (the copy says what is off and what turns it on). */
export const sourcesDamagedNotice = (): { title: string; body: string } => ({
  title: 'Plugin sources could not be read.',
  body: 'Plugins from them stay off until you add their sources again.',
});

export const sourcesFile = (userData: string): string => path.join(userData, 'market', 'sources.json');
/** The prefix every URL of the source's index must start with: the folder of its index URL. */
export const sourcePrefix = (indexUrl: string): string => new URL('./', indexUrl).href;

// ---- the rules ------------------------------------------------------------------------------------------------------------------------

const ID = /^[0-9a-f]{16}$/;
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && AT.test(v) && Number.isFinite(Date.parse(v));
const refusal = (field: SourceField, code: SourceRefusalCode, extra: { count?: number; other?: string } = {}): SourceRefusal => ({ field, code, ...extra });

// l as i (names.ts reads them alike): "VaeI" (capital I) is "Vael" to a reader in most fonts.
const li = (f: string): string => f.replace(/l/g, 'i');
function sameName(a: string, b: string): boolean {
  const fa = li(foldName(a)), fb = li(foldName(b));
  return fa === fb && (fa !== '' || a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase());
}

/** The name as it is kept (trimmed), or its refusal. `others`: the sources it must differ from. */
export function checkSourceName(raw: string, others: readonly PrivateSource[]): { ok: true; name: string } | { ok: false; refusal: SourceRefusal } {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (t === '') return { ok: false, refusal: refusal('name', 'name_blank') };
  const problem = displayProblem(t, MAX_SOURCE_NAME);
  if (problem !== null) {
    // A message this table does not know (displayProblem changed) is still a refusal; SRC-name-copy-map fails for it.
    const code = Object.hasOwn(NAME_PROBLEM_REFUSALS, problem) ? NAME_PROBLEM_REFUSALS[problem] : 'name_invisible';
    return { ok: false, refusal: refusal('name', code, code === 'name_too_long' ? { count: [...t].length } : {}) };
  }
  if (reservedName(t)) return { ok: false, refusal: refusal('name', 'name_reserved') };
  const taken = others.find(o => sameName(o.name, t));
  if (taken) return { ok: false, refusal: refusal('name', 'name_taken', { other: taken.name }) };
  return { ok: true, name: t };
}

/** The index URL as it is kept (the trimmed input, which must be canonical), or its refusal. Order: what the design shows first wins. */
export function checkIndexUrl(raw: string, others: readonly PrivateSource[], rules: SourceRules): { ok: true; indexUrl: string } | { ok: false; refusal: SourceRefusal } {
  const no = (code: SourceRefusalCode, other?: string, href?: string) => ({ ok: false as const, refusal: refusal('indexUrl', code, { ...(other !== undefined ? { other } : {}), ...(href !== undefined ? { href } : {}) }) });
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (s.length > MAX_INDEX_URL) return no('url_too_long');
  let u: URL;
  try { u = new URL(s); } catch { return no('url_malformed'); }
  // The authority as typed: the parser drops an empty user name, an empty port and the default port, which are still not allowed.
  const authority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#\\]*)/.exec(s)?.[1] ?? '';
  const hostPart = authority.slice(authority.lastIndexOf('@') + 1);
  const userinfo = u.username !== '' || u.password !== '' || authority.includes('@');
  const port = u.port !== '' || (!hostPart.startsWith('[') && /:\d*$/.test(hostPart));
  const tail = u.search !== '' || u.hash !== '' || s.includes('?') || s.includes('#');
  if (rules.testBuild && u.protocol === 'http:' && u.hostname === '127.0.0.1') {
    if (userinfo || tail || u.port === '') return no('url_parts'); // the test source on loopback: its port is required
  } else {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return no('url_not_https');
    try { canonicalOrigin(`https://${u.hostname}`); } catch { return no('url_bad_host'); }
    if (u.protocol !== 'https:') return no('url_not_https');
    if (userinfo || port || tail) return no('url_parts');
    if (u.hostname === OFFICIAL_DOMAIN || u.hostname.endsWith(`.${OFFICIAL_DOMAIN}`)) return no('url_official');
  }
  if (!u.pathname.endsWith('/index.json')) return no('url_path');
  // An escaped unreserved character (ALPHA, DIGIT, `-._~`) names the same path as the plain one; the address is refused, the plain form shown. A kept escape is shown in upper case (RFC 3986 6.2.2.1: hex case is insensitive; the parser writes upper case).
  const plain = u.pathname.replace(/%([0-9A-Fa-f]{2})/g, (m, h: string) => { const c = String.fromCharCode(parseInt(h, 16)); return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase(); });
  if (plain !== u.pathname) {
    try { return no('url_not_canonical', undefined, new URL(`${u.origin}${plain}`).href); } catch { return no('url_not_canonical', undefined, u.href); }
  }
  if (u.href !== s) return no('url_not_canonical', undefined, u.href);
  const prefix = sourcePrefix(u.href);
  if (prefix === rules.officialPrefix) return no('url_official');
  const taken = others.find(o => sourcePrefix(o.indexUrl) === prefix);
  if (taken) return no('url_taken', taken.name);
  return { ok: true, indexUrl: u.href };
}

const fingerprintOf = (publicKey: Buffer): string => crypto.createHash('sha256').update(publicKey).digest('hex');
// The key line minisign writes: 'Ed', the key id (little-endian), the 32 key bytes.
const keyLine = (k: MinisignKey): string => Buffer.concat([Buffer.from('Ed', 'latin1'), Buffer.from(k.keyId, 'hex').reverse(), k.publicKey]).toString('base64');
let pinned: ReadonlySet<string> | null = null;
/** The fingerprints of every key the app pins itself: the product release and index keys, and a test build's test keys. */
function pinnedFingerprints(): ReadonlySet<string> {
  return (pinned ??= new Set([...PRODUCT_KEYS.release, ...PRODUCT_KEYS.index, ...TEST_RELEASE_KEYS, ...TEST_INDEX_KEYS].map(l => fingerprintOf(parsePublicKey(l).publicKey))));
}

/** A key line's key id (as minisign prints it) and fingerprint (the SHA-256 of its 32 key bytes, lower hex). Throws coded `bad_params`. */
export function sourceKeyInfo(line: string): { keyId: string; fingerprint: string } {
  const k = parsePublicKey(line);
  return { keyId: k.keyId, fingerprint: fingerprintOf(k.publicKey) };
}
/** The source's pinned keys for the index client (never PRODUCT_KEYS: the store refuses them). */
export const sourceKeysOf = (s: PrivateSource): MinisignKey[] => s.keys.map(parsePublicKey);
/**
 * The binding an install record keeps for a plugin installed from `s` (records.ts): its id and the rebinding data, its index URL
 * and its pinned keys (fingerprint and key id, primary first). Throws coded `bad_params` for a key line that does not parse.
 */
export function recordSourceOf(s: Pick<PrivateSource, 'id' | 'indexUrl' | 'keys'>): RecordSource {
  return { source: s.id, sourceUrl: s.indexUrl, sourceKeys: s.keys.map(l => { const k = sourceKeyInfo(l); return { fingerprint: k.fingerprint, keyId: k.keyId }; }) };
}

/** The keys as they are kept (key lines, primary first; blank entries ignored), or the refusal. */
export function checkSourceKeys(lines: readonly string[]): { ok: true; keys: string[] } | { ok: false; refusal: SourceRefusal } {
  const no = (code: SourceRefusalCode) => ({ ok: false as const, refusal: refusal('keys', code) });
  const given = (Array.isArray(lines) ? lines : []).map(l => (typeof l === 'string' ? l.trim() : '\0')).filter(l => l !== '');
  if (given.length === 0) return no('key_bad');
  if (given.length > MAX_SOURCE_KEYS) return no('key_too_many');
  const keys: string[] = [], seen = new Set<string>();
  for (const text of given) {
    let k: MinisignKey;
    try { k = parsePublicKey(text); } catch { return no('key_bad'); }
    const fp = fingerprintOf(k.publicKey);
    if (pinnedFingerprints().has(fp)) return no('key_product');
    if (seen.has(fp)) return no('key_duplicate');
    seen.add(fp);
    keys.push(keyLine(k));
  }
  return { ok: true, keys };
}

/** Every field's rule at once (the Add dialog shows each field's refusal): the source as it would be kept, or one refusal per failing field. */
export function checkSource(input: SourceInput, others: readonly PrivateSource[], rules: SourceRules): SourceCheck {
  const v: Record<string, unknown> = isObj(input) ? input : {};
  const n = checkSourceName(v.name as string, others), u = checkIndexUrl(v.indexUrl as string, others, rules), k = checkSourceKeys(v.keys as readonly string[]);
  const refusals = [n, u, k].flatMap(r => (r.ok ? [] : [r.refusal]));
  if (!n.ok || !u.ok || !k.ok) return { ok: false, refusals };
  return { ok: true, value: { name: n.name, indexUrl: u.indexUrl, keys: k.keys } };
}

type Parsed = { sources: PrivateSource[]; removed: RemovedMarker[] };
// The whole file, all or nothing: one field that breaks a rule makes the file damaged (set aside), never a source dropped in silence.
function parseSourcesFile(v: unknown, rules: SourceRules): Parsed | null {
  if (!isObj(v) || v.schema !== 1 || !Array.isArray(v.sources) || !Array.isArray(v.removed)) return null;
  if (v.sources.length > MAX_SOURCES || v.removed.length > MAX_REMOVED_MARKERS) return null;
  const sources: PrivateSource[] = [];
  for (const e of v.sources as unknown[]) {
    if (!isObj(e)) return null;
    const { id, name, indexUrl, keys, added } = e;
    if (typeof id !== 'string' || !ID.test(id) || sources.some(s => s.id === id) || !isTime(added)) return null;
    if (typeof name !== 'string' || typeof indexUrl !== 'string' || !Array.isArray(keys) || !keys.every(k => typeof k === 'string')) return null;
    const c = checkSource({ name, indexUrl, keys: keys as string[] }, sources, rules);
    if (!c.ok || c.value.name !== name || c.value.indexUrl !== indexUrl || c.value.keys.join('\n') !== (keys as string[]).join('\n')) return null;
    sources.push({ id, name, indexUrl, keys: c.value.keys, added });
  }
  const removed: RemovedMarker[] = [];
  for (const e of v.removed as unknown[]) {
    if (!isObj(e) || typeof e.id !== 'string' || !ID.test(e.id) || !isTime(e.removed)) return null;
    const id = e.id;
    if (removed.some(m => m.id === id) || sources.some(s => s.id === id)) return null;
    removed.push({ id, removed: e.removed });
  }
  return { sources, removed };
}

// ---- the store ------------------------------------------------------------------------------------------------------------------------

/** What the read found: `missing` (no file: a 0.1.0 profile), `damaged` (set aside at this start), `busy` (held by another process). */
export type SourcesStatus = 'ok' | 'missing' | 'damaged' | 'busy';
/**
 * A plugin's source as the store answers it from the source id in its install record: `official` (no id), `bound` (a source in the list),
 * `removed` (the user removed it: a marker), `unknown` (neither: a damaged file, or an evicted marker), `busy` (the file is held: not known
 * yet; its plugins are held off as `source_busy` until it reads, never uninstalled).
 */
export type SourceBinding = 'official' | 'bound' | 'removed' | 'unknown' | 'busy';
/** Seams (tests): the read (atomicfile's ReadIO), the whole-file write, the id source, the clock. */
export type SourceStoreIO = { read?: ReadIO; write?: (file: string, data: string) => void; randomId?: () => string; now?: () => number };
export type SourceStoreOptions = SourceRules & {
  onDamaged?: (notice: { title: string; body: string }) => void; io?: SourceStoreIO;
  /**
   * The source ids the install records name: a new id is never one of them, so a record bound to an id the store
   * forgot (a damaged file, an evicted marker) is never handed to a new source. Throws coded `busy` while the records are held (wire.ts).
   */
  inUse?: () => readonly string[];
};

type Held = Parsed & { status: 'ok' | 'missing' | 'damaged'; writable: boolean };
const log = (line: string): void => { console.log(line); };
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Za-z_]{1,32}$/.test(c) ? c : 'error'; };
const sourceError = (code: string, refusals?: SourceRefusal[]): SourceError =>
  Object.assign(new Error(`plugin sources: ${code}`), refusals ? { code, refusals } : { code });
const copySource = (s: PrivateSource): PrivateSource => ({ id: s.id, name: s.name, indexUrl: s.indexUrl, keys: [...s.keys], added: s.added });
/** The files of a source's cache that a removal deletes (MarketClient's names); state.json stays. */
const CACHE_FILES = ['index.json', 'index.json.minisig', 'catalog.json'] as const;

/**
 * The cache a removed source's client left in <market>/sources/<id>/: the head, its signature and the catalog are deleted and an ETag
 * leaves state.json, which keeps everything else (`seen`, `revocations`). Nothing is made where there was no folder. Never throws: a file
 * that could not be deleted (or a state.json held by another process) is logged by code and pruned again at the next start.
 */
function pruneSourceCache(market: string, id: string): void {
  const dir = path.join(market, 'sources', id);
  if (!ID.test(id) || !fs.existsSync(dir)) return;
  let failed: string | null = null;
  for (const f of CACHE_FILES) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch (e) { failed ??= codeOf(e); } }
  try {
    const state = new MarketStateFile(path.join(dir, 'state.json'), undefined, id);
    const s = state.read();
    if (s.status === 'busy' || (s.etag !== undefined && !state.patch({ etag: undefined }))) failed ??= 'state';
  } catch (e) { failed ??= codeOf(e); }
  if (failed !== null) log(`MARKET source=${id} cache_prune_failed ${failed}`);
}

export class SourceStore {
  private held: Held | null = null; // null: not read yet, or held by another process at the last try
  private lastTry = -Infinity;
  private busyLogged = false;
  private setAsideNow = false;

  constructor(private readonly file: string, private readonly opts: SourceStoreOptions) {}

  private now(): number { return this.opts.io?.now?.() ?? Date.now(); }

  private load(): Held | null {
    if (this.held) return this.held;
    const now = this.now();
    if (now - this.lastTry < BUSY_RETRY_MS) return null; // a held file is asked again once a second at most (each busy read waits for it)
    this.lastTry = now;
    const out: { v: Parsed | null } = { v: null };
    // readJsonDetailed does not catch its `accept`: a parse that threw would escape the read, so it counts as a damaged file.
    const accept = (v: unknown): boolean => { try { return (out.v = parseSourcesFile(v, this.opts)) !== null; } catch { return false; } };
    const r = readJsonDetailed(this.file, accept, this.opts.io?.read);
    if (r.status === 'busy') {
      if (!this.busyLogged) { this.busyLogged = true; log('MARKET sources_busy'); }
      return null;
    }
    this.busyLogged = false;
    if (r.status === 'quarantined') {
      log('MARKET sources_damaged');
      this.setAsideNow = true;
      // A file that could not be moved is still there: never written over, so it is never lost; the next start tries again.
      this.held = { sources: [], removed: [], status: 'damaged', writable: !fs.existsSync(this.file) };
      this.opts.onDamaged?.(sourcesDamagedNotice()); // once: a store reads its file once
      return this.held;
    }
    if (r.status === 'ok' && out.v) {
      this.held = { ...out.v, status: 'ok', writable: true };
      for (const m of out.v.removed) pruneSourceCache(path.dirname(this.file), m.id); // once a start, every removed source's cache
      return this.held;
    }
    return (this.held = { sources: [], removed: [], status: 'missing', writable: true });
  }

  /** The list to change: never a view of a file that could not be read (a write would replace it). */
  private writable(): Held {
    const h = this.load();
    if (!h || !h.writable) throw sourceError('busy');
    return h;
  }

  private save(sources: PrivateSource[], removed: RemovedMarker[]): void {
    const data = JSON.stringify({ schema: 1, sources: sources.map(copySource), removed: removed.map(m => ({ id: m.id, removed: m.removed })) }, null, 2) + '\n';
    try {
      if (this.opts.io?.write) this.opts.io.write(this.file, data);
      else {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        writeFileAtomic(this.file, data);
      }
    } catch (e) { log(`MARKET sources_write_failed ${codeOf(e)}`); throw e; }
    this.held = { sources, removed, status: 'ok', writable: true };
  }

  private newId(h: Held): string {
    const used = new Set([...h.sources.map(s => s.id), ...h.removed.map(m => m.id), ...(this.opts.inUse?.() ?? [])]); // inUse throws `busy`: nothing is written
    for (let i = 0; i < 64; i++) {
      const id = this.opts.io?.randomId ? this.opts.io.randomId() : crypto.randomBytes(8).toString('hex');
      if (ID.test(id) && !used.has(id)) return id;
    }
    throw sourceError('no_id');
  }

  status(): SourcesStatus { return this.load()?.status ?? 'busy'; }
  /** True when this start found the file damaged and set it aside (the banners). */
  setAside(): boolean { this.load(); return this.setAsideNow; }
  /** Copies, in the order they were added; empty while the file is held. */
  list(): PrivateSource[] { return (this.load()?.sources ?? []).map(copySource); }
  get(id: string): PrivateSource | undefined { const s = this.load()?.sources.find(x => x.id === id); return s ? copySource(s) : undefined; }
  /** The removal markers, oldest first. */
  removed(): RemovedMarker[] { return (this.load()?.removed ?? []).map(m => ({ id: m.id, removed: m.removed })); }

  bindingOf(sourceId: string | undefined): SourceBinding {
    if (sourceId === undefined) return 'official';
    const h = this.load();
    if (!h) return 'busy';
    if (h.sources.some(s => s.id === sourceId)) return 'bound';
    if (h.removed.some(m => m.id === sourceId)) return 'removed';
    return 'unknown';
  }

  /** The Add dialog's (or, with `exceptId`, an edit's) check before anything is fetched or kept. Throws `busy`. */
  check(input: SourceInput, exceptId?: string): SourceCheck {
    const h = this.load();
    if (!h) throw sourceError('busy');
    if (exceptId === undefined && h.sources.length >= MAX_SOURCES) return { ok: false, refusals: [refusal('sources', 'sources_full')] };
    return checkSource(input, h.sources.filter(s => s.id !== exceptId), this.opts);
  }

  /** Keeps a new source (a new random id, never one in use, marked removed or named by an install record). Throws `refused` with the refusals, `busy`, `no_id` or the write's error code. */
  add(input: SourceInput): PrivateSource {
    const h = this.writable();
    if (h.sources.length >= MAX_SOURCES) throw sourceError('refused', [refusal('sources', 'sources_full')]);
    const c = checkSource(input, h.sources, this.opts);
    if (!c.ok) throw sourceError('refused', c.refusals);
    const s: PrivateSource = { id: this.newId(h), name: c.value.name, indexUrl: c.value.indexUrl, keys: c.value.keys, added: new Date(this.now()).toISOString() };
    this.save([...h.sources, s], h.removed);
    return copySource(s);
  }

  /** Change key: the source keeps its id, name, address and plugins. Throws `not_found`, `refused`, `busy` or the write's code. */
  setKeys(id: string, keys: readonly string[]): PrivateSource {
    const h = this.writable();
    const i = h.sources.findIndex(s => s.id === id);
    if (i < 0) throw sourceError('not_found');
    const k = checkSourceKeys(keys);
    if (!k.ok) throw sourceError('refused', [k.refusal]);
    const next = h.sources.map((s, j) => (j === i ? { ...s, keys: k.keys } : s));
    this.save(next, h.removed);
    return copySource(next[i]);
  }

  /**
   * Removes the source and keeps its marker (the oldest dropped past 32); once written, its cache is pruned (head, signature, catalog
   * and ETag; state.json keeps `seen` and `revocations`). Throws `not_found`, `busy` or the write's code.
   */
  remove(id: string): RemovedMarker {
    const h = this.writable();
    if (!h.sources.some(s => s.id === id)) throw sourceError('not_found');
    const m: RemovedMarker = { id, removed: new Date(this.now()).toISOString() };
    this.save(h.sources.filter(s => s.id !== id), [...h.removed.filter(x => x.id !== id), m].slice(-MAX_REMOVED_MARKERS));
    pruneSourceCache(path.dirname(this.file), id);
    return { ...m };
  }
}

// ---- the index clients -----------------------------------------------------------------------------------------------------

/** A listing as MarketSources hands it out: `sourceId` is the private source it came from (absent: the official index, as in an install record). */
export type SourcedListing = Listing & { sourceId?: string };

/**
 * A private source's listing as every consumer sees it. Its client makes it from each listing of each catalog it parses
 * (downloaded or cached), before the listing admission reads it: tagged with its source and never first-party, so the names rule at
 * admission (admit.ts listingAdmit), the installer's names check and its install record (installer.ts preconditions, moveIn), the update
 * records (updates.ts swapIn, applyAtStart, repairAtStart) and the loader's names rule, which reads the record (wire.ts installedPluginRules),
 * all see false. A theme package (or a type of a later format) is null, dropped: theme packages come only from the official index in v1 (a
 * theme install writes no install record, so it could not be bound to a source).
 */
export function privateListing(l: Listing, sourceId: string): SourcedListing | null {
  if (l.type !== 'plugin') return null;
  return { ...l, firstParty: false, sourceId };
}

/** A test build's own private source on http://127.0.0.1:<port> (checkIndexUrl's rule): loopback is never public, so it goes without publicOnly. */
function loopbackSource(testBuild: boolean, indexUrl: string): boolean {
  if (!testBuild) return false;
  try { const u = new URL(indexUrl); return u.protocol === 'http:' && u.hostname === '127.0.0.1'; } catch { return false; }
}

export type MarketSourcesDeps = {
  /** The official index's client as it is (wire.ts appMarketDeps): <userData>/market, the product index keys, INDEX_URL. */
  official: MarketClient;
  /** The private sources, read again at every sync(); a store held by another process changes nothing. */
  store: Pick<SourceStore, 'list' | 'status'>;
  /** <userData>/market: a private source's cache is <dir>/sources/<id>/ (index.json, index.json.minisig, catalog.json, state.json). */
  dir: string;
  /** A test build: a private source on http://127.0.0.1:<port> is fetched over loopback HTTP, without publicOnly. */
  testBuild: boolean;
  /** The official client's own values, shared by every source: the User-Agent, the one "Check for updates" switch, the clock, the timers. */
  userAgent: string; checkOn: () => boolean; now: () => number; later: (fn: () => void, ms: number) => () => void;
  fetch: typeof fetchBounded; download: typeof downloadVerified;
  /** The listing admission (admit.ts listingAdmit); it reads a private listing as privateListing made it. */
  admit?: (l: Listing) => boolean;
  /** The source an installed plugin is bound to: null the official index, a source id, undefined when no index installed it (install records). */
  boundSource(id: string): string | null | undefined;
  /** publicOnly's resolver (tests); absent: the system's. */
  lookup?: LookupAll;
};

type Entry = { source: PrivateSource; client: MarketClient; off: () => void };
// The theme side of a private source's revocations: none (themes come only from the official index).
const NO_THEMES: RevocationDeps['themes'] = Object.freeze({ addedIds: () => [], versionOf: () => null, remove: async () => {} });

/**
 * One MarketClient per source, the official one first. A private source's client has its own cache folder, the source's pinned keys
 * (never PRODUCT_KEYS: the store refuses them), its index URL and, as its prefix, the folder of that URL (so configured() holds, and every URL
 * its head and catalog name must start with it); the official client's User-Agent, switch, clock and 4-hour schedule. Every request of a
 * private source (head, signature, catalog, archives through downloadFor) is made with fetchBounded's `publicOnly`: one lookup per
 * call, every answer public, every hop (redirects included) pinned to the checked addresses. No request carries an ETag and none is kept (
 * a tag the source chose, sent back, would be a stable id of the install). Its log lines read `MARKET source=<id> ...`. Nor is an archive
 * asked for from a catalog held since an earlier check (for privacy): only right after a check of the source verified its list
 * (verifyNow for the user's install and Update; PluginUpdates downloads by itself only on the look that check's `ok` starts).
 * load() verifies every source's cache before any plugin starts (a cached revocation of any source stops its plugin first).
 */
export class MarketSources {
  private entries = new Map<string, Entry>();
  private readonly fns = new Set<(sourceId: string | null, s: IndexState) => void>();
  private loaded = false;
  private started = false;
  private stopped = false;

  constructor(private readonly d: MarketSourcesDeps) {
    d.official.onChange(s => this.tell(null, s));
  }

  private tell(sourceId: string | null, s: IndexState): void {
    for (const fn of [...this.fns]) { try { fn(sourceId, s); } catch { /* a listener must not break the clients */ } }
  }

  private publicOnly(): PublicOnly { return this.d.lookup ? { lookup: this.d.lookup } : {}; }

  private make(s: PrivateSource): MarketClient {
    const loop = loopbackSource(this.d.testBuild, s.indexUrl);
    // Every request of the source (head, signature, catalog; each redirect hop inside fetchBounded) goes publicOnly; a test build's own
    // loopback source goes without (loopback is never public). None carries an ETag: the client is etagless and this drops one anyway.
    const fetch: typeof fetchBounded = loop ? (url, o) => this.d.fetch(url, { ...o, etag: null }) : (url, o) => this.d.fetch(url, { ...o, etag: null, publicOnly: this.publicOnly() });
    return new MarketClient({
      dir: path.join(this.d.dir, 'sources', s.id), keys: sourceKeysOf(s), indexUrl: s.indexUrl, prefix: sourcePrefix(s.indexUrl), allowLoopbackHttp: loop,
      userAgent: this.d.userAgent, fetch, checkOn: this.d.checkOn, now: this.d.now, later: this.d.later, ...(this.d.admit ? { admit: this.d.admit } : {}),
      tag: l => privateListing(l, s.id), logTag: s.id, etagless: true,
    });
  }

  /**
   * The clients follow the store: a new source gets its client (loaded, and started, when this already was); a source whose index URL or keys
   * changed (Change key) gets a new one, so a cache that no longer verifies is dropped at once; a removed source's client is stopped. Nothing
   * changes while the store is held by another process (a held file is not an empty list) or after stop().
   */
  sync(): void {
    if (this.stopped || this.d.store.status() === 'busy') return;
    const list = this.d.store.list();
    const next = new Map<string, Entry>();
    for (const s of list) {
      const e = this.entries.get(s.id);
      if (e && e.source.indexUrl === s.indexUrl && e.source.keys.join('\n') === s.keys.join('\n')) { next.set(s.id, { ...e, source: s }); continue; }
      let client: MarketClient;
      try { client = this.make(s); } catch (x) { log(`MARKET source=${s.id} client_failed ${codeOf(x)}`); continue; }
      const off = client.onChange(st => this.tell(s.id, st));
      next.set(s.id, { source: s, client, off });
    }
    for (const [id, e] of this.entries) if (next.get(id)?.client !== e.client) { e.off(); e.client.stop(); }
    this.entries = next;
    for (const e of next.values()) {
      if (this.loaded) e.client.load(); // once per client
      if (this.started) e.client.start(); // once per client
    }
  }

  /** Every source's cache, verified again (local only, no request), the official one first. Runs once; before any plugin starts. */
  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.d.official.load();
    this.sync();
  }

  /** Each client's first check and its schedule. Nothing for a client that is unconfigured or while the switch is off. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.load();
    this.d.official.start();
    for (const e of this.entries.values()) e.client.start();
  }

  /** Every client's schedule cancelled, a check in flight ended (nothing of it written). */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.d.official.stop();
    for (const e of this.entries.values()) e.client.stop();
  }

  /** The "Check for updates" switch changed (wireUpdateCheck); every client acts on it. */
  checkChanged(): void {
    this.d.official.checkChanged();
    for (const e of this.entries.values()) e.client.checkChanged();
  }

  /** One check now of `sourceId` (null: the official index), or of every source when it is not given. */
  async checkNow(sourceId?: string | null): Promise<void> {
    this.load();
    const clients = sourceId === undefined ? [this.d.official, ...[...this.entries.values()].map(e => e.client)] : [this.client(sourceId)];
    await Promise.all(clients.map(c => c?.checkNow()));
  }

  /**
   * Privacy carry (2026-11-19): one check of the private source `sourceId` now that must verify its list, before the user's install or Update
   * from it asks for an archive (Installer.run, PluginUpdates.userUpdate). A source chooses its archive names and may sign a head per request,
   * so a name from a catalog held since an earlier check can be unique to this install: asked for from another address, it ties that address
   * to the install. True only when this check (or the one in flight it joins) verified a head, so the catalog held is the one just verified;
   * false when update checks are off, after stop(), for a source without a client (or whose client changed meanwhile) and when the check
   * failed. Never throws.
   */
  async verifyNow(sourceId: string): Promise<boolean> {
    const c = this.stopped ? undefined : this.entries.get(sourceId)?.client;
    if (!c || !c.checksOn()) return false;
    try {
      const s = await c.checkNow();
      return !this.stopped && this.entries.get(sourceId)?.client === c && s.phase === 'ok';
    } catch { return false; }
  }

  /** The client of `sourceId` (null: the official one), or undefined for a source not in the store. */
  client(sourceId: string | null): MarketClient | undefined { return sourceId === null ? this.d.official : this.entries.get(sourceId)?.client; }
  /** A copy of the source `sourceId` as its client has it (the keys it verifies with, its index URL), or undefined for one without a client. */
  source(sourceId: string): PrivateSource | undefined {
    const e = this.entries.get(sourceId);
    return e ? copySource(e.source) : undefined;
  }
  /**
   * A trial of an address and keys (the Add dialog's "Check the source", Change key's check): the head, its signature and the catalog
   * are fetched now, every request publicOnly (a test build's loopback source goes over loopback HTTP), and verified with `keys` as an index client
   * does; nothing is kept (a throwaway folder, removed again) and no client of the store is touched, so a new key is never checked against a
   * saved list. The "Check for updates" switch off sends nothing (`checks_off`). A host that answered only non-public addresses is
   * `private_network`; a list that does not verify is `not_verified`; anything else (offline, a broken index, a key that does not parse) is
   * `unreachable`. Never throws.
   */
  async trial(indexUrl: string, keys: readonly string[]): Promise<TrialResult> {
    let on = false;
    try { on = this.d.checkOn() === true; } catch { on = false; }
    if (!on) return { ok: false, reason: 'checks_off' };
    let dir: string | null = null;
    try {
      const parsed = keys.map(parsePublicKey);
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-source-'));
      const loop = loopbackSource(this.d.testBuild, indexUrl);
      let notPublic = false;
      const fetch: typeof fetchBounded = async (url, o) => {
        const r = await this.d.fetch(url, loop ? o : { ...o, publicOnly: this.publicOnly() });
        if (!r.ok && r.error === 'not_public') notPublic = true;
        return r;
      };
      const client = new MarketClient({
        dir, keys: parsed, indexUrl, prefix: sourcePrefix(indexUrl), allowLoopbackHttp: loop, userAgent: this.d.userAgent, fetch,
        checkOn: () => true, now: this.d.now, later: () => () => {}, ...(this.d.admit ? { admit: this.d.admit } : {}), tag: l => privateListing(l, '0000000000000000'),
        logTag: 'trial',
      });
      const st = await client.checkNow();
      client.stop();
      if (st.phase === 'ok' || st.phase === 'stale') return { ok: true, listings: client.catalog()?.plugins.length ?? 0 };
      if (notPublic) return { ok: false, reason: 'private_network' };
      return { ok: false, reason: st.phase === 'error' && st.reason === 'verify_failed' ? 'not_verified' : 'unreachable' };
    } catch { return { ok: false, reason: 'unreachable' }; } finally {
      if (dir !== null) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a temporary folder left behind holds a verified head only */ } }
    }
  }

  /**
   * market/sources/<id>/state.json, the state file of a source's client: its revocation record lives there (revocation.ts), so a
   * source keeps its own record whether or not it has a client now. Throws coded `bad_params` for anything but a source id.
   */
  stateFile(sourceId: string): MarketStateFile {
    if (!ID.test(sourceId)) throw sourceError('bad_params');
    return new MarketStateFile(path.join(this.d.dir, 'sources', sourceId, 'state.json'), undefined, sourceId);
  }
  /** The private sources that have a client, in the store's order. */
  sourceIds(): string[] { return [...this.entries.keys()]; }
  /** The marketplace shows while any source holds a verified catalog. */
  visible(): boolean { return this.d.official.visible() || [...this.entries.values()].some(e => e.client.visible()); }
  /** `fn` hears every state change of every client, with its source (null: the official index). */
  onChange(fn: (sourceId: string | null, s: IndexState) => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn); }; }

  /** Every source's listings, the official index's first, each as its client holds it (frozen): a private one tagged (privateListing). */
  listings(): SourcedListing[] {
    const out: SourcedListing[] = [...(this.d.official.catalog()?.plugins ?? [])];
    for (const e of this.entries.values()) out.push(...(e.client.catalog()?.plugins ?? []));
    return out;
  }

  /**
   * `id_taken`: the listing of `id` in `sourceId` (null: the official index) cannot install or update it, because an installed
   * plugin of that id is bound to another source (one removed included: "Installed from a removed source"). In doubt (the binding could not
   * be read), taken.
   */
  idTaken(id: string, sourceId: string | null): boolean {
    try {
      const bound = this.d.boundSource(id);
      return bound !== undefined && bound !== sourceId;
    } catch { return true; }
  }

  /**
   * The archive download for `sourceId` (null: the official index's, as it is): a private source's goes with publicOnly, a test
   * build's loopback source over loopback HTTP instead. A source not in the store goes publicOnly.
   */
  downloadFor(sourceId: string | null): typeof downloadVerified {
    if (sourceId === null) return this.d.download;
    const e = this.entries.get(sourceId);
    const loop = e !== undefined && loopbackSource(this.d.testBuild, e.source.indexUrl);
    return (url, dest, o) => this.d.download(url, dest, loop ? { ...o, allowLoopbackHttp: true } : { ...o, allowLoopbackHttp: false, publicOnly: this.publicOnly() });
  }

  /**
   * The theme side for a source's revocations (Revocations, wire.ts revocationThemes): the official index's are `themes`; a private source's
   * revocations never touch a theme package, so its side holds none.
   */
  revocationThemes(sourceId: string | null, themes: RevocationDeps['themes']): RevocationDeps['themes'] {
    return sourceId === null ? themes : NO_THEMES;
  }
}
