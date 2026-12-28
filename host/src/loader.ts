// Plugin loader: finds plugins on disk, refuses hostile ones before anything is created from them, and starts them lazily.
// Pure Node (no Electron): the Electron side (views, sessions, the eve-plugin:// scheme) is a `Runtime` the registry drives, and
// the egress proxy is made by an injected factory, so the lifecycle (activation, reload races) is tested under plain node.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TEST_BUILD } from './buildinfo';
import { coded } from './errors';
import { MAX_SERVED_FILE_BYTES, ServeBusy } from './servebudget';
import type { ServeBudget } from './servebudget';
import type { EgressMode } from './egress';
import { allowGrant, allowOptional as allowOptionalGrant, declineOptional as declineOptionalGrant, ensureGrant, isNotSaved, isRevokeKind, revokeGrant } from './grants';
import type { OptionalSet } from './optional';
import { preGrantable } from './pregrant';
import type { GrantAsk, GrantHooks, GrantStore, Granted, PermissionPrompter, RevokeKind, RevokeOpts, SourceIndex } from './grants';
import type { OwnerDeletes } from './ownerdelete';
import type { WipeMode } from './reset';
import { isPluginId, parseManifest, parseManifestJson, readManifestFile, sameRegularFile } from './manifest';
import type { ManifestV1 } from './manifest';
import type { Contributions } from './contributions';
import type { Sender, ServiceBroker } from './services';
import type { PluginPrefs } from './pluginprefs';
import type { IdleTracker } from './idle';
import { isDeviceNameId } from './market/zipread';
import { isMissing } from './hostguard';
import type { PluginSource } from './market/names';
import { isFirstPartyExempt } from './firstpartyallow';
import type { CopyOrigin } from './firstpartyallow';

// ---- scanning ------------------------------------------------------------------------------------------------------

// real/dev/ino: the real directory and its identity at scan time, checked again when a lazy start happens. strict: the plugin
// lives under the INSTALLED root, where a file with several hard links is refused.
export type Found = { dir: string; manifest: ManifestV1; real: string; native: string; dev: bigint; ino: bigint; strict: boolean; folder?: true };
/**
 * A plugin dir the scan did not load. `missing` (the host guard): set only when the manifest parsed, the id check passed and `main`
 * itself is not on disk (ENOENT/ENOTDIR, no link on the way). `file` is `main` as the manifest writes it, `name` the manifest name, `strict`
 * the root's strictness. The `code` stays `bad_manifest`: `missing` is extra information, never another outcome.
 */
export type MissingMain = { id: string; name: string; file: string; strict: boolean };
export type Refused = { dir: string; code: string; missing?: MissingMain };
export type ScanResult = { ok: Found[]; refused: Refused[] };

const refuse = (dir: string, code = 'bad_manifest'): { refused: Refused } => ({ refused: { dir, code } });
/** The log line of a failed start: a code-less error (not a manifest problem) names its class and a short message with no path in it. */
export const startFailure = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return code === 'bad_manifest' ? 'bad_manifest' : 'start failed';
  const name = e instanceof Error ? e.name : typeof e;
  const msg = (e instanceof Error ? e.message : String(e)).replace(/(?:[A-Za-z]:)?[\\/]\S*/g, '<path>').replace(/\s+/g, ' ').slice(0, 80);
  return `start failed ${name}${msg ? ': ' + msg : ''}`;
};
const codeOf = (e: unknown): string => (typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : 'bad_manifest');

/**
 * Reads one plugin directory `<root>/<name>`. Nothing is created: no partition, origin or directory is named from the manifest
 * until every check here has passed. Returns null for an entry that is not a plugin candidate at all (a stray file).
 *  - the directory name must be a valid plugin id and equal the manifest id; `folder` (a folder the user picked) skips that:
 *    the folder name is free and the manifest id must be a valid plugin id that is not a device name instead;
 *  - the directory must not be a link (a link could lead anywhere); its manifest is read by readManifestFile (bounded, no links);
 *  - `main` is resolved with realpath and must be a regular file inside the real plugin directory. A `main` that is simply not there (no link on
 *    the way) is refused with `missing` set (the host guard); the code stays `bad_manifest`.
 */
export function inspectPluginDir(root: string, name: string, strict = false, folder = false): Found | { refused: Refused } | null {
  const dir = path.join(root, name);
  let st: fs.BigIntStats;
  try { st = fs.lstatSync(dir, { bigint: true }); } catch { return refuse(dir); }
  if (st.isSymbolicLink()) return refuse(dir);
  if (!st.isDirectory()) return null;
  if (!folder && (!isPluginId(name) || isDeviceNameId(name))) return refuse(dir); // `nul.evecyno.x` could not exist on Windows: refused on every OS
  let manifest: ManifestV1;
  try { manifest = parseManifest(parseManifestJson(readManifestFile(path.join(dir, 'plugin.json')))); } catch (e) { return refuse(dir, codeOf(e)); }
  if (folder ? !isPluginId(manifest.id) || isDeviceNameId(manifest.id) : manifest.id !== name) return refuse(dir);
  let real: string, native: string;
  try {
    real = fs.realpathSync(dir);
    native = fs.realpathSync.native(dir);
  } catch { return refuse(dir); }
  try {
    const file = path.join(real, manifest.main);
    let main: string;
    try { main = fs.realpathSync(file); } catch (e) {
      // The host guard: `main` is not there. Only a real absence counts: isMissing lstats every component below the root, so a link on
      // the way (a dangling one, one that leaves the root) stays a plain refusal.
      if (scanMainMissing(real, manifest.main, (e as { code?: unknown } | null)?.code)) {
        return { refused: { dir, code: 'bad_manifest', missing: { id: manifest.id, name: manifest.name, file: manifest.main, strict } } };
      }
      return refuse(dir);
    }
    const ml = fs.lstatSync(file); // main itself is never a link, not even one that stays inside the directory
    if (!main.startsWith(real + path.sep) || !ml.isFile() || (strict && ml.nlink > 1)) return refuse(dir);
  } catch { return refuse(dir); }
  return { dir, manifest, real, native, dev: st.dev, ino: st.ino, strict, ...(folder ? { folder: true as const } : {}) };
}

/**
 * The host guard: whether a `main` whose realpath failed with `code` is a scan miss. Only ENOENT/ENOTDIR, and only a real absence
 * (isMissing lstats every component below the root, so a link on the way stays a plain refusal). The plugin folder must still be a
 * directory. One that vanished since realpath(dir) is an uninstall or update race, a plain refusal; isMissing itself keeps answering
 * "missing" for a missing root, which the running-plugin handler needs (an antivirus can remove a whole folder).
 */
export function scanMainMissing(real: string, rel: string, code: unknown, fsl: Pick<typeof fs, 'lstatSync'> = fs): boolean {
  if (code !== 'ENOENT' && code !== 'ENOTDIR') return false;
  try {
    const st = fsl.lstatSync(real);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  } catch { return false; }
  return isMissing(real, rel, fsl);
}

/** True while `f.dir` is still the directory the scan saw: not a link, same device and inode. */
export function sameDirAsScanned(f: Pick<Found, 'dir' | 'dev' | 'ino'>): boolean {
  try {
    const st = fs.lstatSync(f.dir, { bigint: true });
    return st.isDirectory() && !st.isSymbolicLink() && st.dev === f.dev && st.ino === f.ino;
  } catch { return false; }
}

/**
 * True when `root` is the INSTALLED root in any spelling: a trailing or doubled separator, a link or junction to it, the
 * installed root itself named through a link, another case on Windows. Compared on the resolved real paths (fs.realpathSync.native,
 * case-folded on win32), never on the spelling. A root that cannot be resolved has nothing to load, so it is not strict.
 */
