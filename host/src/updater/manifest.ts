// The app's release manifest: its constants, the strict parser and the version order. Pure: no Electron, no I/O.
// - Schema 1: {schema: 1, channel: 'stable', version, released, notes, files: {'win32-x64'?, 'linux-x64'?: {url, sha256, size}}}.
// - Evolution: unknown top-level keys and unknown platform keys are ignored (the fields are signed, so ignoring costs no trust); every
//   known field is validated strictly and `schema` must be 1. An incompatible schema gets its own URL (stable/latest.v<N>.json).
// - The parser runs only on bytes whose minisign signature was already verified (updater.ts); it never trusts a field before that.
import { coded } from '../errors';

export type PlatformKey = 'win32-x64' | 'linux-x64';
export type ReleaseFile = { url: string; sha256: string; size: number };
export type ReleaseManifest = {
  schema: 1; channel: 'stable'; version: string; released: string; notes: string;
  files: Partial<Record<PlatformKey, ReleaseFile>>;
};

export const MANIFEST_URL = 'https://downloads.eve-cyno.dev/desktop/stable/latest.json';
/** Every file URL of a product manifest starts with this. */
export const RELEASE_URL_PREFIX = 'https://downloads.eve-cyno.dev/desktop/';
export const CHECK_DELAY_MS = 60_000;
export const CHECK_EVERY_MS = 21_600_000;
export const MAX_MANIFEST_BYTES = 65_536;
export const MAX_FILE_BYTES = 536_870_912;
export const CLEAN_START_MS = 60_000;
export const MAX_NOTES = 2000;

export const PLATFORM_KEYS: readonly PlatformKey[] = ['win32-x64', 'linux-x64'];

/** A strict x.y.z (no v prefix, no leading zeros, no pre-release or build part), as scripts/set-version.mjs writes it. */
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export const isVersion = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v);
/** -1, 0 or 1; both must be strict versions (isVersion). */
export function cmpVersion(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** ISO-8601 UTC with seconds (optional milliseconds) and a Z, that names a real instant (no month 13, no February 30). */
const RELEASED = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;
export function isReleased(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = RELEASED.exec(v);
  if (!m) return false;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return false;
  const d = new Date(t);
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() + 1 === Number(m[2]) && d.getUTCDate() === Number(m[3])
    && d.getUTCHours() === Number(m[4]) && d.getUTCMinutes() === Number(m[5]) && d.getUTCSeconds() === Number(m[6]);
}

/** The trusted comment a release manifest's signature must carry: purpose, channel and version. */
export const releaseComment = (channel: string, version: string): string => `eve-cyno-desktop release ${channel} ${version}`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (what: string): never => { throw coded('bad_manifest', `release manifest: ${what}`); };
const SHA256 = /^[0-9a-f]{64}$/;
// No control character but tab, newline and carriage return; no lone surrogate (the notes are shown as text).
const NOTES_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * A file URL is accepted only in its canonical form (what the URL parser gives back, so no `..`, `%2e%2e`, default port, case or
 * backslash trick moves it), under `prefix`, with no query, fragment or credentials, naming a file (not a directory). The URL never
 * names a local path: the updater stages every download under a name it makes itself.
 */
function checkUrl(raw: unknown, prefix: string): string {
  if (typeof raw !== 'string' || raw.length > 2048) return bad('file url');
  let u: URL;
  try { u = new URL(raw); } catch { return bad('file url'); }
  if (u.href !== raw || u.search || u.hash || u.username || u.password || !raw.startsWith(prefix) || raw.length === prefix.length || raw.endsWith('/')) return bad('file url');
  return raw;
}

/**
 * Parses and validates a verified manifest (the evolution rule above). Throws coded `bad_manifest`, or `too_large` for a manifest over
 * MAX_MANIFEST_BYTES or a file over MAX_FILE_BYTES. `urlPrefix` is RELEASE_URL_PREFIX for the product (a test build's fake server
 * passes its own origin's /desktop/).
 */
export function parseReleaseManifest(json: Buffer, urlPrefix: string = RELEASE_URL_PREFIX): ReleaseManifest {
  if (!Buffer.isBuffer(json)) return bad('not bytes');
  if (json.length > MAX_MANIFEST_BYTES) throw coded('too_large', 'release manifest: too large');
  let text: string, v: unknown;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(json); } catch { return bad('not UTF-8'); }
  try { v = JSON.parse(text); } catch { return bad('not JSON'); }
  if (!isObj(v)) return bad('not an object');
  if (v.schema !== 1) return bad('schema');
  if (v.channel !== 'stable') return bad('channel');
  if (!isVersion(v.version)) return bad('version');
  if (!isReleased(v.released)) return bad('released');
  if (typeof v.notes !== 'string' || Array.from(v.notes).length > MAX_NOTES || NOTES_BAD.test(v.notes)) return bad('notes');
  if (!isObj(v.files)) return bad('files');
  const files: Partial<Record<PlatformKey, ReleaseFile>> = {};
  let tooLarge = false;
  for (const key of PLATFORM_KEYS) {
    if (!Object.hasOwn(v.files, key)) continue;
    const f = v.files[key];
    if (!isObj(f)) return bad('file entry');
    const url = checkUrl(f.url, urlPrefix);
    if (typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) return bad('sha256');
    if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 1) return bad('size');
    if (f.size > MAX_FILE_BYTES) tooLarge = true; // every other field is still checked first: a broken manifest is bad_manifest
    files[key] = { url, sha256: f.sha256, size: f.size };
  }
  if (tooLarge) throw coded('too_large', 'release manifest: file too large');
  return { schema: 1, channel: 'stable', version: v.version, released: v.released, notes: v.notes, files };
}
