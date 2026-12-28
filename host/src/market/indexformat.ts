// The marketplace index, format v1: a small signed head that names a content-addressed catalog by URL, size and SHA-256.
// Pure: no Electron, no I/O, no clock (freshness and anti-rollback are the client's, market/client.ts).
// - The head `index.json` (at most 16 KiB) is signed with minisign by an `index` key, with the trusted comment
//   `eve-cyno-index v1 <generated>`. verifyIndexHead checks, in this order: the size caps, the signature (with the keys the caller passes:
//   the index keys, never a release key), the head parser, and that the trusted comment equals indexComment() of the parsed `generated`.
//   Nothing of the head is used before its signature verified.
// - The catalog (at most 4 MiB) is never signed directly: parseCatalog checks its size and SHA-256 against a verified head before it
//   decodes one byte of it.
// - Evolution: unknown keys are ignored at every level, every known field is strict, `schema` must be 1; an incompatible format
//   moves to v2/. Every URL in a head or catalog is compared in its canonical form (`new URL(u).href === u`) and starts with the prefix:
//   MARKET_URL_PREFIX in the product, `<fake origin>/v1/` in a test build.
// - Failure rule: a broken head, a broken catalog structure, a `generated` later than the head's, duplicate ids or ANY malformed
//   revocation refuse the whole index (`bad_index`); one malformed listing is dropped and counted (`dropped`), so one bad entry cannot hide
//   every other plugin or a revocation; an unknown `type` is ignored; an unknown category is removed from its listing.
// - Screenshots: a version may carry 1..SHOT_MAX `screenshots`, each named by its content in the mirror
//   (`${prefix}shots/<sha256>.<png|webp>`). A malformed `screenshots` field drops only that version's shots, never the listing, and is
//   counted (`shotsDropped`): a later widening of a limit then costs an old host the gallery, not the plugin. Publishing stays strict
//   (shotsProblem names the first failing field). Themes may carry shots too.
// - Errors are coded `bad_index` or `too_large`; their messages name a field, never a value from the index.
import * as crypto from 'node:crypto';
import * as semver from 'semver';
import { coded } from '../errors';
import { DEFAULT_STORAGE_MB, HOST_ID_PREFIX, SEMVER, canonicalOrigin, displayProblem, isPluginId, localNetworkEnginesOk, optionalEnginesOk, parsePermissions, writesLocalNetwork, type PermissionsV1 } from '../manifest';
import { verifyMinisign, type MinisignKey } from '../minisign';

export type IndexHead = { schema: 1; generated: string; expires: string; catalog: { url: string; sha256: string; size: number }; flags: Record<string, boolean> };
export type Category = 'intel' | 'industry' | 'fleet' | 'fitting' | 'logistics' | 'tools' | 'themes';
/** One screenshot of a catalog version: its mirror URL (named by `sha256`), the declared size in bytes, the declared pixel size, a caption. */
export type ListingShot = { url: string; sha256: string; size: number; width: number; height: number; caption: string };
export type ListingVersion = { version: string; released: string; changes: string; archive: { url: string; sha256: string; size: number }; engines?: string; permissions?: PermissionsV1;
  screenshots?: ListingShot[] };
/** `versions` newest first. `engines` and `permissions` are set on plugin versions only; `screenshots` on any version that carries valid ones. */
export type Listing = { id: string; type: 'plugin' | 'theme'; name: string; author: string; firstParty: boolean; summary: string; description: string; categories: Category[]; source: string | null; versions: ListingVersion[] };
export type Revocation = { id: string; versions: '*' | string[]; reason: string; date: string };
/** `dropped` counts listings dropped; `shotsDropped` counts versions of kept listings whose `screenshots` field was malformed (removed). */
export type Catalog = { schema: 1; generated: string; plugins: Listing[]; revoked: Revocation[]; dropped: number; shotsDropped: number };
export type HeadCheck = { ok: true; head: IndexHead; keyId: string } | { ok: false; reason: 'verify_failed' | 'bad_index' | 'too_large' };