export function isInstalledRoot(root: string, installedDir: string | undefined): boolean {
  if (installedDir === undefined) return false;
  const real = (p: string): string => { const r = fs.realpathSync.native(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
  try { return real(root) === real(installedDir); } catch { return false; }
}

/** Scans the plugin roots (built-in, installed, fixtures in test builds). A root that does not exist has no plugins. */
export function scanPlugins(dirs: string[], installedDir?: string): ScanResult {
  const out: ScanResult = { ok: [], refused: [] };
  const seen = new Set<string>();
  for (const root of dirs) {
    let names: string[];
    try { names = fs.readdirSync(root); } catch { continue; }
    const strict = isInstalledRoot(root, installedDir);
    for (const name of names.sort()) {
      const r = inspectPluginDir(root, name, strict);
      if (r === null) continue;
      if ('refused' in r) { out.refused.push(r.refused); continue; }
      if (seen.has(r.manifest.id)) { out.refused.push({ dir: r.dir, code: 'bad_manifest' }); continue; } // the first root wins
      seen.add(r.manifest.id);
      out.ok.push(r);
    }
  }
  return out;
}

// ---- serving files -------------------------------------------------------------------------------------------------

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};
export const contentType = (file: string): string => TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';


/**
 * Opens a file of a plugin for the eve-plugin:// scheme, once. `root` is the REAL plugin directory (taken at scan time). The
 * caller serves from the returned descriptor only and owns it (close it).
 *  - Linux: open with O_NOFOLLOW (the last component is never a link), fstat must say regular file, and the kernel's own path of
 *    the open descriptor (/proc/self/fd/N) must lie inside `root`. Links in the directories on the way are resolved by the kernel
 *    at open time, and the check is on where the descriptor ended up, so no swap of a directory can leak a file. No /proc: refused.
 *  - Elsewhere (Windows has no O_NOFOLLOW and no descriptor path), in this order: `root` itself is lstat'ed (not a link, and the
 *    dev/ino the scan saw); every component below it is lstat'ed (any symlink or junction refuses); open; fstat; the lstat/fstat
 *    identity rule (sameRegularFile); the served path's fs.realpathSync.native must lie inside the scan's native root (this is
 *    what resolves \??\Volume{GUID}\ junctions and junctions in ancestors, which lstat does not report as links; compared
 *    case-insensitively on win32); then the root check and the walk again.
 *    RESIDUAL RISK there: a same-user writer racing between those checks and the open. Such a writer could just as well rewrite
 *    the plugin's own files.
 *  - `strict` (installed plugins): a file with more than one hard link is refused.
 */
/** What the scan saw of the plugin root. `walk` forces the non-Linux path (tests). Required off Linux: without it the call refuses. */
export type ScanId = { dev: bigint; ino: bigint; native: string; walk?: boolean };
/** The identity of a root as it is now (tests; production takes it from the scan). */
export function scanIdOf(root: string): ScanId {
  const st = fs.lstatSync(root, { bigint: true });
  return { dev: st.dev, ino: st.ino, native: fs.realpathSync.native(root) };
}
const normNative = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p).replace(/\\/g, '/');

export function openPluginFile(root: string, urlPath: string, strict = false, scan?: ScanId): { fd: number; size: number; type: string } | null {
  let rel: string;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const candidate = path.join(root, rel);
  if (!candidate.startsWith(root + path.sep)) return null;
  const C = fs.constants;
  const linux = process.platform === 'linux' && !scan?.walk;
  let fd = -1;
  try {
    let id = scan;
    if (!linux) {
      if (!id) return null; // the scan's identity of the root is what makes the checks mean something
      if (!rootIsScanned(root, id) || !walkHasNoLinks(root, candidate)) return null;
    }
    fd = fs.openSync(candidate, C.O_RDONLY | (C.O_NOFOLLOW ?? 0) | (C.O_NONBLOCK ?? 0));
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || (strict && opened.nlink > 1n)) throw new Error('refused');
    if (linux) {
      const where = fs.readlinkSync(`/proc/self/fd/${fd}`);
      if (!where.startsWith(root + path.sep)) throw new Error('outside');
    } else {
      if (!sameRegularFile(fs.lstatSync(candidate, { bigint: true }), opened)) throw new Error('not the same file');
      const nroot = normNative(id!.native), served = normNative(fs.realpathSync.native(candidate));
      if (!served.startsWith(nroot.endsWith('/') ? nroot : nroot + '/')) throw new Error('outside (native)');
      if (!rootIsScanned(root, id!) || !walkHasNoLinks(root, candidate)) throw new Error('link');
    }
    return { fd, size: Number(opened.size), type: contentType(candidate) };
  } catch {
    if (fd >= 0) try { fs.closeSync(fd); } catch { /* already closed */ }
    return null;
  }
}

// The plugin root is still the directory the scan saw: not a link, same device and inode.
function rootIsScanned(root: string, id: ScanId): boolean {
  const st = fs.lstatSync(root, { bigint: true });
  return st.isDirectory() && !st.isSymbolicLink() && st.dev === id.dev && st.ino === id.ino;
}

// Every component from `root` (exclusive) down to `file` exists, is not a link, and all but the last are directories.
function walkHasNoLinks(root: string, file: string): boolean {
  const parts = path.relative(root, file).split(path.sep);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : !st.isFile())) return false;
  }
  return true;
}

/**
 * Reads a served file completely from its checked descriptor (at most `maxBytes`, else null) and closes the descriptor in every
 * case, so an aborted request cannot leak it. With a `budget`, the file's bytes are reserved first: over the budget this throws
 * ServeBusy (nothing was read), and the caller calls `release()` of the result when the response is complete or aborted.
 */
export function readPluginFile(root: string, urlPath: string, strict = false, maxBytes = MAX_SERVED_FILE_BYTES, scan?: ScanId, budget?: ServeBudget): { data: Buffer; type: string; release: () => void } | null {
  const f = openPluginFile(root, urlPath, strict, scan);
  if (!f) return null;
  let release: (() => void) | null = null;
  try {
    if (f.size > maxBytes) return null;
    if (budget) {
      release = budget.take(f.size);
      if (!release) throw new ServeBusy();
    }
    const data = Buffer.alloc(f.size);
    let n = 0;
    while (n < f.size) {
      const r = fs.readSync(f.fd, data, n, f.size - n, n);
      if (r === 0) break;
      n += r;
    }
    return { data: n === f.size ? data : data.subarray(0, n), type: f.type, release: release ?? (() => {}) };
  } catch (e) {
    release?.();
    if (e instanceof ServeBusy) throw e;
    return null;
  }
  finally { try { fs.closeSync(f.fd); } catch { /* already closed */ } }
}

// ---- the registry --------------------------------------------------------------------------------------------------

/** What the registry needs of a proxy (EgressProxy is one). */
export type ProxyLike = { start(): Promise<number>; stop(): void; watch(prefix: string): void };
/** The proxy allows exactly what the user granted (`granted.network`), never what the manifest asks for. */
export type ProxyFactory = (id: string, mode: 'deny' | 'allow', granted: Granted, manifest: ManifestV1) => ProxyLike;
export type EgressPlan = { mode: EgressMode; proxyPort: number | null };
/** `folder`: a developer folder plugin (`addPluginDir(dir, { folder: true })`); the host guard only logs its missing files. */
export type Spec = { id: string; dir: string; real: string; native: string; dev: bigint; ino: bigint; strict: boolean; folder?: true; manifest: ManifestV1; granted: Granted };

/** The Electron side. `start` resolves only when the plugin's page is up AND its preload has connected its port (`ready`). */
export interface Runtime {
  /** Starts the page. `isCurrent()` turns false when a newer start or a stop superseded this one: undo and reject. */
  start(spec: Spec, ctx: { egress: EgressPlan; isCurrent(): boolean }): Promise<void>;
  isReady(id: string): boolean;
  /** Resolves when the (restarting or reloading) page is ready; rejects after `ms` or when it is gone. */
  whenReady(id: string, ms: number): Promise<void>;
  send(id: string, msg: object): void;
  /**
   * Tears the page down (view, session handlers, port). Idempotent; safe for an id that never started. A real page returns a promise that
   * settles once its webContents is destroyed (bounded), so a wipe awaits it (defence in depth; on Electron 44 `close()` runs no unload handler that
   * can persist a write). Only the call that closes a live page gets the promise; a second stop of it answers nothing.
   */
  stop(id: string): void | Promise<void>;
}

