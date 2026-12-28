// The staged checks of a plugin archive, one function for the installer (installer.ts stagePlugin) and for
// scripts/index-verify.mjs --archives, so a published index is checked exactly as the app installs it: plugin.json at the
// archive root, room for the unpacked size, the entries unpacked into <root>/<id>, the unpacked plugin.json read as the loader reads it
// (readManifestFile: at most 256 KiB, no link), parsed and compared with the listing (listingDifference), then the loader's own checks of
// the folder (inspectPluginDir, strict: `main` a regular file inside it, no link, no hard-linked file). `why` says what failed for a person
// and never names a path; `error` is the installer's code.
import * as path from 'node:path';
import { inspectPluginDir } from '../loader';
import { parseManifest, parseManifestJson, readManifestFile } from '../manifest';
import type { ManifestV1 } from '../manifest';
import { listingDifference } from './indexformat';
import type { Listing, ListingVersion } from './indexformat';
import { extractTo } from './zipread';
import type { ZipEntry } from './zipread';

export type StagedError = 'archive' | 'disk' | 'incompatible_api' | 'listing_mismatch' | 'reserved_name' | 'busy';
/** `code`: the error code of the step that failed (a refusal of the loader, a file system error), safe for a log line. */
export type StagedCheck = { ok: true; manifest: ManifestV1 } | { ok: false; error: StagedError; why: string; code?: string };

const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Za-z_]{1,32}$/.test(c) ? c : 'error'; };

/** The installer's code for a refusal of the loader or the registry (loader.ts Refused.code). */
export const refusalCode = (code: string): StagedError =>
  code === 'uninstalling' ? 'busy' : code === 'reserved_name' || code === 'reserved_author' ? 'reserved_name' : code === 'incompatible_api' ? 'incompatible_api' : 'archive';

/**
 * The checks of the archive `entries` (readZip accepted them) against the listing `l` at `v`, unpacked into `<root>/<l.id>` (`root` an
 * empty folder of the caller's, which removes it). `room(bytes)`: whether the disk has room for the unpacked size (the installer's margin).
 */
export function checkStagedPlugin(entries: ZipEntry[], root: string, l: Listing, v: ListingVersion, room: (bytes: number) => boolean = () => true): StagedCheck {
  if (!entries.some(e => e.name === 'plugin.json' && !e.dir)) return { ok: false, error: 'archive', why: 'no plugin.json at the archive root' };
  if (!room(entries.reduce((n, e) => n + e.size, 0))) return { ok: false, error: 'disk', why: 'no room on the disk for the unpacked archive' };
  try { extractTo(entries, path.join(root, l.id)); } catch (e) { return { ok: false, error: 'disk', why: `it could not be unpacked (${codeOf(e)})`, code: codeOf(e) }; }
  let m: ManifestV1;
  try { m = parseManifest(parseManifestJson(readManifestFile(path.join(root, l.id, 'plugin.json')))); } catch (e) {
    const msg = (e as { message?: unknown })?.message;
    return { ok: false, error: codeOf(e) === 'incompatible_api' ? 'incompatible_api' : 'archive', why: `the app refuses its plugin.json (${typeof msg === 'string' ? msg : 'bad'})` };
  }
  const d = listingDifference(m, l, v);
  if (d !== null) return { ok: false, error: 'listing_mismatch', why: `its plugin.json ${d} ${d === 'permissions' ? 'differ' : 'differs'} from the listing` };
  const found = inspectPluginDir(root, l.id, true);
  if (found === null) return { ok: false, error: 'archive', why: 'the app\'s loader finds no plugin folder in it' };
  if ('refused' in found) return { ok: false, error: refusalCode(found.refused.code), why: `the app's loader refuses the unpacked plugin (${codeOf(found.refused)})`, code: codeOf(found.refused) };
  return { ok: true, manifest: found.manifest };
}