// ---- constants ("Exact values") -------------------------------------------------------------------------------------------
export const MARKET_URL_PREFIX = 'https://plugins.eve-cyno.dev/v1/';
export const INDEX_URL = MARKET_URL_PREFIX + 'index.json'; // its signature: INDEX_URL + '.minisig'
export const MAX_HEAD_BYTES = 16_384;
export const MAX_INDEX_SIG_BYTES = 16_384;
export const MAX_CATALOG_BYTES = 4_194_304;
export const MAX_ARCHIVE_BYTES = 33_554_432;
/** 90 days: `generated < expires <= generated + MAX_INDEX_LIFETIME_MS`. */
export const MAX_INDEX_LIFETIME_MS = 7_776_000_000;
/** What scripts/index-build.mjs writes. */
export const DEFAULT_INDEX_LIFETIME_DAYS = 60;
export const INDEX_TIMEOUT_MS = 30_000;
export const ARCHIVE_IDLE_MS = 60_000;
export const INDEX_EVERY_MS = 14_400_000;
export const INDEX_RETRY_MS = 600_000;
export const CATEGORIES: readonly Category[] = ['intel', 'industry', 'fleet', 'fitting', 'logistics', 'tools', 'themes'];
// caps.
export const MAX_LISTINGS = 2000;
export const MAX_REVOCATIONS = 2000;
export const MAX_VERSIONS = 50;
export const MAX_CATEGORIES = 4;
export const MAX_FLAGS = 32;
/** The `<name>` of an archive URL, `prefix + 'archives/' + <name>`. */
export const ARCHIVE_NAME_RE = /^[a-z0-9][a-z0-9.-]{0,120}\.zip$/;
// Screenshot limits. The repo's own byte policy (300 KiB) is the plugins repo's, not a host rule.
export const SHOT_MAX = 5;
export const SHOT_MAX_BYTES = 1_048_576;
export const SHOT_MIN_SIDE = 320;
export const SHOT_MAX_SIDE = 2560;
/** width x height: bounds the decoded RGBA at 16 MiB. */
export const SHOT_MAX_PIXELS = 4_194_304;
/** An entry's screenshot `path`, relative to the folder of the version's archive URL: no `..`, `%`, `?`, `#`, `:`, upper case or subfolder. */
export const SHOT_PATH_RE = /^(shots\/)?[a-z0-9][a-z0-9-]{0,60}\.(png|webp)$/;
/** The `<name>` of a catalog screenshot URL, `prefix + 'shots/' + <name>`: the file's SHA-256 and its type. */
export const SHOT_NAME_RE = /^[0-9a-f]{64}\.(png|webp)$/;
const FLAG_KEY = /^[a-z][a-z0-9-]{0,31}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_SOURCE = 300, MAX_RANGE = 64, MAX_VERSION = 64;
const TEXT = { name: 60, author: 60, summary: 120, description: 4000, changes: 2000, reason: 200, shotCaption: 120 } as const;

/** The trusted comment an index head's signature carries. */
export const indexComment = (generated: string): string => `eve-cyno-index v1 ${generated}`;
export const catalogUrl = (prefix: string, sha256: string): string => `${prefix}catalog/${sha256}.json`;

// ---- small rules ------------------------------------------------------------------------------------------------------------------------
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (what: string): never => { throw coded('bad_index', `index: ${what}`); };
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const sha256Of = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');

/** `YYYY-MM-DDTHH:MM:SSZ` naming a real instant: no fraction, no offset, no month 13, no February 30. */
const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
export function isIndexTime(v: unknown): v is string {
  const m = typeof v === 'string' ? STAMP.exec(v) : null;
  if (!m) return false;
  const d = new Date(Date.parse(v as string));
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() + 1 === Number(m[2]) && d.getUTCDate() === Number(m[3])
    && d.getUTCHours() === Number(m[4]) && d.getUTCMinutes() === Number(m[5]) && d.getUTCSeconds() === Number(m[6]);
}
/** `YYYY-MM-DD` naming a real day. */
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
function isDay(v: unknown): v is string {
  const m = typeof v === 'string' ? DAY.exec(v) : null;
  if (!m) return false;
  const d = new Date(Date.parse(`${v as string}T00:00:00Z`));
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() + 1 === Number(m[2]) && d.getUTCDate() === Number(m[3]);
}