export type Why = { command: string } | { service: string };
export type PluginState = 'stopped' | 'starting' | 'running' | 'disabled' | 'suspended';
export type RegistryDeps = {
  dirs: () => string[];
  /** The root of user-installed plugins (stricter checks: no hard-linked files). */
  installedDir?: string;
  grants: GrantStore;
  prompter: PermissionPrompter;
  services: ServiceBroker;
  contributions: Contributions;
  runtime: Runtime;
  proxyFactory: ProxyFactory;
  /** The egress layer and the proxy targets to count for a plugin (test hooks); default: the full proxy, nothing watched. */
  egress?: (id: string) => { mode: EgressMode; watches: string[] };
  /** Told when a page becomes ready (touched) and when the plugin is torn down (forgotten). */
  idle?: IdleTracker;
  /** How long `activate` waits for a restarting page. */
  readyMs?: number;
  /** Told just before an idle or memory suspension tears the page down. */
  onSuspending?: (id: string) => void;
  /** Told after an idle or memory suspension has torn the page down (the runtime saw `stop` just before). */
  onSuspended?: (id: string) => void;
  /** The user's plugin preferences: a plugin in `disabled` is registered as disabled and never asked or started. */
  prefs?: Pick<PluginPrefs, 'isDisabled' | 'setDisabled'>;
  /** The reset wipe: runs when a decided grant lets a plugin that could see character names send data out, before the grant is stored and the new version starts. A throw keeps the plugin off. */
  resetPlugin?: (id: string, prompted: boolean, mode?: WipeMode) => Promise<void>;
  /** The owner-delete layer (ownerdelete.ts): a Characters revoke deletes the plugin's owned rows or its database file, a shrinking selection deletes the rows of the characters it loses, and a plugin with a delete owed is never started. Asked lazily: the host builds it after the registry. */
  owner?: () => Pick<OwnerDeletes, 'revoke' | 'narrow' | 'blocked'> | undefined;
  /** Told when a revoke was refused because the permissions file could not be written: nothing was changed; the host tells the user. */
  notSaved?: (id: string) => void;
  /** An id with an unfinished uninstall: it is never registered (a scan, a reload or an added directory), so a half-removed plugin cannot run. */
  skip?: (id: string) => boolean;
  /**
   * Asked for every plugin of the installed root (`strict`) before it is registered, at a scan, `addPluginDir` and `reload`; a
   * code refuses it (`reserved_name`, `reserved_author`), null admits it. Bundled and fixture roots are never asked. A throw refuses.
   */
  admit?: (id: string, manifest: ManifestV1, strict: boolean) => string | null;
  /**
   * Where a registered plugin came from, named in its grant requests (the prompt's "signed" marker): wire.ts's installedPluginRules,
   * the same answer its `admit` uses. A throw reads as `manual` (never "signed" by mistake). Absent: the requests name no source.
   */
  sourceOf?: (id: string, manifest: Readonly<ManifestV1>, strict: boolean) => PluginSource;
  /**
   * Where the copy of a plugin of the installed root comes from, read from its install record (wire.ts
   * installedPluginRules.originOf), for the first-party verdict (`firstPartyExempt`, firstpartyallow.ts). `at` is the identity the scan took of the folder
   * (Found strict, dev, ino: the files the entry serves), which the record must name. Asked once, when an entry of an id on FIRST_PARTY_ALLOWLIST is
   * registered from the installed root (strict, not a developer folder). A throw, or no hook, is no exemption.
   */
  originOf?: (id: string, manifest: Readonly<ManifestV1>, at: { strict: boolean; dev: bigint; ino: bigint }) => CopyOrigin;
  /**
   * The index a `market` plugin's grant requests name (the prompt's Source row): the official index, or the private source it is
   * bound to by its name (hostui/sourceview.ts sourceIndexOf, from the install record and the source store). Asked only when `sourceOf` answered `market`. A throw,
   * or no hook, names no index: the prompt draws no Source row (never the official index by default).
   */
  sourceIndexOf?: (id: string) => SourceIndex;
  /** Whether the plugin is built-in by the host's own rule (plugins.ts `isBuiltIn`; test fixtures count). Only a built-in plugin is asked for `permissions.database` (grants.ts `requested`). Absent: none is. */
  builtIn?: (id: string) => boolean;
  /**
   * Whether the marketplace revoked this version of the plugin (market/revocation.ts Revocations.revocationOf), for every root (bundled,
   * installed, fixtures). Asked when a plugin is registered (a scan, `addPluginDir`, `reload`) and by `applyRevocations`. A throw reads as
   * revoked (fail closed). Absent: nothing is ever revoked.
   */
  revoked?: (id: string, version: string) => boolean;
  /**
   * Why a plugin of the installed root is held off because the private source it is bound to is not live, or null (no source,
   * or a live one): market/sourceplugins.ts SourcePlugins.holdOf, from the install records and the source store. Asked with `revoked` (a
   * revocation wins), when a plugin is registered and by `applyRevocations`; never for a plugin outside the installed root (no install
   * record binds one). A throw, or an answer that is no SourceHold, reads as `source_busy` (fail closed). Absent: no plugin is held for its source.
   */
  sourceHold?: (id: string) => SourceHold | null;
  /** Told once, after the first scan, with every registered plugin id (cynod keeps only these plugins' cached ESI answers). */
  onFirstScan?: (ids: string[]) => void;
  /**
   * The host guard: told at every discover() for each plugin dir refused because its `main` is not on disk (Refused.missing). Not
   * told for an id of the installed root with an unfinished uninstall (`skip`). A throw does not stop the scan. addPluginDir (developer folders,
   * test copies) and reload never tell it.
   */
  onMissingMain?: (m: MissingMain) => void;
  /**
   * The gesture grants (API 1.23.0, OsServices.grants): `windowClosed` ends the grants the plugin gave and kills its waiting tickets. Required: a
   * host that forgot it would let a closed Fit window keep paying for Claude Code; a registry with no grants passes a no-op.
   */
  gestureGrants: { forgetConsumer(id: string): void };
  /** The plugin's own window closed: its gesture credits go (OsServices.forgetPresses), so the closing press (Alt+F4) pays for nothing. Required, like gestureGrants. */
  forgetPresses: (id: string) => void;
};

/**
 * Why a plugin installed from a private source is held off while that source is not live: the user removed the source
 * (`source_removed`); the source store does not know it (`source_unknown`: a damaged sources.json set aside, or its removal marker evicted);
 * the store or the install records cannot be read now, or the source's index client is not made yet (`source_busy`). Fail closed: never
 * uninstalled, its data kept; the source added again (or the store readable again) brings it back.
 */
export type SourceHold = 'source_removed' | 'source_unknown' | 'source_busy';
/** Why a plugin is `disabled`: the user switched it off, its consent is denied, the marketplace revoked it, or its source is not live. */
export type DisabledBy = 'user' | 'consent' | 'revoked' | SourceHold;
const SOURCE_HOLDS: ReadonlySet<string> = new Set<SourceHold>(['source_removed', 'source_unknown', 'source_busy']);
/** True for the causes of a source that is not live. */
export const isSourceHold = (by: DisabledBy | undefined): by is SourceHold => by !== undefined && SOURCE_HOLDS.has(by);
/** The holds the user cannot switch on: a revocation and a source that is not live. */
const isHold = (by: DisabledBy | undefined): by is 'revoked' | SourceHold => by === 'revoked' || isSourceHold(by);

type Entry = {
  id: string; dir: string; manifest: ManifestV1; found: Found;
  state: PluginState;
  disabledBy?: DisabledBy;              // why the state is `disabled`
  token: number;                       // the newest start (or stop) of this plugin
  starting?: Promise<void>;
  tail: Promise<unknown>;              // starts of one plugin run one after the other
  proxy?: ProxyLike;
  fresh?: boolean;                     // asked as an install until a grant is allowed (startAdded's `fresh`)
  firstPartyExempt: boolean;           // the first-party verdict: decided once, when the entry is registered (firstPartyOf)
};

const noop = (): void => {};

export class PluginRegistry {
  private entries = new Map<string, Entry>();
  private seq = 0; // monotonically increasing: every start and every stop takes a new token
  private readyMs: number;
  private stateFns: ((id: string, state: PluginState) => void)[] = [];
  private dropFns: ((id: string) => void)[] = [];
  private closes = new Map<string, Promise<void>>(); // plugin id -> the pages of it still closing: every wipe awaits it
  private swaps = new Map<string, Promise<void>>(); // plugin id -> its replaceFiles in progress: an activate waits for it
  private swappedOut = new WeakSet<Entry>(); // entries an update replaced: a grant decision of theirs still queued writes nothing
  private named = new Map<string, string>(); // plugin id -> the revoked version applyRevocations last named (its notice is posted once)
  private scanned = false; // the first scan told onFirstScan
  private wiping = new Set<string>(); // plugin ids whose grant decision runs a wipe or a narrow delete right now: their start has no page up (`isLive`)

  constructor(private deps: RegistryDeps) {
    this.readyMs = deps.readyMs ?? 15_000;
  }

  // ---- discovery ---------------------------------------------------------------------------------------------------

  /** Scans the roots and registers every plugin that passed (its services and contributions), without starting any. */
  discover(): ScanResult {
    const scan = scanPlugins(this.deps.dirs(), this.deps.installedDir);
    const ok: Found[] = [];
    for (const f of scan.ok) {
      const code = this.register(f);
      if (code === null) ok.push(f); else scan.refused.push({ dir: f.dir, code });
    }
    const loaded = new Set(ok.map(f => f.manifest.id));
    for (const r of scan.refused) {
      console.error('PLUGIN_NOT_LOADED', JSON.stringify(path.basename(r.dir)), r.code);
      const m = r.missing;
      if (m === undefined) continue;
      // The host guard: a plugin whose main page is not on disk. No miss for an id of the installed root with an unfinished uninstall (register
      // hides it), nor for an id whose copy in another root loaded in this scan (that copy is the one that runs).
      try { if (!loaded.has(m.id) && !(m.strict && this.deps.skip?.(m.id))) this.deps.onMissingMain?.({ ...m }); } catch { /* a listener must not stop the scan */ }
    }
    if (!this.scanned) {
      this.scanned = true;
      try { this.deps.onFirstScan?.([...this.entries.keys()]); } catch { /* a listener must not stop the scan */ }
    }
    return { ok, refused: scan.refused };
  }

  /**
   * Adds one plugin directory (a test mode's copy, an install). Replaces a registered plugin of the same id.
   * `o.folder` (a folder the user picked in Settings > Plugins): checked as an installed plugin is (strict: no hard-linked files; the
   * `skip` and `admit` hooks), and an id that is registered already, from any directory, is refused with `id_taken` before that entry is
   * touched: a folder never shadows a built-in, installed or fixture plugin, and the folder's own plugin is read again with `reload`.
   */
  addPluginDir(dir: string, o: { folder?: boolean } = {}): { ok: true; id: string } | { ok: false; code: string } {
    const folder = o.folder === true;
    const r = inspectPluginDir(path.dirname(dir), path.basename(dir), folder || this.strictRoot(path.dirname(dir)), folder);
    if (r === null) return { ok: false, code: 'bad_manifest' };
    if ('refused' in r) return { ok: false, code: r.refused.code };
    if (folder && this.entries.has(r.manifest.id)) return { ok: false, code: 'id_taken' };
    const code = this.register(r);
    return code === null ? { ok: true, id: r.manifest.id } : { ok: false, code };
  }