/** A URL in its canonical form only (what the URL parser gives back), without credentials, query or fragment. */
function canonical(u: unknown): u is string {
  if (typeof u !== 'string' || u.length > 2048) return false;
  let x: URL;
  try { x = new URL(u); } catch { return false; }
  return x.href === u && !x.username && !x.password && !x.search && !x.hash && !u.includes('?') && !u.includes('#');
}
/** The prefix every URL of the index starts with: a canonical http(s) folder URL (the product's is MARKET_URL_PREFIX). */
function checkPrefix(prefix: unknown): asserts prefix is string {
  if (!canonical(prefix) || !/^https?:$/.test(new URL(prefix).protocol) || !prefix.endsWith('/')) bad('the URL prefix is not a canonical http(s) folder URL');
}
function archiveUrlOk(u: unknown, prefix: string): u is string {
  const base = `${prefix}archives/`;
  return canonical(u) && u.startsWith(base) && ARCHIVE_NAME_RE.test(u.slice(base.length));
}

/** True when `path` is a valid entry screenshot path (SHOT_PATH_RE). */
export const shotPathOk = (path: unknown): path is string => typeof path === 'string' && SHOT_PATH_RE.test(path);
/**
 * The URL an entry's screenshot is fetched from: `path` resolved against the version's archive URL. Throws on a path that is not
 * shotPathOk, so a URL outside the archive's folder is never made. The caller still checks the result as it checks the archive URL.
 */
export function shotUrlOf(archiveUrl: string, path: string): string {
  if (!shotPathOk(path)) throw new TypeError('screenshot path: not a valid path');
  return new URL(path, archiveUrl).href;
}

/** A version's `screenshots` value read strictly: the items (six known fields each, unknown keys ignored), or the first failing field. */
function readShots(v: unknown, prefix: string): ListingShot[] | string {
  if (!Array.isArray(v) || v.length < 1 || v.length > SHOT_MAX) return 'screenshots';
  const base = `${prefix}shots/`;
  const shots: ListingShot[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const at = `screenshots[${i}]`, x: unknown = v[i];
    if (!isObj(x)) return at;
    const { sha256, url, size, width, height, caption } = x;
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return `${at}.sha256`;
    if (!canonical(url) || !url.startsWith(base) || !SHOT_NAME_RE.test(url.slice(base.length)) || url.slice(base.length, base.length + 64) !== sha256) return `${at}.url`;
    if (!isSize(size) || size > SHOT_MAX_BYTES) return `${at}.size`;
    const side = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= SHOT_MIN_SIDE && n <= SHOT_MAX_SIDE;
    if (!side(width)) return `${at}.width`;
    if (!side(height)) return `${at}.height`;
    if (width * height > SHOT_MAX_PIXELS) return `${at}.pixels`;
    if (!displayOk(caption, TEXT.shotCaption)) return `${at}.caption`;
    if (seen.has(sha256)) return `${at}.sha256`;
    seen.add(sha256);
    shots.push({ url, sha256, size, width, height, caption });
  }
  return shots;
}

/**
 * Why a raw catalog version's `screenshots` field is malformed (the first failing field, `screenshots[2].width` say), or null when it is
 * valid or absent. Strict, for the publishing tools: the client drops such a field alone and counts it (`shotsDropped`).
 */
export function shotsProblem(rawVersion: unknown, prefix: string = MARKET_URL_PREFIX): string | null {
  if (!isObj(rawVersion)) return 'not an object';
  if (rawVersion.screenshots === undefined) return null;
  try { const r = readShots(rawVersion.screenshots, prefix); return typeof r === 'string' ? r : null; } catch { return 'screenshots'; }
}

// Display text: one line, trimmed, the manifest's display rule (manifest.ts displayProblem). Printable ASCII takes a fast path that
// gives the same answer (every printable ASCII character but the space is a letter, digit, symbol or punctuation mark).
const ASCII_LINE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
function displayOk(v: unknown, max: number): v is string {
  if (typeof v !== 'string') return false;
  if (ASCII_LINE.test(v)) return v.length <= max;
  return v === v.trim() && displayProblem(v, max) === null;
}
// Long text (description, changes): may be empty; lines split on `\n`, each empty, spaces only, or display text by the same rule; no
// other control character (no `\r`, no tab), at most `max` code points in all.
const ASCII_TEXT = /^[\x20-\x7e\n]*$/;
function longTextOk(v: unknown, max: number): v is string {
  if (typeof v !== 'string') return false;
  if (ASCII_TEXT.test(v)) return v.length <= max;
  if ([...v].length > max) return false;
  return v.split('\n').every(l => l === '' || /^ +$/.test(l) || displayProblem(l, max) === null);
}
/**
 * A listing's `source` link (market.openSource opens it): canonical, `https:`, at most 300 characters, on the default port, and its
 * host a plain DNS name by the manifest's network-origin rules (canonicalOrigin: no IP literal, no localhost, no trailing dot, LDH).
 */
function sourceOk(v: unknown): boolean {
  if (!canonical(v) || v.length > MAX_SOURCE) return false;
  const u = new URL(v);
  if (u.protocol !== 'https:' || u.port !== '') return false;
  try { canonicalOrigin(u.origin); return true; } catch { return false; }
}
/** Listing and revocation ids: the plugin id rule, without the host's reserved prefix (theme packages follow the same rule). */
const isListingId = (v: unknown): v is string => typeof v === 'string' && isPluginId(v) && !v.startsWith(HOST_ID_PREFIX);
const isVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_VERSION && SEMVER.test(v);

function decodeJson(bytes: Buffer, what: string): unknown {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes); } catch { return bad(`${what}: not UTF-8`); }
  try { return JSON.parse(text); } catch { return bad(`${what}: not JSON`); }
}
/** Runs `f`; anything thrown that is not already bad_index or too_large (a RangeError, say) is a refused index. */
function guard<T>(f: () => T): T {
  try { return f(); }
  catch (e) {
    const code = (e as { code?: unknown })?.code;
    if (code === 'bad_index' || code === 'too_large') throw e;
    return bad('malformed');
  }
}

// ---- the head ---------------------------------------------------------------------------------------------------------------------------
function parseFlags(v: unknown): Record<string, boolean> {
  if (v === undefined) return Object.create(null);
  if (!isObj(v)) return bad('head: flags');
  const entries = Object.entries(v);
  if (entries.length > MAX_FLAGS) bad(`head: more than ${MAX_FLAGS} flags`);
  const flags: Record<string, boolean> = Object.create(null); // no inherited member answers a lookup by flag name
  for (const [k, b] of entries) {
    if (!FLAG_KEY.test(k) || typeof b !== 'boolean') bad('head: flags');
    flags[k] = b as boolean;
  }
  return flags;
}

/**
 * Parses a head. Run it only on bytes whose signature verified (verifyIndexHead). Throws coded `bad_index`, or `too_large` for a head
 * over MAX_HEAD_BYTES or a catalog declared over MAX_CATALOG_BYTES (every other field is checked first: a broken head is bad_index).
 */