  private strictRoot(root: string): boolean { return isInstalledRoot(root, this.deps.installedDir); }

  // Registers the manifest's services and contributions. Providers are registered at discovery, not at start: a lazy provider
  // must be known (and consentable) before it has ever run. null when registered, else the refusal code.
  private register(f: Found): string | null {
    if (f.strict && this.deps.skip?.(f.manifest.id)) return 'uninstalling'; // the installed root only: a bundled or fixture plugin is never hidden
    if (f.strict && this.deps.admit) { // The installed root only; before the old entry is touched, so a refused update leaves it registered
      let code: string | null;
      try { code = this.deps.admit(f.manifest.id, f.manifest, f.strict); } catch (e) { code = codeOf(e); }
      if (code !== null) return typeof code === 'string' && code !== '' ? code : 'bad_manifest';
    }
    const old = this.entries.get(f.manifest.id);
    if (old) { this.teardown(old); this.dropped(old.id); }
    try { this.deps.services.addProvider(f.manifest); }
    catch (e) { if (old) this.unregister(old); return codeOf(e); }
    this.deps.contributions.add(f.manifest);
    // The new entry starts in the state the old one was left in, so listeners hear exactly the change (disabled -> stopped, or none).
    const e: Entry = { id: f.manifest.id, dir: f.dir, manifest: f.manifest, found: f, state: old?.state ?? 'stopped', disabledBy: old?.disabledBy, token: ++this.seq, tail: old?.tail ?? Promise.resolve(),
      firstPartyExempt: this.firstPartyOf(f) };
    if (old?.fresh === true && old.dir === f.dir) e.fresh = true; // a reload of a folder plugin not allowed yet is still asked afresh
    this.entries.set(e.id, e);
    // A revoked version is registered disabled (a cached revocation stops it before anything starts it); another version in its place
    // (a fix installed or copied over it) is not. So is a plugin whose source is not live. The user switched it off: never asked, never started.
    const hold = this.holdOf(e);
    if (hold) this.setState(e, 'disabled', hold);
    else if (this.deps.prefs?.isDisabled(e.id)) this.setState(e, 'disabled', 'user');
    else this.setState(e, 'stopped');
    return null;
  }

  // The hook's answer for the registered version; a throw is revoked (fail closed).
  private isRevoked(e: Entry): boolean {
    const r = this.deps.revoked;
    if (!r) return false;
    try { return r(e.id, e.manifest.version) === true; } catch { return true; }
  }

  // The source hook's answer for a plugin of the installed root (only there can an install record bind one); a throw, or an
  // answer that is no SourceHold, is `source_busy` (fail closed).
  private sourceHoldOf(e: Entry): SourceHold | null {
    const f = this.deps.sourceHold;
    if (!f || !e.found.strict) return null;
    let r: unknown;
    try { r = f(e.id); } catch { return 'source_busy'; }
    if (r === null || r === undefined) return null;
    return typeof r === 'string' && SOURCE_HOLDS.has(r) ? r as SourceHold : 'source_busy';
  }

  // What holds the plugin off now: a revocation first, then a source that is not live; null, nothing. The source's hold is READ first
  // (both hooks read the install binding, and records held by another process can be let go between the two reads. Read the other
  // way, a busy binding gave "not revoked" (a source's revocation waits for the binding) and the next read "source live": a plugin its
  // source revokes started. Read this way, a busy binding gives `source_busy`, and once the binding reads it stays known (records.ts).
  private holdOf(e: Entry): 'revoked' | SourceHold | null {
    const source = this.sourceHoldOf(e);
    return this.isRevoked(e) ? 'revoked' : source;
  }
  private held(e: Entry): boolean { return e.state === 'disabled' && isHold(e.disabledBy); }

  // ---- lifecycle ---------------------------------------------------------------------------------------------------

  /**
   * Registers everything, then settles every consent concurrently (a denied plugin is listed as disabled) and starts each `onStartup`
   * plugin as soon as its own grant settles: a prompt nobody answers holds back only its own plugin. Resolves when every plugin has
   * settled (and started); product callers do not wait for it. Its asks carry the batch hint (GrantAsk.batch): the prompter may show them in one permissions
   * window. No other caller sets it.
   */
  async startAll(): Promise<void> {
    this.discover();
    await Promise.all([...this.entries.values()].map(async e => {
      await this.settleGrant(e, true);
      await this.startIfStartup(e);
    }));
  }

  private async startIfStartup(e: Entry): Promise<void> {
    if (e.state === 'disabled' || this.entries.get(e.id) !== e || !e.manifest.activationEvents.includes('onStartup')) return;
    // A plugin held for a delete is no failure: the owner's replay starts it once the delete is done (PLUGIN_HELD_FOR_DELETE was logged by `run`).
    await this.activate(e.id).catch(err => { if ((err as { held?: unknown })?.held !== true) console.error('PLUGIN_NOT_LOADED', e.id, codeOf(err)); });
  }

  /** Why the plugin is disabled: the user switched it off, its consent is denied, it is revoked, or its source is not live. undefined when it is not disabled. */
  disabledBy(id: string): DisabledBy | undefined {
    const e = this.entries.get(id);
    return e && e.state === 'disabled' ? e.disabledBy : undefined;
  }

  /**
   * Applies the `revoked` hook's answers to every registered plugin, at once (Revocations.apply calls it on every index change).
   *  - Revoked now and not before: its egress proxy stops first (a dead port refuses every connection), then its page and everything that
   *    hangs on it; the state is `disabled` by `revoked`. Nothing of its data, grant or files is touched.
   *  - No longer revoked: it returns to the state it had. Switched off by the user: disabled by the user. Otherwise `stopped`, its consent
   *    settled as at a start (a denied version stays disabled by consent and is not asked again) and started when it starts at startup.
   * The `sourceHold` hook's answers are applied in the same pass, the same way (a revocation wins): a plugin whose source is
   * no longer live is held by the source's cause (its proxy first, then its page; never named here), one whose source is live again returns
   * to the state it had, and a plugin held already only takes the new cause (nothing starts).
   * Returns the ids revoked now that it has not named yet at their registered version (revoked here, or registered revoked since the last
   * call: a cached revocation at a start); the notice is the caller's.
   */
  applyRevocations(): string[] {
    const out: string[] = [];
    for (const e of [...this.entries.values()]) {
      if (this.entries.get(e.id) !== e) continue; // replaced meanwhile (a listener reacted to a change)
      const source = this.sourceHoldOf(e); // read before the revocation (holdOf)
      const revoked = this.isRevoked(e);
      const hold = revoked ? 'revoked' : source;
      const was = this.held(e) ? e.disabledBy as 'revoked' | SourceHold : null;
      if (hold && !was) this.holdNow(e, hold);
      else if (!hold && was) this.lift(e, was);
      else if (hold && was !== hold) { e.token = ++this.seq; this.setState(e, 'disabled', hold); } // off already: only its cause changes
      if (!revoked) { this.named.delete(e.id); continue; }
      if (this.named.get(e.id) !== e.manifest.version) { this.named.set(e.id, e.manifest.version); out.push(e.id); }
    }
    for (const id of [...this.named.keys()]) if (!this.entries.has(id)) this.named.delete(id);
    return out;
  }

  // The proxy before the page: from the first step on, nothing the page still sends reaches a server. The same for a source's hold.
  private holdNow(e: Entry, by: 'revoked' | SourceHold): void {
    this.dropProxy(e, e.proxy);
    this.teardown(e, 'disabled', by);
    console.warn('PLUGIN_DISABLED', JSON.stringify(e.id), `(${by})`);
  }

  // Back to the state it had before the revocation or the source's hold (see applyRevocations).
  private lift(e: Entry, was: 'revoked' | SourceHold): void {
    e.token = ++this.seq;
    console.warn(was === 'revoked' ? 'PLUGIN_REVOCATION_LIFTED' : 'PLUGIN_SOURCE_LIVE', JSON.stringify(e.id));
    if (this.deps.prefs?.isDisabled(e.id)) { this.setState(e, 'disabled', 'user'); return; }
    this.setState(e, 'stopped');
    void this.settleGrant(e).then(() => this.startIfStartup(e)).catch(noop);
  }