export function parseIndexHead(bytes: Buffer, prefix: string = MARKET_URL_PREFIX): IndexHead {
  return guard(() => {
    if (!Buffer.isBuffer(bytes)) return bad('head: not bytes');
    if (bytes.length > MAX_HEAD_BYTES) throw coded('too_large', `index head: too large (over ${MAX_HEAD_BYTES} bytes)`);
    checkPrefix(prefix);
    const v = decodeJson(bytes, 'head');
    if (!isObj(v)) return bad('head: not an object');
    if (v.schema !== 1) bad('head: schema');
    if (!isIndexTime(v.generated)) bad('head: generated');
    if (!isIndexTime(v.expires)) bad('head: expires');
    const generated = v.generated as string, expires = v.expires as string;
    const g = Date.parse(generated), e = Date.parse(expires);
    if (!(g < e && e - g <= MAX_INDEX_LIFETIME_MS)) bad('head: expires must be after generated and at most 90 days later');
    const c = v.catalog;
    if (!isObj(c)) return bad('head: catalog');
    if (typeof c.sha256 !== 'string' || !SHA256.test(c.sha256)) bad('head: catalog.sha256');
    const sha256 = c.sha256 as string;
    if (!canonical(c.url) || c.url !== catalogUrl(prefix, sha256)) bad('head: catalog.url');
    if (!isSize(c.size)) bad('head: catalog.size');
    const flags = parseFlags(v.flags);
    if ((c.size as number) > MAX_CATALOG_BYTES) throw coded('too_large', `index head: the catalog is declared over ${MAX_CATALOG_BYTES} bytes`);
    return { schema: 1 as const, generated, expires, catalog: { url: c.url as string, sha256, size: c.size as number }, flags };
  });
}

/**
 * Verifies a downloaded head: the size caps (head and signature), the minisign signature with `keys` (pass the index keys:
 * trustedKeys('index', …); a release key never verifies an index), the parser, and the trusted comment, which must be exactly
 * indexComment() of the parsed `generated`. Never throws.
 */
export function verifyIndexHead(bytes: Buffer, sigText: string, keys: readonly MinisignKey[], prefix: string = MARKET_URL_PREFIX): HeadCheck {
  if (!Buffer.isBuffer(bytes)) return { ok: false, reason: 'bad_index' };
  if (typeof sigText !== 'string') return { ok: false, reason: 'verify_failed' };
  if (bytes.length > MAX_HEAD_BYTES || Buffer.byteLength(sigText, 'utf8') > MAX_INDEX_SIG_BYTES) return { ok: false, reason: 'too_large' };
  const v = verifyMinisign(bytes, sigText, keys);
  if (!v.ok) return { ok: false, reason: 'verify_failed' };
  let head: IndexHead;
  try { head = parseIndexHead(bytes, prefix); }
  catch (e) { return { ok: false, reason: (e as { code?: unknown })?.code === 'too_large' ? 'too_large' : 'bad_index' }; }
  if (v.trusted !== indexComment(head.generated)) return { ok: false, reason: 'verify_failed' };
  return { ok: true, head, keyId: v.keyId };
}

// ---- the catalog ------------------------------------------------------------------------------------------------------------------------
/** True when `bytes` are exactly the catalog the (verified) head names: its size and its SHA-256. */
export function catalogMatches(bytes: Buffer, head: IndexHead): boolean {
  return Buffer.isBuffer(bytes) && bytes.length === head.catalog.size && sha256Of(bytes) === head.catalog.sha256;
}

class Drop extends Error {}
const drop = (why: string): never => { throw new Drop(why); };
const KNOWN_TYPES: ReadonlySet<unknown> = new Set(['plugin', 'theme']);
const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);

/** Counts what a listing's parse removed without dropping the listing. */
type Removed = { shots: number };

function parseVersion(x: unknown, type: 'plugin' | 'theme', prefix: string, i: number, removed: Removed): ListingVersion {
  const at = `versions[${i}]`;
  if (!isObj(x)) return drop(at);
  if (!isVersion(x.version)) drop(`${at}.version`);
  if (!isDay(x.released)) drop(`${at}.released`);
  if (!longTextOk(x.changes, TEXT.changes)) drop(`${at}.changes`);
  const a = x.archive;
  if (!isObj(a)) return drop(`${at}.archive`);
  if (!archiveUrlOk(a.url, prefix)) drop(`${at}.archive.url`);
  if (typeof a.sha256 !== 'string' || !SHA256.test(a.sha256)) drop(`${at}.archive.sha256`);
  if (!isSize(a.size) || a.size > MAX_ARCHIVE_BYTES) drop(`${at}.archive.size`);
  const out: ListingVersion = { version: x.version as string, released: x.released as string, changes: x.changes as string,
    archive: { url: a.url as string, sha256: a.sha256 as string, size: a.size as number } };
  // Before the theme return: a theme may carry shots. A malformed field removes the shots only.
  if (x.screenshots !== undefined) {
    let shots: ListingShot[] | string;
    try { shots = readShots(x.screenshots, prefix); } catch { shots = 'screenshots'; }
    if (typeof shots === 'string') removed.shots++; else out.screenshots = shots;
  }
  if (type === 'theme') return out; // a theme package carries values only: no engines, no permissions
  if (typeof x.engines !== 'string' || x.engines.length > MAX_RANGE || semver.validRange(x.engines) === null) drop(`${at}.engines`);
  if (!isObj(x.permissions)) drop(`${at}.permissions`);
  let permissions: PermissionsV1;
  try { permissions = parsePermissions(x.permissions); } catch { return drop(`${at}.permissions`); }
  // API 1.17.0: a version that writes `permissions.optional` names an engines range no older host satisfies, as its manifest must (parseManifest).
  if (Object.hasOwn(x.permissions as Obj, 'optional') && !optionalEnginesOk(x.engines as string)) drop(`${at}.engines`);
  // API 1.36.0: the same for `localNetwork`, in either place.
  if (writesLocalNetwork(x.permissions as Obj) && !localNetworkEnginesOk(x.engines as string)) drop(`${at}.engines`);
  return { ...out, engines: x.engines as string, permissions };
}

/** A listing of a known type, or a Drop naming the first field that is wrong. */
function parseListing(x: Obj, prefix: string, removed: Removed = { shots: 0 }): Listing {
  const type = x.type as 'plugin' | 'theme';
  if (!isListingId(x.id)) drop('id');
  if (!displayOk(x.name, TEXT.name)) drop('name');
  if (!displayOk(x.author, TEXT.author)) drop('author');
  if (x.firstParty !== undefined && typeof x.firstParty !== 'boolean') drop('firstParty');
  if (!displayOk(x.summary, TEXT.summary)) drop('summary');
  if (!longTextOk(x.description, TEXT.description)) drop('description');
  const cats = x.categories;
  if (!Array.isArray(cats) || cats.length > MAX_CATEGORIES || cats.some(c => typeof c !== 'string') || new Set(cats).size !== cats.length) drop('categories');
  const categories = (cats as string[]).filter((c): c is Category => CATEGORY_SET.has(c));
  if (x.source !== null && !sourceOk(x.source)) drop('source');
  const vs = x.versions;
  if (!Array.isArray(vs) || vs.length < 1 || vs.length > MAX_VERSIONS) return drop('versions');
  const versions = vs.map((v, i) => parseVersion(v, type, prefix, i, removed));
  versions.sort((a, b) => semver.rcompare(a.version, b.version));
  for (let i = 1; i < versions.length; i++) if (semver.eq(versions[i - 1].version, versions[i].version)) drop('versions: a version is listed twice');
  // Two versions that differ only in letter case (`1.0.0-RC.1`, `1.0.0-rc.1`) are distinct to semver but could share a key on a case-insensitive
  // filesystem. Prerelease tags sort as ASCII, so the variants need not be neighbours here: every version goes through one set (build metadata dropped).
  const folded = new Set<string>();
  for (const v of versions) {
    const k = semver.parse(v.version.toLowerCase())?.version ?? v.version.toLowerCase();
    if (folded.has(k)) drop('versions: a version is listed twice (letter case)');
    folded.add(k);
  }
  return { id: x.id as string, type, name: x.name as string, author: x.author as string, firstParty: x.firstParty === true, summary: x.summary as string,
    description: x.description as string, categories, source: x.source as string | null, versions };
}