  /**
   * After `addPluginDir` (an install, an install): settles that one plugin's grant and starts it when its activation events include `onStartup`,
   * as `startAll` does for each entry. A denied plugin is disabled by consent and never started. Throws `not_found` for an id not registered.
   * `o.fresh` (a folder plugin whose folder has no grant of its own): a grant record of the id is stale, left by another copy, so every
   * ask of this entry (and of its reloads) is an install's (`recordDeny: false`, `fresh`) until one is allowed: never the old record's grant.
   */
  async startAdded(id: string, o: { fresh?: boolean } = {}): Promise<void> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    if (o.fresh === true) e.fresh = true;
    await this.settleGrant(e);
    await this.startIfStartup(e);
  }

  /** Called when a registered plugin is replaced (reload, a new directory of the same id) or removed: what was asked about the old one is moot. */
  onDropped(fn: (id: string) => void): void { this.dropFns.push(fn); }

  /** Called on every state change of every plugin (including `disabled`, from any cause, and a new cause of it). */
  onState(fn: (id: string, state: PluginState) => void): void { this.stateFns.push(fn); }

  /**
   * The user's switch. Off: the plugin is stopped and listed as disabled (kept in the preferences). On: the flag is cleared, the
   * plugin is `stopped`, its consent is settled (a plugin whose consent is denied stays disabled, by consent) and it starts if it
   * would start at startup; otherwise it waits for its first command or service as usual. A revoked plugin, or one whose source is not
   * live: On throws `not_permitted` and changes nothing; Off is kept in the preferences and the plugin stays disabled by that cause
   * until it is lifted.
   */
  async setEnabled(id: string, on: boolean): Promise<void> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    const revoked = this.held(e);
    if (on && revoked) throw coded('not_permitted', e.disabledBy === 'revoked' ? 'plugin is revoked' : 'plugin source is not available'); // while it holds; the preference stays as it is
    this.deps.prefs?.setDisabled(id, !on);
    if (!on) {
      if (revoked) return; // kept off by the user too: when the hold is lifted it stays disabled (by the user)
      if (e.state === 'disabled') { e.token = ++this.seq; this.setState(e, 'disabled', 'user'); return; } // consent-disabled: same state, new cause
      this.teardown(e, 'disabled', 'user');
      return;
    }
    if (e.state !== 'disabled' || e.disabledBy !== 'user') return; // consent-disabled stays so until `reconsider`
    // Settle the consent while still disabled, then emit the final state once (no stopped -> disabled flicker for a denied version).
    const token = e.token;
    const g = await this.grantOf(e);
    if (e.token !== token || this.entries.get(e.id) !== e) return;
    if (g === null) { this.setState(e, 'disabled', 'consent'); console.warn('PLUGIN_DISABLED', JSON.stringify(e.id), '(consent needed)'); return; }
    this.setState(e, 'stopped');
    await this.startIfStartup(e);
  }

  /** Asks again about a denied version: clears the denial and settles the grant through the prompter. Allowed: the plugin leaves `disabled`. */
  async reconsider(id: string): Promise<void> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    if (e.state === 'disabled' && (e.disabledBy === 'user' || isHold(e.disabledBy))) return; // switched off by the user, revoked or its source not live: never asked, its stored denial stays
    this.deps.grants.clearDenied(id);
    const token = e.token;
    const g = await this.grantOf(e);
    if (e.token !== token || this.entries.get(e.id) !== e) return;
    if (g === null) { if (e.state !== 'disabled') this.teardown(e, 'disabled', 'consent'); return; } // a running plugin loses its page
    if (e.state === 'disabled' && e.disabledBy === 'consent') {
      this.setState(e, 'stopped');
      await this.startIfStartup(e);
    }
  }

  /**
   * Starts the plugin if it is not running and resolves, with the way to message it, once its page can receive. Concurrent
   * calls share one start. `why` is the use that asks for it: a plugin whose activation events name neither that command nor
   * that service (and not `onStartup`) is not started for it.
   */
  async activate(id: string, why?: Why): Promise<Sender> {
    const swapping = this.swaps.get(id);
    if (swapping) { await swapping; return await this.activate(id, why); } // its files are being replaced; what is registered after is used
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    let p = e.starting;
    for (let i = 0; i < 8; i++) {
      if (this.swaps.has(id)) return await this.activate(id, why); // an update began while this call waited
      if (e.state === 'disabled') throw coded('unavailable', 'plugin is disabled');
      if (this.entries.get(id) !== e) return await this.activate(id, why); // replaced (an update) while waiting
      if (e.state === 'running') {
        if (!this.deps.runtime.isReady(id)) {
          try { await this.deps.runtime.whenReady(id, this.readyMs); } catch {
            if (this.swaps.has(id) || this.entries.get(id) !== e) return await this.activate(id, why); // torn down for an update
            throw coded('unavailable', 'plugin is not ready');
          }
        }
        return { send: msg => this.deps.runtime.send(id, msg) };
      }
      if (!p) {
        // A plugin stopped while this call waited stays stopped; only the first look may start it.
        if (i > 0) throw coded('unavailable', 'plugin was stopped');
        if (why && !this.mayStartFor(e, why)) throw coded('unavailable', 'plugin is not activated by this');
        p = this.begin(e);
      }
      await p; // a start that was superseded returns quietly: the next round waits for the newer one, if there is one
      p = e.starting;
    }
    throw coded('unavailable', 'plugin did not start');
  }

  private mayStartFor(e: Entry, why: Why): boolean {
    const ev = e.manifest.activationEvents;
    if (ev.length === 0 || ev.includes('onStartup')) return true; // no events: loads on first use of anything it contributes
    return 'command' in why ? ev.includes(`onCommand:${why.command}`) : ev.includes(`onService:${why.service}`);
  }

  /** Stops the plugin's page now. Its registration stays: a later use starts it again. */
  stop(id: string): void {
    const e = this.entries.get(id);
    if (e) this.teardown(e);
  }

  /** Idle plugin: the page is torn down like `stop`, the registration and its contributions stay, and the next use starts it again. */
  suspend(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.deps.onSuspending?.(id);
    this.teardown(e, 'suspended');
    this.deps.onSuspended?.(id);
  }

  /**
   * Suspends the running plugins that `tracker` reports idle, that `isHeld` does not hold, whose view is not visible and that do
   * not declare `background: true`. Returns the ids suspended. Plugins that are starting, stopped or disabled are not looked at.
   */
  suspendIdle(tracker: IdleTracker, isHeld: (id: string) => boolean, viewVisible: (id: string) => boolean): string[] {
    const candidates = [...this.entries.values()].filter(e => e.state === 'running' && !this.keepsRunning(e) && !viewVisible(e.id)).map(e => e.id);
    const ids = tracker.idle(candidates, isHeld);
    for (const id of ids) this.suspend(id);
    return ids;
  }

  /** The page cannot be restarted (the runtime gave up): the plugin is stopped and the next use starts it afresh. */
  gone(id: string): void { this.stop(id); }

  /** Re-reads the plugin from its directory (an update) and starts it again. */
  async reload(id: string): Promise<void> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    const r = inspectPluginDir(path.dirname(e.dir), path.basename(e.dir), e.found.strict, e.found.folder === true);
    // A refused reload leaves nothing registered: the old manifest must not start over a directory that no longer passes.
    if (r === null || 'refused' in r || r.manifest.id !== id) { this.unregister(e); throw coded('bad_manifest', 'plugin.json: not loadable'); }
    const code = this.register(r);
    if (code !== null) { this.unregister(e); throw coded(code === 'service_conflict' ? 'service_conflict' : 'bad_manifest', 'plugin is not loadable'); }
    await this.activate(id);
  }

  list(): { id: string; state: PluginState }[] {
    return [...this.entries.values()].map(e => ({ id: e.id, state: e.state }));
  }

  /** Each registered plugin's state, `background` flag and, for a background plugin, whether its manifest lets memory pressure suspend it (the memory-pressure check). */
  snapshot(): { id: string; state: PluginState; background: boolean; releasable: boolean }[] {
    return [...this.entries.values()].map(e => ({ id: e.id, state: e.state, background: this.keepsRunning(e), releasable: this.keepsRunning(e) && e.manifest.suspendUnderPressure === true }));
  }

  state(id: string): PluginState | undefined { return this.entries.get(id)?.state; }

  /**
   * Stops the plugin (its egress proxy, its page and everything that hangs on it, as `stop`) and resolves once no page of it is still closing.
   * Its registration stays. An unknown plugin: only the pending closes are waited for.
   */
  async stopAndWait(id: string): Promise<void> {
    const e = this.entries.get(id);
    if (e) { this.dropProxy(e, e.proxy); await Promise.resolve(this.teardown(e)).catch(noop); }
    await this.closed(id);
  }

  /**
   * Replaces the files of the registered plugin `id` with an update, in place. In order: the plugin is stopped and every page of it has
   * closed (`stopAndWait`); `swap` puts the new folder at the plugin's path; the new folder is scanned and registered in place of the old entry
   * (the same checks as a scan: `admit`, `skip`, the services). A `swap` that throws leaves the old entry registered. A new folder the registry
   * refuses is undone with the swap's `rollback()` and the old version is registered again (it stays registered when the refusal came before
   * it was touched); the call then throws `bad_manifest` (or `service_conflict`). The plugin starts again when it was running or starting (or
   * `o.restart`: a caller that stopped it itself), whichever folder it ends on; a revoked plugin whose new version is not revoked is settled and
   * started as a lifted revocation is. While this runs, `activate` of the id waits for it and then uses whatever is registered: never the old
   * files after the swap, never two copies. A second call for the same id while one runs throws `unavailable`.
   * `o.failed`: runs once when the call is about to throw after the plugin was stopped (the swap threw, or the new folder was refused), BEFORE
   * the old version starts again: a reviewed update takes back the grant its prompt wrote for the new version there, so the old version's start
   * never reads it (read against the new grant, the old version's start could fire the reset). A throw of it is logged.
   */
  async replaceFiles(id: string, swap: () => Promise<{ rollback(): void | Promise<void> }>, o: { restart?: boolean; failed?: () => void | Promise<void> } = {}): Promise<void> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    if (this.swaps.has(id)) throw coded('unavailable', 'the plugin is being updated');
    let done!: () => void;
    const marker = new Promise<void>(r => { done = r; });
    this.swaps.set(id, marker);
    const finish = (): void => { if (this.swaps.get(id) === marker) this.swaps.delete(id); done(); };
    const live = o.restart === true || e.state === 'running' || e.state === 'starting';
    const wasRevoked = this.held(e); // revoked or its source not live
    const startAgain = async (): Promise<void> => {
      const now = this.entries.get(id);
      if (!now || now.state === 'disabled') return;
      if (live) { await this.activate(id).catch(err => { if ((err as { held?: unknown })?.held !== true) console.error('PLUGIN_NOT_LOADED', JSON.stringify(id), codeOf(err)); }); return; } // a held plugin is no failure: the owner's replay starts it (PLUGIN_HELD_FOR_DELETE was logged by `run`)
      if (wasRevoked && now !== e) { await this.settleGrant(now); await this.startIfStartup(now); } // the fix of a revoked version: as `lift`
    };
    const failed = async (): Promise<void> => {
      try { await o.failed?.(); } catch (err) { console.error('PLUGIN_UPDATE_UNDO_FAILED', JSON.stringify(id), codeOf(err)); }
    };
    let undo: { rollback(): void | Promise<void> };
    try {
      await this.stopAndWait(id);
      undo = await swap();
    } catch (err) {
      await failed(); // before finish(): an activate waiting for the swap must not read the grant it takes back
      finish();
      await startAgain(); // nothing was replaced: the old files run again as they did
      throw err;
    }
    const code = this.registerAt(e, id);
    if (code !== null) {
      console.error('PLUGIN_NOT_LOADED', JSON.stringify(id), code);
      let back = true;
      try { await undo.rollback(); } catch (err) { back = false; console.error('PLUGIN_UPDATE_ROLLBACK_FAILED', JSON.stringify(id), codeOf(err)); }
      const cur = this.entries.get(id);
      if (!back) { if (cur) this.unregister(cur); } // the folder is in no known state: nothing of it runs (the journal is finished at the next start)
      else if (cur !== e) { // the old entry was let go (a refusal after the teardown): the old folder is registered again
        const again = this.registerAt(e, id);
        if (again !== null) { const left = this.entries.get(id); if (left) this.unregister(left); console.error('PLUGIN_NOT_LOADED', JSON.stringify(id), again); }
      }
      await failed();
      finish();
      await startAgain();
      throw coded(code === 'service_conflict' ? 'service_conflict' : 'bad_manifest', 'the new files are not loadable');
    }
    this.swappedOut.add(e);
    finish(); // before the start: an activate waiting for the swap shares it
    await startAgain();
  }

  // Scans the folder of `e` again and registers what is there now: null, or the refusal code (nothing registered for it then).
  private registerAt(e: Entry, id: string): string | null {
    const r = inspectPluginDir(path.dirname(e.dir), path.basename(e.dir), e.found.strict, e.found.folder === true);
    if (r === null) return 'bad_manifest';
    if ('refused' in r) return r.refused.code;
    if (r.manifest.id !== id) return 'bad_manifest';
    return this.register(r);
  }

  /** The plugin's directory as scanned (the uninstall guard checks it); undefined for an unknown plugin. */
  dirOf(id: string): string | undefined { return this.entries.get(id)?.dir; }

  /**
   * The plugin is stopped and unregistered (page, overlays, hotkeys, services, contributions), and the call answers once its page is
   * destroyed and no close of it is pending, so a wipe or a delete that follows cannot meet a live page. Idempotent: an unknown plugin is done.
   */
  async remove(id: string): Promise<void> {
    const e = this.entries.get(id);
    if (e) { this.deps.contributions.clearTexts(id); this.unregister(e); }
    await this.closed(id);
  }

  /** The manifest asks to keep running with no view and the user has not revoked it: the effective `background`. */
  private keepsRunning(e: Entry): boolean {
    return e.manifest.background === true && this.deps.grants.get(e.id)?.revoked?.includes('background') !== true;
  }

  /**
   * Takes one part of the plugin's grant back. A Characters revoke wipes first (the reset's filter). A running plugin is loaded again with the
   * narrowed grant, once (a Background revoke changes no page, so it only stops the plugin from outliving its view). Throws `bad_params` for a
   * kind that is not revocable or that the manifest does not declare, `not_found` for an unknown plugin, and `unavailable` when the permissions
   * file cannot keep the change: then nothing was changed, the plugin is not loaded again (unless a wipe had stopped it) and `notSaved` hears it.
   */
  async revoke(id: string, kind: RevokeKind, opts?: RevokeOpts): Promise<void> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    if (!isRevokeKind(kind)) throw coded('bad_params', 'kind');
    const wipe = this.wipeHooks(e, 'revoke');
    try { await revokeGrant(this.deps.grants, e.manifest, kind, wipe.hooks, { ...opts, builtIn: this.isBuiltIn(id), firstPartyExempt: this.firstPartyExempt(id) }); }
    catch (err) {
      if (isNotSaved(err)) { console.warn('PLUGIN_REVOKE_NOT_SAVED'); try { this.deps.notSaved?.(id); } catch { /* the notice must not hide the refusal */ } }
      if (wipe.torn()) await this.restart(id, true); // stopped for a wipe and refused after it: the old grant stands, so the plugin runs again
      throw err;
    }
    if (kind !== 'background') await this.restart(id, wipe.torn());
  }

  /**
   * Plugin API 1.22.0 `window.onClosed`: the plugin's own window is gone for the user (closed by the user, or dropped after its page gave up; PopoutManager calls
   * this). Its main page hears `window.closed` (`{}`), and only that
   * plugin's page; no permission is needed (`window` is always granted). A plugin with no ready page (stopped, starting, unknown) hears nothing, now or later.
   * API 1.23.0: every gesture grant the plugin gave as a consumer ends first, whatever its page's state (a page that is not ready still had a window), so a
   * provider's next Claude Code turn on it is refused; and its gesture credits go, so the press that closed the window cannot pay for a new grant.
   */
  windowClosed(id: string): void {
    try { this.deps.gestureGrants.forgetConsumer(id); } catch { /* the store is pure; the event below must still go */ }
    try { this.deps.forgetPresses(id); } catch { /* the same */ }
    if (!this.entries.has(id) || !this.deps.runtime.isReady(id)) return;
    try { this.deps.runtime.send(id, { event: 'window.closed', data: {} }); } catch { /* the page went away meanwhile: nothing to tell */ }
  }

  /** The wipe hooks of a revoke or an Allow: the page is stopped before the data goes (a write during the clear must not outlive the reset's filter). */
  private wipeHooks(e: Entry, mode: WipeMode): { hooks: GrantHooks | undefined; torn: () => boolean } {
    let torn = false;
    const reset = this.deps.resetPlugin, owner = this.deps.owner?.();
    if (!reset && !owner) return { hooks: undefined, torn: () => false };
    const stopPage = async (): Promise<void> => { if (e.state === 'running' || e.state === 'starting') { torn = true; await this.teardown(e); } await this.closed(e.id); };
    const hooks: GrantHooks = { beforeWipe: stopPage };
    if (reset) hooks.wipe = prompted => reset(e.id, prompted, mode);
    if (owner) {
      hooks.ownerDelete = m => owner.revoke(e.id, m === 'file');   // the page is stopped (beforeWipe); the layer restarts nothing here, `revoke` and `allow` do
      hooks.narrow = async keep => { await stopPage(); await owner.narrow(e.id, keep, { restart: false }); };   // the hook stops the page itself
    }
    return { hooks, torn: () => torn };
  }

  /** Whether the plugin's page may be up right now. `starting` counts, except while its own grant decision runs a wipe or a narrow delete (its page was stopped for it: stopping again would supersede the start). */
  isLive(id: string): boolean {
    const st = this.entries.get(id)?.state;
    return st === 'running' || (st === 'starting' && !this.wiping.has(id));
  }

  /** Built-in by the host's own rule (deps.builtIn); a throwing or absent rule means not built-in. */
  private isBuiltIn(id: string): boolean { try { return this.deps.builtIn?.(id) === true; } catch { return false; } }

  /**
   * Whether the registered plugin is the official first-party install of an id on FIRST_PARTY_ALLOWLIST
   * (firstpartyallow.ts). It counts for `chatlogs` and `chat`, the `data` condition and the `firstParty` mark of the service attestation (API 1.32.0), never as built-in. The ids are those on that list (Intel, Industry and Thera). The entry's verdict (firstPartyOf),
   * so every read of one entry answers alike: the start's grant, Revoke and Allow, the dispatcher, the chat rule of every batch, the page's namespaces and the service attestation.
   */
  firstPartyExempt(id: string): boolean { return this.entries.get(id)?.firstPartyExempt === true; }

  /**
   * The verdict of a plugin about to be registered, decided once: its install record (`originOf`) against the identity the scan
   * took of the folder (`f.dev`, `f.ino`: the folder the entry serves, checked again at a start, sameDirAsScanned), never an lstat of the folder at a later read,
   * so a transient failure there cannot make one read of the entry disagree with another. Every record write comes before the registration it is for (the
   * installer's moveIn, the update swap, applyAtStart and the swap repair, the refused-update restore), so a changed record means a new entry and a new verdict.
   * Only an entry of the installed root qualifies: not a bundled or fixture root (`strict` false) and not a developer folder, which is strict too but lives elsewhere
   * (its identity is never the one the record of <installed>/<id> names). Fails closed: no hook, a throw, no record or a busy one, another identity or version.
   * The record check is the folder's device, inode and version, not a check of the folder's files.
   */
  private firstPartyOf(f: Found): boolean {
    const of = this.deps.originOf;
    if (!of || f.strict !== true || f.folder === true) return false;
    return isFirstPartyExempt(f.manifest.id, () => of(f.manifest.id, f.manifest, { strict: f.strict, dev: f.dev, ino: f.ino }));
  }

  /**
   * Asks again for the revoked `kinds` through the permission prompt. 'granted': the parts are back (a running plugin loads again);
   * 'kept': the user said no, so they stay revoked and the plugin keeps running as before (never the turn-off path of a denied escalation).
   * A plugin the marketplace revoked: `not_permitted`, nothing asked, nothing changed.
   */
  async allow(id: string, kinds: RevokeKind[]): Promise<'granted' | 'kept'> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    if (!Array.isArray(kinds) || !kinds.every(isRevokeKind)) throw coded('bad_params', 'kinds');
    if (this.held(e)) throw coded('not_permitted', 'plugin is revoked'); // nothing is asked while it holds
    const wipe = this.wipeHooks(e, 'reset');
    const was = this.deps.grants.get(id)?.revoked ?? [];
    const r = await allowGrant(this.deps.grants, this.deps.prompter, e.manifest, this.deps.services.providersFor(e.manifest), kinds, wipe.hooks, this.isBuiltIn(id), this.firstPartyExempt(id));
    if (r === 'kept' && wipe.torn()) await this.restart(id, true); // only a reset that failed after the stop gets here with the page torn down
    if (r === 'granted' && (wipe.torn() || kinds.some(k => k !== 'background' && was.includes(k)))) await this.restart(id, wipe.torn());
    return r;
  }

  /**
   * Optional permissions: asks for optional items through an optional-only prompt (grants.allowOptional). `by` is who asked, and the caller
   * passes a literal: 'user' for a Privacy switch, 'plugin' for permissions.request; it is never read from a page's or a plugin's params. 'granted': the items
   * are in the grant (a live plugin loads again with them; nothing is asked or reloaded when they were granted already). 'kept': a No, or a reset that failed
   * after the stop (then the plugin runs again). A plugin the marketplace revoked: `not_permitted`, nothing asked.
   */
  async allowOptional(id: string, items: OptionalSet, by: 'user' | 'plugin'): Promise<'granted' | 'kept'> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    if (by !== 'user' && by !== 'plugin') throw coded('bad_params', 'by');
    if (this.held(e)) throw coded('not_permitted', 'plugin is revoked'); // nothing is asked while it holds
    const wipe = this.wipeHooks(e, 'reset');
    const was = JSON.stringify(this.deps.grants.get(id)?.granted);
    const r = await allowOptionalGrant(this.deps.grants, this.deps.prompter, e.manifest, this.deps.services.providersFor(e.manifest), items, wipe.hooks, by);
    if (r === 'kept' && wipe.torn()) await this.restart(id, true); // a reset that failed after the stop: the old grant stands, so the plugin runs again
    if (r === 'granted' && (wipe.torn() || JSON.stringify(this.deps.grants.get(id)?.granted) !== was)) await this.restart(id, wipe.torn());
    return r;
  }

  /**
   * Optional permissions: switches optional items off (grants.declineOptional): they leave the grant and join `declined`, with no question and no wipe, and a
   * live plugin loads again without them. Like a revoke it takes a way out away, so it is not refused for a plugin the marketplace revoked (which stays off).
   * A change the permissions file cannot keep is refused `unavailable`: nothing changed, nothing restarted, and `notSaved` hears it.
   */
  async declineOptional(id: string, items: OptionalSet): Promise<void> {
    const e = this.entries.get(id);
    if (!e) throw coded('not_found', 'plugin');
    try { await declineOptionalGrant(this.deps.grants, e.manifest, items); }
    catch (err) {
      if (isNotSaved(err)) { console.warn('PLUGIN_DECLINE_NOT_SAVED'); try { this.deps.notSaved?.(id); } catch { /* the notice must not hide the refusal */ } }
      throw err;
    }
    await this.restart(id, false);
  }

  // Loads the plugin again with the new grant, when it was live (or was stopped for a wipe). The grant change stands whatever the start does,
  // so a failed start is logged by code and does not fail the revoke.
  private async restart(id: string, torn: boolean): Promise<void> {
    const st = this.entries.get(id)?.state;
    if (!torn && st !== 'running' && st !== 'starting') return;
    try { await this.reload(id); } catch (err) { console.warn('PLUGIN_RELOAD_FAILED', codeOf(err)); }
  }


  /** The registered plugin's manifest (a copy is not made: callers read it only). */
  manifestOf(id: string): Readonly<ManifestV1> | undefined { return this.entries.get(id)?.manifest; }

  /**
   * True when the plugin was registered from a scanned root that is not the installed one (a built-in or fixture root, never the installed
   * root and never a dev folder: both are strict). The host's `data` rule uses it with the caller's own `isBuiltIn(id)` (main.ts).
   */
  fromBundledRoot(id: string): boolean { return this.entries.get(id)?.found.strict === false; }

  /** The proxy of a running plugin (test hooks read its counters). */
  proxyOf(id: string): ProxyLike | undefined { return this.entries.get(id)?.proxy; }

  // ---- internals ---------------------------------------------------------------------------------------------------

  // Ends the plugin's page and everything that hangs on it; the registration stays. Takes a new token, so a start still in
  // progress finds itself superseded at its next await and undoes its own work.
  private teardown(e: Entry, to: PluginState = 'stopped', by?: DisabledBy): void | Promise<void> {
    e.token = ++this.seq;
    e.starting = undefined;
    const gone = this.stopPage(e.id);
    this.dropProxy(e, e.proxy);
    this.deps.services.providerGone(e.id);
    this.deps.services.forgetConsumer(e.id);
    this.deps.idle?.forget(e.id);
    if (e.state !== 'disabled' || to === 'disabled') this.setState(e, to, by);
    return gone;
  }

  // Stops the runtime's page of `id` and keeps its close pending until the page is destroyed. Only the call that closes a live page gets a
  // promise from the runtime; the pending map is what every later wipe waits on, whichever entry it holds.
  private stopPage(id: string): void | Promise<void> {
    const gone = this.deps.runtime.stop(id);
    if (!gone) return gone;
    const prev = this.closes.get(id);
    const all = (prev ? Promise.all([prev, gone]).then(noop) : Promise.resolve(gone)).catch(noop);
    const p = all.then(() => { if (this.closes.get(id) === p) this.closes.delete(id); });
    this.closes.set(id, p);
    return gone;
  }

  /** Resolves once no page of `id` is still closing (never rejects). */
  private async closed(id: string): Promise<void> {
    for (let p = this.closes.get(id); p; p = this.closes.get(id)) await p;
  }

  // The plugin is gone until a rescan or reload passes: stopped, and its providers and contributions are unregistered.
  private unregister(e: Entry): void {
    this.teardown(e);
    this.dropped(e.id);
    this.deps.services.removeProvider(e.id);
    this.deps.contributions.remove(e.id);
    if (this.entries.get(e.id) === e) this.entries.delete(e.id);
  }

  // The one place a state changes: listeners hear every real transition, in order. `by` names the cause of `disabled`.
  private setState(e: Entry, state: PluginState, by?: DisabledBy): void {
    const was = e.state, wasBy = e.disabledBy;
    e.state = state;
    // A switched-off plugin is no listed service provider; stopped, starting or suspended it is: a call starts it.
    this.deps.services.setSwitchedOff(e.id, state === 'disabled');
    e.disabledBy = state === 'disabled' ? by ?? e.disabledBy : undefined;
    if (was === state && wasBy === e.disabledBy) return; // a new cause of `disabled` is a change too
    for (const fn of this.stateFns) try { fn(e.id, state); } catch { /* a listener must not stop the registry */ }
  }

  private dropped(id: string): void {
    for (const fn of this.dropFns) try { fn(id); } catch { /* a listener must not stop the registry */ }
  }

  private dropProxy(e: Entry, p: ProxyLike | undefined): void {
    if (!p) return;
    p.stop();
    if (e.proxy === p) e.proxy = undefined;
  }

  private begin(e: Entry): Promise<void> {
    const token = ++this.seq;
    e.token = token;
    if (e.state !== 'disabled') this.setState(e, 'starting');
    const p = e.tail.then(() => this.run(e, token));
    e.tail = p.catch(noop);
    e.starting = p;
    void p.catch(noop).then(() => { if (e.starting === p) e.starting = undefined; });
    return p;
  }

  // The reset wipe waits for every page of the plugin that is still closing.
  // A decision of a version whose files are being replaced, or were (an update), is no longer current: it asks and writes nothing.
  private async grantOf(e: Entry, batch = false): Promise<Granted | null> {
    const reset = this.deps.resetPlugin;
    const current = (): boolean => !this.swaps.has(e.id) && !this.swappedOut.has(e);
    const fresh = e.fresh === true ? { recordDeny: false, fresh: true } : {}; // an install's ask; a Deny writes nothing and keeps it fresh
    try {
      const owner = this.deps.owner?.();
      const during = async <T>(fn: () => Promise<T>): Promise<T> => { this.wiping.add(e.id); try { return await fn(); } finally { this.wiping.delete(e.id); } };
      const hooks: GrantHooks | undefined = reset || owner ? {
        ...(reset ? { wipe: async (prompted: boolean) => { await this.closed(e.id); await during(() => reset(e.id, prompted)); } } : {}),
        ...(owner ? { narrow: async (keep: number[] | 'none') => { await this.closed(e.id); await during(() => owner.narrow(e.id, keep, { restart: false })); } } : {}),   // no page is up at a start, a prompt or an update
      } : undefined;
      const g = await ensureGrant(this.deps.grants, this.deps.prompter, e.manifest, this.deps.services.providersFor(e.manifest), hooks, { ...this.askOf(e), current, ...fresh, ...(batch ? { batch: true as const } : {}) });
      if (g !== null) e.fresh = undefined;
      return g;
    } catch { return null; }
  }

  /**
   * Where a registered plugin came from, as its grant requests say it. The kind only: never the index it is bound to (sourceIndexOf reads
   * the install record and the source store; every Settings > Plugins row reads this).
   */
  sourceOf(id: string): PluginSource | undefined {
    const e = this.entries.get(id);
    return e === undefined ? undefined : this.kindOf(e);
  }

  /** The `sourceOf` dep's answer for the entry (`manual` when it throws or answers anything else); undefined without the dep. */
  private kindOf(e: Entry): PluginSource | undefined {
    const of = this.deps.sourceOf;
    if (!of) return undefined;
    try { const s = of(e.id, e.manifest, e.found.strict); if (s === 'bundled' || s === 'market') return s; } catch { /* manual: never "signed" by mistake */ }
    return 'manual';
  }

  private askOf(e: Entry): GrantAsk {
    let builtIn = false;
    try { builtIn = this.deps.builtIn?.(e.id) === true; } catch { /* not built-in */ }
    const fp = this.firstPartyExempt(e.id) ? { firstPartyExempt: true } : {}; // the install record's verdict, its own input
    const source = this.kindOf(e);
    if (source === undefined) return { ...(builtIn ? { builtIn } : {}), ...fp };
    let sourceIndex: SourceIndex | undefined;
    if (source === 'market' && this.deps.sourceIndexOf) { try { sourceIndex = this.deps.sourceIndexOf(e.id); } catch { sourceIndex = undefined; } } // the host names the index
    // The guard grants.ts reads for a bundled plugin, with the providers and `provides` the prompt draws its lines with.
    const guard = source === 'bundled'
      ? { preGrantable: (whole: Granted) => preGrantable(whole, { providers: this.deps.services.providersFor(e.manifest), provides: (e.manifest.contributes.services?.length ?? 0) > 0 }) } : {};
    return { source, ...(builtIn ? { builtIn } : {}), ...fp, ...(sourceIndex ? { sourceIndex } : {}), ...guard };
  }

  // A plugin whose consent is denied is listed as disabled and never gets a view. `batch`: the caller's hint (only startAll passes true), never set here.
  private async settleGrant(e: Entry, batch = false): Promise<void> {
    if (e.state === 'disabled' && (e.disabledBy === 'user' || isHold(e.disabledBy))) return; // never asked (a revoked plugin: no prompt; nor one whose source is not live)
    const token = e.token;
    const g = await this.grantOf(e, batch);
    if (e.token !== token || this.entries.get(e.id) !== e) return;
    if (g === null) { this.setState(e, 'disabled', 'consent'); console.warn('PLUGIN_DISABLED', JSON.stringify(e.id), '(consent needed)'); }
  }

  private heldForDelete(id: string): boolean {
    try { return this.deps.owner?.()?.blocked(id) === true; } catch { return true; }   // an unreadable record: hold (fail closed)
  }

  // One start. After every await a superseded token undoes its own work and returns.
  private async run(e: Entry, token: number): Promise<void> {
    const cur = (): boolean => e.token === token && this.entries.get(e.id) === e;
    if (!cur()) return;
    // A page left over from an earlier start is gone before this one begins. The runtime answers a second stop of the same page with nothing, so the
    // wipe waits on the registry's pending closes (`closes`), which hold every page of this plugin that is still closing.
    this.stopPage(e.id);
    this.dropProxy(e, e.proxy);
    // A plugin with a delete owed (a character removed, a selection narrowed, a revoke or a reset not finished) is never started: it would read what the user took away.
    // Every start goes through here: the first scan, `begin`, a restart after a revoke or Allow, the update swap and a dev reload.
    if (this.heldForDelete(e.id)) {
      if (e.state !== 'disabled') this.setState(e, 'stopped');
      console.warn('PLUGIN_HELD_FOR_DELETE', JSON.stringify(e.id));
      throw Object.assign(coded('unavailable', 'a data delete is owed for the plugin'), { held: true }); // still `unavailable` to every caller; only the startup path tells the hold apart
    }
    const granted = await this.grantOf(e);
    if (!cur()) return;
    if (granted === null) {
      this.setState(e, 'disabled', 'consent');
      console.warn('PLUGIN_DISABLED', JSON.stringify(e.id));
      throw coded('unavailable', 'plugin is disabled');
    }
    this.setState(e, 'starting');
    const eg = this.deps.egress?.(e.id) ?? { mode: 'allow' as EgressMode, watches: [] as string[] };
    let proxy: ProxyLike | undefined;
    let proxyPort: number | null = null;
    if (eg.mode === 'allow' || eg.mode === 'deny') {
      proxy = this.deps.proxyFactory(e.id, eg.mode, granted, e.manifest);
      for (const w of eg.watches) proxy.watch(w);
      try { proxyPort = await proxy.start(); }
      catch {
        proxy.stop();
        if (!cur()) return;
        this.setState(e, 'stopped');
        console.error('PLUGIN_NOT_LOADED', e.id, 'egress setup failed');
        throw coded('unavailable', 'plugin could not be started');
      }
      if (!cur()) { proxy.stop(); return; } // superseded while the proxy started: it never served anything
      e.proxy = proxy;
    }
    if (!sameDirAsScanned(e.found)) { // swapped for a link or another directory since the scan
      this.dropProxy(e, proxy);
      this.setState(e, 'stopped');
      console.error('PLUGIN_NOT_LOADED', JSON.stringify(e.id), 'directory changed since the scan');
      throw coded('unavailable', 'plugin could not be started');
    }
    try {
      await this.deps.runtime.start({ id: e.id, dir: e.dir, real: e.found.real, native: e.found.native, dev: e.found.dev, ino: e.found.ino, strict: e.found.strict, ...(e.found.folder ? { folder: true as const } : {}), manifest: e.manifest, granted }, { egress: { mode: eg.mode, proxyPort }, isCurrent: cur });
    } catch (err) {
      this.stopPage(e.id);
      this.dropProxy(e, proxy);
      if (!cur()) return;
      this.setState(e, 'stopped');
      console.error('PLUGIN_NOT_LOADED', e.id, startFailure(err));
      throw coded('unavailable', 'plugin could not be started');
    }
    if (!cur()) { this.stopPage(e.id); this.dropProxy(e, proxy); return; }
    this.setState(e, 'running');
    this.deps.idle?.touch(e.id); // a plugin that never calls the API is idle from the moment it is ready
  }
}

// ---- watching ------------------------------------------------------------------------------------------------------

export type DirWatcher = { on(event: 'error', fn: (e: unknown) => void): unknown; close(): void };
/**
 * Watches a plugin directory (dev reload). Returns the stop function. Test builds only by default: in a product build nothing is
 * watched and the result is a no-op, unless `enabled` is passed (the developer folder plugin, behind its developer setting). The watcher gets an 'error' listener: on Windows deleting
 * the watched directory emits EPERM as 'error', which without a listener is an uncaught exception in the main process. The error
 * is logged by code only and the watcher closed. A watcher that cannot even be created (ENOSPC: no inotify watches left) is
 * logged by code and also leaves a no-op stop.
 */
export function watchDir(dir: string, onChange: () => void, watchImpl: (dir: string, fn: () => void) => DirWatcher =
  (d, fn) => fs.watch(d, { recursive: true }, fn), enabled: boolean = TEST_BUILD): () => void {
  if (!enabled) return () => {};
  const watchCode = (e: unknown): string => (typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : 'error');
  let w: DirWatcher;
  try { w = watchImpl(dir, onChange); }
  catch (e) { console.warn('plugin watcher not started', watchCode(e)); return () => {}; }
  w.on('error', e => {
    console.warn('plugin watcher stopped', watchCode(e));
    try { w.close(); } catch { /* already closed */ }
  });
  return () => { try { w.close(); } catch { /* already closed */ } };
}