/** A revocation's `reason` as the catalog may give it: display text of at most 200 code points (state.json's record reads it by this rule). */
export const isRevocationReason = (v: unknown): v is string => displayOk(v, TEXT.reason);

function parseRevocation(x: unknown, i: number): Revocation {
  const at = `catalog: revoked[${i}]`;
  if (!isObj(x)) return bad(at);
  if (!isListingId(x.id)) bad(`${at}.id`);
  let versions: '*' | string[];
  if (x.versions === '*') versions = '*';
  else if (Array.isArray(x.versions) && x.versions.length >= 1 && x.versions.every(isVersion) && new Set(x.versions).size === x.versions.length) versions = [...x.versions as string[]];
  else return bad(`${at}.versions`);
  if (!isRevocationReason(x.reason)) bad(`${at}.reason`);
  if (!isDay(x.date)) bad(`${at}.date`);
  return { id: x.id as string, versions, reason: x.reason as string, date: x.date as string };
}

/**
 * Why a raw catalog entry would be dropped (the field it fails on), or null when it would be kept or ignored (an unknown type). The
 * publishing tools use it to name a dropped listing; the client counts drops only.
 */
export function listingProblem(raw: unknown, prefix: string = MARKET_URL_PREFIX): string | null {
  if (!isObj(raw)) return 'not an object';
  if (!KNOWN_TYPES.has(raw.type)) return typeof raw.type === 'string' ? null : 'type';
  try { parseListing(raw, prefix); return null; }
  catch (e) { return e instanceof Drop ? e.message : 'malformed'; }
}

/**
 * Parses the catalog a verified head names. Its size and SHA-256 must match the head before one byte is decoded (else bad_index, so
 * nothing of a substituted catalog is read). Throws coded `bad_index` or `too_large` (over MAX_CATALOG_BYTES). `tag` (a private
 * source) runs first on each well-formed listing and returns the listing to keep, or null to drop it. `admit` (the reserved names)
 * then reads what `tag` made and may refuse it. A listing `tag` or `admit` refuses or throws on is dropped and counted like a malformed
 * one; `shotsDropped` counts the shot drops of kept listings only.
 */
export function parseCatalog(bytes: Buffer, head: IndexHead,
  o: { prefix?: string; tag?: (l: Listing) => Listing | null; admit?: (l: Listing) => boolean } = {}): Catalog {
  const prefix = o.prefix ?? MARKET_URL_PREFIX;
  return guard(() => {
    if (!Buffer.isBuffer(bytes)) return bad('catalog: not bytes');
    if (bytes.length > MAX_CATALOG_BYTES) throw coded('too_large', `index catalog: too large (over ${MAX_CATALOG_BYTES} bytes)`);
    if (!catalogMatches(bytes, head)) bad('catalog: its size or SHA-256 does not match the head');
    checkPrefix(prefix);
    const v = decodeJson(bytes, 'catalog');
    if (!isObj(v)) return bad('catalog: not an object');
    if (v.schema !== 1) bad('catalog: schema');
    // Not later than the head's: a re-signed head names the catalog it signed before (the client also keeps the newest catalog
    // `generated` it saw, so an older one cannot come back).
    if (!isIndexTime(v.generated) || Date.parse(v.generated) > Date.parse(head.generated)) bad('catalog: generated is after the head\'s');
    if (!Array.isArray(v.plugins) || v.plugins.length > MAX_LISTINGS) bad('catalog: plugins');
    if (!Array.isArray(v.revoked) || v.revoked.length > MAX_REVOCATIONS) bad('catalog: revoked');
    const entries = v.plugins as unknown[];
    // Ids are unique across both types; a duplicate refuses the index even when one of the two entries is malformed (which of them
    // would be meant cannot be known).
    const seen = new Set<string>();
    for (const e of entries) {
      if (!isObj(e) || !KNOWN_TYPES.has(e.type) || typeof e.id !== 'string') continue;
      if (seen.has(e.id)) bad('catalog: an id is listed twice');
      seen.add(e.id);
    }
    const revoked = (v.revoked as unknown[]).map(parseRevocation);
    const plugins: Listing[] = [];
    let dropped = 0, shotsDropped = 0;
    for (const e of entries) {
      if (isObj(e) && typeof e.type === 'string' && !KNOWN_TYPES.has(e.type)) continue; // a type of a later format: ignored, not counted
      let l: Listing;
      const removed: Removed = { shots: 0 };
      try {
        if (!isObj(e) || !KNOWN_TYPES.has(e.type)) drop('type');
        l = parseListing(e as Obj, prefix, removed);
      } catch { dropped++; continue; }
      let kept: Listing | null = null;
      try {
        const t = o.tag ? o.tag(l) : l;
        kept = t !== null && (!o.admit || o.admit(t) === true) ? t : null;
      } catch { kept = null; }
      if (kept) { plugins.push(kept); shotsDropped += removed.shots; } else dropped++; // a dropped listing counts once, in `dropped`
    }
    return { schema: 1 as const, generated: v.generated as string, plugins, revoked, dropped, shotsDropped };
  });
}

/**
 * A permissions object in one canonical form: lists as sets (sorted, no repeats, empty as absent), `false` and `characters: 'none'` as
 * absent, keys sorted, the storage quota as a number (the default when unset). Both sides went through parsePermissions first (the
 * manifest parser and the catalog's listing parser: network origins canonical, the default quota filled in).
 */
export function permissionsKey(p: PermissionsV1): string {
  const absent = (x: unknown): boolean => x === undefined || x === false || (Array.isArray(x) && x.length === 0)
    || (typeof x === 'object' && x !== null && !Array.isArray(x) && Object.keys(x).length === 0);
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return [...new Set(v.map(x => JSON.stringify(canon(x))))].sort();
    if (typeof v === 'object' && v !== null) {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map(k => [k, canon(o[k])] as const).filter(([, x]) => !absent(x)));
    }
    return v;
  };
  const { characters, storage, ...rest } = p;
  return JSON.stringify(canon({ ...rest, characters: characters === 'none' ? undefined : characters, storage: storage?.quotaMB ?? DEFAULT_STORAGE_MB }));
}

export type ListingField = 'id' | 'version' | 'name' | 'author' | 'engines' | 'permissions';
/**
 * The first field in which a parsed plugin manifest differs from its listing at version `v`, or null when it states the plugin as
 * listed: id, version, name, author, the engines range (both read as semver ranges) and the permissions (permissionsKey on both sides).
 * The installer refuses a difference `listing_mismatch`; index-verify --archives names it.
 */
export function listingDifference(m: { id: string; version: string; name: string; author?: string; engines: Record<string, string>; permissions: PermissionsV1 },
  l: Listing, v: ListingVersion): ListingField | null {
  const range = (r: string | undefined): string | null => (r === undefined ? null : semver.validRange(r));
  if (m.id !== l.id) return 'id';
  if (m.version !== v.version) return 'version';
  if (m.name !== l.name) return 'name';
  if (m.author !== l.author) return 'author';
  if (range(v.engines) === null || range(m.engines['eve-cyno-api']) !== range(v.engines)) return 'engines';
  if (v.permissions === undefined || permissionsKey(m.permissions) !== permissionsKey(v.permissions)) return 'permissions';
  return null;
}

/** The same for a theme package's theme.json (id, version, name, author: a theme has no engines or permissions). */
export function themeListingDifference(p: { id: string; version: string; name: string; author: string }, l: Listing, v: ListingVersion): Exclude<ListingField, 'engines' | 'permissions'> | null {
  return p.id !== l.id ? 'id' : p.version !== v.version ? 'version' : p.name !== l.name ? 'name' : p.author !== l.author ? 'author' : null;
}
