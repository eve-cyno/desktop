// The archive installer. One run per id at a time; every check passes before the next step uses the bytes:
//  1. preconditions: installGate (a verified index, not stale, no failed verify or rollback since), the id listed and not a Windows device
//     name, not bundled (`built_in`), no pending uninstall and nothing of the id installed (`busy`), the newest version whose engines
//     admit HOST_API (`incompatible_api`) and not revoked, the names rule (`reserved_name`), room for a theme package (`theme_full`), and
//     room on disk for the archive plus 16 MiB;
//  2. downloadVerified (the listing's size and SHA-256) into <plugins>/staging/<random>/archive.zip; the file is read back with its cap and
//     hashed again, so the bytes used are the bytes checked;
//  3. readZip and the root layout; room for the unpacked size plus 16 MiB; extractTo staging/<random>/<id>/;
//  4. parseManifest of the staged plugin.json, compared with the listing (id, version, name, author, engines and permissions, both sides
//     normalised the same way first: `listing_mismatch`), then the loader's own checks of the staged folder (steps 3 and 4 after readZip:
//     market/stagecheck.ts, which scripts/index-verify.mjs --archives runs too);
//  5. the prompt on the staged manifest (`source: 'market'`, `recordDeny: false`: a Deny writes no grant record; the request carries the
//     staged manifest, which the product's prompt view is built from; `fresh`: nothing of the id is registered, so a grant record of it is
//     stale and the ask is an install's, with no previous version, the record deciding only the data reset); a prompt that could not be shown
//     fails the install `unavailable`;
//  6. Allow: the preconditions once more (the index, a revocation, an uninstall or a folder of the id may have come during the prompt), then
//     one rename into <installed>/<id> (never a copy: a rename across file systems is refused `disk`), the install record with the identity
//     the folder had before the rename (records.ts dirIdentity), addPluginDir, and the start per its activation events (startAdded).
// Nothing is under the installed root before Allow. A failure after the rename moves the folder back to staging, removes the record and
// takes the grant back; the staging folder goes in every case. A theme listing has no prompt: the two files' bytes go to
// ThemePackages.addBytes. Staging is <userData>/plugins/staging, the sibling of the installed root (the swap's layout, swap.ts); an
// installed root elsewhere (a test seam's temp folder) installs nothing, and nothing outside <userData>/plugins is ever cleaned.
// recover() at start, before any plugin is registered: a journaled swap is finished (recoverSwap); then every staging entry goes except the
// staged updates market/state.json names, and the grant of an install cut short after Allow goes with its entry when nothing of the
// id is installed, bundled or staged. When recoverSwap throws, or state.json cannot be read (held by another process, or corrupt),
// the staging folder is left exactly as it is.
// stage() and stageTheme() (an update's steps 2 to 4): the version must be the verified catalog's own entry of the listing (by version,
// archive URL, size and SHA-256), and that entry is what is fetched; anything else is `not_found` with no request.
// install(id, sourceId) installs from a private source instead of the official index. Its client's verified catalog and
// its own gate (per source) decide step 1; only a plugin listing installs from it (theme packages come only from the official index); the
// version's archive URL must be under the source's prefix (the folder of its index URL) and is fetched with the source's download
// (MarketSources.downloadFor: publicOnly); the listing is never first-party, whatever its catalog claims, so the names rule and the
// record see false; the revocations asked are the official index's and that source's (revocationOf `from`). The prompt names the source by
// its name (`sourceIndex`); a source whose name cannot be read when the prompt would open ends the install `not_found`, nothing asked.
// After Allow the source is read again: a source removed meanwhile ends the install `not_found`, and the record binds the plugin to the source as it is then (records.ts:
// its id, index URL and pinned keys). One install of an id at a time from one index: a second call for another index while one runs is `busy`.
// For privacy: after step 1 passed, an install from a private source checks the source first (sources.verifyNow); a head that
// fails (or update checks off) ends it `offline` with no archive request, else step 1 runs again on the catalog that check verified. The
// official index's install reads its held catalog as before.
// Log lines: `INSTALL <id> <phase> [<code>|<version>]` and `INSTALL <what> <code>`; never a path, a URL or a value from an archive.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as semver from 'semver';
import type { downloadVerified } from '../fetchbounded';
import type { OwnerDeletes } from '../ownerdelete';
import { ensureGrant, forgetGrant } from '../grants';
import type { GrantHooks, GrantRecord, GrantStore, PermissionPrompter, Providers, SourceIndex } from '../grants';
import { HOST_API, isPluginId, readRegularFile } from '../manifest';
import type { ManifestV1 } from '../manifest';
import type { PluginRegistry } from '../loader';
import { parsePackage } from '../themes/package';
import type { ThemePackages } from '../themes/packages';
import { MarketStateFile } from './client';
import type { MarketClient } from './client';
import { ARCHIVE_IDLE_MS, themeListingDifference } from './indexformat';
import type { Listing, ListingVersion, Revocation } from './indexformat';
import { nameAllowed } from './names';
import { isFirstPartyExempt } from '../firstpartyallow';
import { dirIdentity } from './records';
import type { InstallRecords } from './records';
import { recordSourceOf, sourcePrefix } from './sources';
import type { PrivateSource } from './sources';
import { checkStagedPlugin, refusalCode } from './stagecheck';
import { productSwapFs, recoverSwap } from './swap';
import type { SwapFs } from './swap';
import { isDeviceNameId, readZip } from './zipread';
import type { ZipEntry, ZipRefusal } from './zipread';

export type InstallError = 'busy' | 'not_found' | 'not_allowed' | 'built_in' | 'revoked' | 'offline' | 'unavailable' | 'too_large'
  | 'hash_mismatch' | 'archive' | 'listing_mismatch' | 'incompatible_api' | 'reserved_name' | 'theme_full' | 'disk';
export type InstallState = { id: string } & (
  | { phase: 'downloading'; received: number; total: number } | { phase: 'checking' } | { phase: 'prompt' } | { phase: 'installing' }
  | { phase: 'installed'; version: string } | { phase: 'denied' } | { phase: 'failed'; error: InstallError; detail?: ZipRefusal });
/**
 * `fs`: the renames and removals (a seam for tests); the product's is productSwapFs (busy-retried on Windows, never a copy).
 * `resetPlugin`: the data wipe of what an earlier copy of the id left, by the staged manifest (PluginHost.resetStaged); the grant
 * request runs it when the prompt announced a reset (the grant record left by that copy could see names, the staged one can send out).
 */
/** The private sources an install can come from (market/sources.ts MarketSources). */
export type InstallSources = {
  /** The client of a private source: its verified catalog and its own gate (per source); undefined for a source without one. */
  client(sourceId: string): Pick<MarketClient, 'catalog' | 'installGate'> | undefined;
  /** The source as its client has it: its index URL (the archives' prefix) and its pinned keys, which the install record keeps; its name, which the install prompt shows. */
  source(sourceId: string): Pick<PrivateSource, 'id' | 'name' | 'indexUrl' | 'keys'> | undefined;
  /** The archive download of that source (publicOnly). */
  downloadFor(sourceId: string): typeof downloadVerified;
  /** One check of that source now that must verify its list (MarketSources.verifyNow): an install from it asks for no archive otherwise. */
  verifyNow(sourceId: string): Promise<boolean>;
};
export type InstallerDeps = {
  userData: string; installedDir: string; client: Pick<MarketClient, 'catalog' | 'installGate'>;
  /**
   * The revocation that covers `version` of `id` (revocation.ts): `from` is the index the install comes from (null: the official one, a
   * private source's id), so that source's revocations count too; absent, the index the installed plugin is bound to.
   */
  revocationOf(id: string, version: string, from?: string | null): Revocation | null; download: typeof downloadVerified;
  registry: Pick<PluginRegistry, 'addPluginDir' | 'startAdded' | 'manifestOf'>; grants: GrantStore; prompter: PermissionPrompter;
  providersFor(m: ManifestV1): Providers; resetPlugin(m: ManifestV1, prompted: boolean): Promise<void>;
  themes: Pick<ThemePackages, 'addBytes' | 'hasRoomFor' | 'hasBundled'>; records: InstallRecords;
  isBuiltIn(id: string): boolean; pendingUninstall(id: string): boolean; freeBytes(dir: string): number; userAgent: string; allowLoopbackHttp: boolean;
  fs?: SwapFs;
  /** A fresh install of an id deletes the leftover database of an earlier copy before the first start (a stale `db/` would give the new plugin the old owned rows). Absent: nothing is deleted. */
  ownerDeletes?: Pick<OwnerDeletes, 'freshInstall'>;
  /** market/state.json (a seam for tests; by default <userData>/market/state.json). */
  state?: MarketStateFile;
  /** The private sources (absent: the official index only; an install from a source is `not_found`). */
  sources?: InstallSources;
};
/** A plugin archive downloaded, checked, unpacked and compared with its listing: `dir` is <plugins>/staging/<random>/<id>. */
export type Staged = { dir: string; manifest: ManifestV1; sha256: string; cleanup(): void };

/** The room an install keeps free on the disk of the profile, above the archive and above its unpacked size. */
export const INSTALL_DISK_MARGIN = 16_777_216;
/** A `downloading` state at most every 256 KiB (and at the last byte). */
const PROGRESS_STEP = 262_144;

type Fail = { error: InstallError; detail?: ZipRefusal };
type Emit = (s: InstallState) => void;
/** Where an install comes from: the official index (`source` absent) or a private source, with its client and its download. */
type Origin = { sourceId: string | null; client: Pick<MarketClient, 'catalog' | 'installGate'>; download: typeof downloadVerified; source?: Pick<PrivateSource, 'id' | 'name' | 'indexUrl' | 'keys'> };
const SOURCE_ID = /^[0-9a-f]{16}$/; // sources.ts: 16 lower hex
const log = (line: string): void => { console.log(line); };
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Za-z_]{1,32}$/.test(c) ? c : 'error'; };
const installError = (error: InstallError, detail?: ZipRefusal): Error & Fail => Object.assign(new Error(`install: ${error}`), { error, ...(detail ? { detail } : {}) });
const isFail = (e: unknown): e is Fail => typeof (e as { error?: unknown })?.error === 'string';
const sha256 = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');

/** The download's result as an install names it: a body that is not the listed one (size or hash) is `hash_mismatch`. */
function downloadError(e: 'bad_url' | 'offline' | 'timeout' | 'too_large' | 'http_status' | 'not_public' | 'size_mismatch' | 'hash_mismatch' | 'disk'): InstallError {
  switch (e) {
    case 'offline': case 'timeout': case 'not_public': return 'offline'; // not_public: the host answered only non-public addresses, so no connection was made
    case 'http_status': case 'bad_url': return 'unavailable';
    case 'too_large': return 'too_large';
    case 'size_mismatch': case 'hash_mismatch': return 'hash_mismatch';
    case 'disk': return 'disk';
  }
}

export class Installer {
  private readonly states = new Map<string, InstallState>();
  private readonly flights = new Map<string, { p: Promise<InstallState>; from: string | null }>();
  private readonly fns = new Set<(s: InstallState) => void>();
  private readonly fs: SwapFs;
  private readonly staging: string;

  constructor(private readonly d: InstallerDeps) {
    this.fs = d.fs ?? productSwapFs();
    this.staging = path.join(d.userData, 'plugins', 'staging');
  }

  /** At start, before any plugin is registered (main.ts): a journaled swap finished, then the staging leftovers removed. Never throws. */
  recover(): void {
    try {
      const r = recoverSwap(path.join(this.staging, 'swap.json'), this.fs);
      if (r !== 'none') log(`INSTALL recover ${r}`);
    } catch (e) { log(`INSTALL recover_failed ${codeOf(e)}`); return; } // the journal names folders in staging: all of it stays
    let names: string[];
    try {
      if (!fs.lstatSync(this.staging).isDirectory()) { log('INSTALL staging_not_folder'); return; }
      names = fs.readdirSync(this.staging);
    } catch (e) { if (codeOf(e) !== 'ENOENT') log(`INSTALL staging_unreadable ${codeOf(e)}`); return; }
    const staged = this.stagedUpdates();
    // What state.json names is unknown (held by another process, corrupt and moved aside): nothing goes, the parked old version of a
    // swap cut short at a start included; the next start that reads it cleans up.
    if (staged === null) return;
    const { dirs: keep, ids: stagedIds } = staged;
    for (const name of names) {
      if (keep.has(name)) continue;
      const ids = this.leftoverIds(path.join(this.staging, name));
      try { this.fs.rm(path.join(this.staging, name)); } catch (e) { log(`INSTALL staging_clean_failed ${codeOf(e)}`); }
      for (const id of ids) if (!stagedIds.has(id)) this.forgetLeftoverGrant(id);
    }
  }

  /** The plugin ids a staging entry holds a folder of (`<random>/<id>`); none for a file or a theme's staging (only its archive). */
  private leftoverIds(entry: string): string[] {
    try {
      if (!fs.lstatSync(entry).isDirectory()) return [];
      return fs.readdirSync(entry).filter(n => isPluginId(n) && fs.lstatSync(path.join(entry, n)).isDirectory());
    } catch { return []; }
  }

  /**
   * An install cut short after Allow (the grant was written, the folder never reached the installed root): the grant goes too, unless
   * something of the id is still there (an installed folder, a bundled copy, a registered plugin). In doubt the grant stays.
   */
  private forgetLeftoverGrant(id: string): void {
    try {
      if (this.d.grants.get(id) === undefined || this.there(path.join(this.d.installedDir, id)) || this.d.isBuiltIn(id) || this.d.registry.manifestOf(id) !== undefined) return;
    } catch { return; }
    log(`INSTALL ${id} leftover_grant_forgotten`);
    void forgetGrant(this.d.grants, id).then(r => { if (!r.saved) log(`INSTALL ${id} grant_forget_unsaved`); }, e => log(`INSTALL ${id} grant_forget_failed ${codeOf(e)}`));
  }

  /**
   * What market/state.json `staged` names (`dir` = `<random>/<id>`, relative to the staging root): the staging folders recover() keeps,
   * and the ids of those staged updates (an installed plugin's: its grant is never a leftover). Null when state.json could not be read
   * (`busy`, `quarantined`): then it names something unknown, and nothing of the staging folder may go.
   */
  private stagedUpdates(): { dirs: Set<string>; ids: Set<string> } | null {
    const dirs = new Set<string>(), ids = new Set<string>();
    try {
      const st = (this.d.state ?? new MarketStateFile(path.join(this.d.userData, 'market', 'state.json'))).read();
      if (st.status !== 'ok' && st.status !== 'missing') { log(`INSTALL staging_kept state_${st.status}`); return null; }
      for (const [id, s] of Object.entries(st.staged ?? {})) {
        ids.add(id);
        const first = s.dir.split('/')[0];
        if (first !== '' && first !== '.' && first !== '..' && !/[\\:]/.test(first)) dirs.add(first);
      }
    } catch (e) { log(`INSTALL staging_kept ${codeOf(e)}`); return null; } // unreadable: only what a journal named was acted on
    return { dirs, ids };
  }

  /**
   * Installs the listing `id` from the official index (`sourceId` null) or from the private source `sourceId`. A second call
   * while one runs shares it when it names the same index; for another index it is `busy` (no state kept: the running install's stays). An
   * id that is not a plugin id is `not_found`, with no state kept.
   */
  install(id: string, sourceId: string | null = null): Promise<InstallState> {
    if (typeof id !== 'string' || !isPluginId(id)) return Promise.resolve({ id: typeof id === 'string' ? id : '', phase: 'failed', error: 'not_found' });
    const running = this.flights.get(id);
    if (running) return running.from === sourceId ? running.p : Promise.resolve({ id, phase: 'failed', error: 'busy' });
    const p: Promise<InstallState> = this.run(id, sourceId)
      .catch((e: unknown): InstallState => { log(`INSTALL ${id} bug ${codeOf(e)}`); return this.fail(id, isFail(e) ? e : { error: 'disk' }); })
      .finally(() => { if (this.flights.get(id)?.p === p) this.flights.delete(id); });
    this.flights.set(id, { p, from: sourceId });
    return p;
  }

  /** The last state of an install of `id` in this run of the app, or undefined. */
  state(id: string): InstallState | undefined { const s = this.states.get(id); return s ? { ...s } : undefined; }

  onState(fn: (s: InstallState) => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn); }; }

  /**
   * Steps 2 to 4 for the listed plugin `id` at `v` (an update reuses it): the staged folder, its manifest and the archive's
   * SHA-256, or the failed state (nothing left on disk). `v` must be one of the verified catalog's versions of the listing, by value (its
   * version, archive URL, size and SHA-256), and the catalog's own entry is what is used: an update is never fetched from anywhere else
   * (`not_found`, with no request). `emit` hears the `downloading` and `checking` states (no install state is kept); `cleanup` removes the
   * staging folder. `signal` (an automatic update: "Check for updates" switched off) aborts the download: `offline`, nothing left.
   * `sourceId`: the index the plugin is bound to, whose catalog `v` must be in (its archive under that source's prefix, fetched with
   * its download); null, the official index.
   */
  async stage(id: string, v: ListingVersion, emit?: (s: InstallState) => void, signal?: AbortSignal, sourceId: string | null = null): Promise<Staged | InstallState> {
    const o = this.origin(sourceId);
    const l = o?.client.catalog()?.plugins.find(x => x.id === id);
    if (!o || !isPluginId(id) || !l || l.type !== 'plugin' || isDeviceNameId(id)) return { id, phase: 'failed', error: 'not_found' };
    const cv = catalogVersion(l, v);
    if (!cv || !underSource(o, cv)) return { id, phase: 'failed', error: 'not_found' };
    try { return await this.stagePlugin(l, cv, s => { try { emit?.(s); } catch { /* a listener must not stop the stage */ } }, signal, o.download); }
    catch (e) { const f: Fail = isFail(e) ? e : { error: 'disk' }; return { id, phase: 'failed', error: f.error, ...(f.detail ? { detail: f.detail } : {}) }; }
  }

  /**
   * A theme listing's `theme.json` (and `LICENSE`) at `v` (a theme package update), downloaded and checked as an install checks them,
   * for ThemePackages.addBytes; or the failed state. `v` is matched against the verified catalog as `stage` matches it. Nothing stays on disk.
   * `signal` as for `stage`.
   */
  async stageTheme(id: string, v: ListingVersion, emit?: (s: InstallState) => void, signal?: AbortSignal): Promise<{ json: Buffer; license: Buffer | null } | InstallState> {
    const l = this.d.client.catalog()?.plugins.find(x => x.id === id);
    if (!isPluginId(id) || !l || l.type !== 'theme' || isDeviceNameId(id)) return { id, phase: 'failed', error: 'not_found' };
    const cv = catalogVersion(l, v);
    if (!cv) return { id, phase: 'failed', error: 'not_found' };
    let dir: string | null = null;
    try {
      dir = this.makeStaging();
      return await this.themeBytes(l, cv, dir, s => { try { emit?.(s); } catch { /* a listener must not stop the stage */ } }, signal);
    } catch (e) {
      const f: Fail = isFail(e) ? e : { error: 'disk' };
      return { id, phase: 'failed', error: f.error, ...(f.detail ? { detail: f.detail } : {}) };
    } finally { if (dir) this.removeStaging(dir); }
  }

  // ---- internals ---------------------------------------------------------------------------------------------------------------

  private emit(s: InstallState): void {
    this.states.set(s.id, s);
    if (s.phase !== 'downloading' || s.received === 0) {
      log(`INSTALL ${s.id} ${s.phase}${s.phase === 'failed' ? ` ${s.error}${s.detail ? ` ${s.detail}` : ''}` : s.phase === 'installed' ? ` ${s.version}` : ''}`);
    }
    for (const fn of [...this.fns]) { try { fn({ ...s }); } catch { /* a listener must not stop an install */ } }
  }

  private fail(id: string, f: Fail): InstallState {
    const s: InstallState = { id, phase: 'failed', error: f.error, ...(f.detail ? { detail: f.detail } : {}) };
    this.emit(s);
    return s;
  }

  private async run(id: string, sourceId: string | null): Promise<InstallState> {
    let pre = this.preconditions(id, sourceId);
    if ('error' in pre) return this.fail(id, pre);
    // For privacy: a private source's archive name may be unique to this install, so it is asked for only right after this
    // address asked for the source's head. The source is checked first; a head that fails ends the install `offline` with no archive request,
    // and the listing and version come from the catalog that check verified.
    const from = pre.o.sourceId;
    if (from !== null) {
      let fresh = false;
      try { fresh = (await this.d.sources?.verifyNow(from)) === true; } catch { fresh = false; }
      if (!fresh) return this.fail(id, { error: 'offline' });
      pre = this.preconditions(id, from);
      if ('error' in pre) return this.fail(id, pre);
    }
    return pre.l.type === 'theme' ? this.installTheme(pre.l, pre.v) : this.installPlugin(pre.l, pre.v, pre.o);
  }

  /**
   * The index `sourceId` names (null: the official one), or null: an id that is not a source id, no sources, or a source without a client
   * (removed, or never added). Read at every step that needs it, so a source removed during the prompt is gone after Allow.
   */
  private origin(sourceId: string | null): Origin | null {
    if (sourceId === null) return { sourceId: null, client: this.d.client, download: this.d.download };
    if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId) || !this.d.sources) return null;
    try {
      const client = this.d.sources.client(sourceId), source = this.d.sources.source(sourceId);
      if (!client || !source || source.id !== sourceId) return null;
      return { sourceId, client, source, download: this.d.sources.downloadFor(sourceId) };
    } catch (e) { log(`INSTALL source ${codeOf(e)}`); return null; }
  }

  /**
   * Step 1 (and, with `again`, the check after Allow): the listing and version to install from the index `sourceId`, or why not. A private
   * source's listing is never first-party and only a plugin's installs from it.
   */
  private preconditions(id: string, sourceId: string | null, again?: { version: string; sha256: string }): { l: Listing; v: ListingVersion; o: Origin } | Fail {
    const o = this.origin(sourceId);
    if (!o) return { error: 'not_found' };
    if (!o.client.installGate().ok) return { error: 'not_allowed' };
    const l = o.client.catalog()?.plugins.find(x => x.id === id);
    if (!l || isDeviceNameId(id) || (o.source !== undefined && l.type !== 'plugin')) return { error: 'not_found' };
    if (this.d.isBuiltIn(id) || (l.type === 'theme' && this.d.themes.hasBundled(id))) return { error: 'built_in' }; // a theme package the app ships too
    if (l.type === 'plugin' && (this.d.pendingUninstall(id) || this.d.registry.manifestOf(id) !== undefined || this.there(path.join(this.d.installedDir, id)))) return { error: 'busy' };
    const newest = [...l.versions].sort((a, b) => semver.rcompare(a.version, b.version));
    const v = l.type === 'theme' ? newest[0] : newest.find(x => x.engines !== undefined && semver.satisfies(HOST_API.version, x.engines));
    if (!v) return { error: 'incompatible_api' };
    if (again && (v.version !== again.version || v.archive.sha256.toLowerCase() !== again.sha256)) return { error: 'not_found' }; // the listing changed during the prompt
    if (!underSource(o, v)) return { error: 'not_found' };
    if (this.d.revocationOf(id, v.version, o.sourceId) !== null) return { error: 'revoked' };
    if (nameAllowed({ name: l.name, author: l.author }, 'market', firstPartyOf(o, l)) !== true) return { error: 'reserved_name' };
    if (l.type === 'theme' && !this.d.themes.hasRoomFor(id)) return { error: 'theme_full' };
    if (!again && !this.room(v.archive.size)) return { error: 'disk' };
    return { l, v, o };
  }

  /** `exists` that answers true when it cannot tell (an install never goes over something it could not see). */
  private there(p: string): boolean { try { return this.fs.exists(p); } catch { return true; } }

  private room(bytes: number): boolean {
    let free: number;
    try { free = this.d.freeBytes(this.d.userData); } catch { return true; } // unknown: the write itself fails `disk` if it must
    return !(free < bytes + INSTALL_DISK_MARGIN);
  }

  /** A new <staging>/<random> folder, on the installed root's file system (a rename between them must never become a copy). */
  private makeStaging(): string {
    try {
      if (path.relative(path.dirname(this.staging), path.dirname(this.d.installedDir)) !== '') { log('INSTALL staging not_sibling'); throw installError('disk'); }
      fs.mkdirSync(this.staging, { recursive: true, mode: 0o700 });
      fs.mkdirSync(this.d.installedDir, { recursive: true });
      const st = fs.lstatSync(this.staging, { bigint: true }), it = fs.statSync(this.d.installedDir, { bigint: true });
      if (!st.isDirectory() || !it.isDirectory()) throw installError('disk');
      if (st.dev !== it.dev) { log('INSTALL staging cross_device'); throw installError('disk'); }
      return fs.mkdtempSync(path.join(this.staging, 'i-'));
    } catch (e) { if (isFail(e)) throw e; log(`INSTALL staging ${codeOf(e)}`); throw installError('disk'); }
  }

  private removeStaging(dir: string): void {
    try { this.fs.rm(dir); } catch (e) { log(`INSTALL staging_clean_failed ${codeOf(e)}`); } // the next start removes it
  }

  /** Step 2: the archive at `v` downloaded (with the download of the index it comes from) into `dir`, read back with its cap and hashed again. Throws a Fail. */
  private async fetchArchive(id: string, v: ListingVersion, dir: string, emit: Emit, signal: AbortSignal | undefined, download: typeof downloadVerified): Promise<Buffer> {
    const file = path.join(dir, 'archive.zip'), total = v.archive.size;
    let shown = 0;
    emit({ id, phase: 'downloading', received: 0, total });
    const r = await download(v.archive.url, file, {
      size: total, sha256: v.archive.sha256, idleTimeoutMs: ARCHIVE_IDLE_MS, userAgent: this.d.userAgent, allowLoopbackHttp: this.d.allowLoopbackHttp, ...(signal ? { signal } : {}),
      onProgress: n => { if (n === total || n - shown >= PROGRESS_STEP) { shown = n; emit({ id, phase: 'downloading', received: n, total }); } },
    });
    if (!r.ok) throw installError(downloadError(r.error));
    let buf: Buffer;
    try { buf = readRegularFile(file, 'archive', total, m => new Error(m)); } catch { throw installError('disk'); }
    if (buf.length !== total || sha256(buf) !== v.archive.sha256.toLowerCase()) throw installError('hash_mismatch');
    return buf;
  }

  /** readZip, or the refusal as an `archive` failure naming it. */
  private entries(buf: Buffer): ZipEntry[] {
    const z = readZip(buf);
    if (!z.ok) throw installError('archive', z.reason);
    return z.entries;
  }

  /** Steps 2 to 4 for a plugin listing; the staging folder is removed when a step fails. */
  private async stagePlugin(l: Listing, v: ListingVersion, emit: Emit, signal: AbortSignal | undefined, download: typeof downloadVerified): Promise<Staged> {
    const id = l.id;
    if (!this.room(v.archive.size)) throw installError('disk');
    const dir = this.makeStaging();
    try {
      const buf = await this.fetchArchive(id, v, dir, emit, signal, download);
      emit({ id, phase: 'checking' });
      // The root layout, the unpacked folder, its manifest against the listing, the loader's checks: the checks index-verify runs too (stagecheck.ts)
      const c = checkStagedPlugin(this.entries(buf), dir, l, v, n => this.room(n));
      if (!c.ok) {
        if (c.error === 'disk' && c.code !== undefined) log(`INSTALL ${id} extract ${c.code}`);
        throw installError(c.error);
      }
      return { dir: path.join(dir, id), manifest: c.manifest, sha256: v.archive.sha256.toLowerCase(), cleanup: () => this.removeStaging(dir) };
    } catch (e) { this.removeStaging(dir); throw e; }
  }

  private async installPlugin(l: Listing, v: ListingVersion, o: Origin): Promise<InstallState> {
    let st: Staged;
    try { st = await this.stagePlugin(l, v, s => this.emit(s), undefined, o.download); } catch (e) { if (isFail(e)) return this.fail(l.id, e); throw e; }
    // At prompt time the listing decides, as it does for the record moveIn writes (firstPartyOf; see firstpartyallow.ts).
    const firstPartyExempt = isFirstPartyExempt(l.id, () => ({ source: 'market', official: o.source === undefined, firstParty: firstPartyOf(o, l) }));
    try { return await this.allowAndMove(l, v, st, o.sourceId, firstPartyExempt); } finally { st.cleanup(); }
  }

  /**
   * Steps 5 and 6. The grant the prompt wrote is taken back when the install does not end installed, a throw after Allow included. The data
   * reset the prompt announces (a grant record an earlier copy of the id left could see names, this version can send data out) runs on
   * Allow, before the new grant is stored (grants.ts `hooks.wipe`); a failed wipe stores no grant and installs nothing (`disk`).
   */
  private async allowAndMove(l: Listing, v: ListingVersion, st: Staged, sourceId: string | null, firstPartyExempt: boolean): Promise<InstallState> {
    const id = l.id, m = st.manifest;
    let providers: Providers;
    try { providers = this.d.providersFor(m); } catch { return this.fail(id, { error: 'unavailable' }); }
    // The prompt names the index. A source whose name cannot be read now (it left between the download and the prompt) is never
    // named as another index: the install ends `not_found`, nothing asked.
    let sourceIndex: SourceIndex = { kind: 'official' };
    if (sourceId !== null) {
      const name = this.origin(sourceId)?.source?.name;
      if (typeof name !== 'string' || name === '') return this.fail(id, { error: 'not_found' });
      sourceIndex = { kind: 'private', name };
    }
    this.emit({ id, phase: 'prompt' });
    const before: GrantRecord | undefined = this.d.grants.get(id);
    let wipeFailed = false;
    const hooks: GrantHooks = { wipe: async prompted => { try { await this.d.resetPlugin(m, prompted); } catch (e) { wipeFailed = true; log(`INSTALL ${id} reset_failed ${codeOf(e)}`); throw e; } } };
    // A prompt that could not be shown (its view failed, the queue dropped it) is not the user's answer: a failed install, not `denied`.
    let promptFailed = false;
    const prompter: PermissionPrompter = {
      ask: async req => { try { return await this.d.prompter.ask(req); } catch (e) { promptFailed = true; log(`INSTALL ${id} prompt_failed ${codeOf(e)}`); throw e; } },
    };
    // Nothing of the id is registered (the preconditions refuse `busy` otherwise), so a grant record of it is stale: an install's ask.
    const fresh = this.d.registry.manifestOf(id) === undefined;
    const fp = firstPartyExempt === true && m.id === l.id ? { firstPartyExempt: true } : {}; // the verdict is the listing's id: the staged manifest's must be it
    const granted = await ensureGrant(this.d.grants, prompter, m, providers, hooks, { recordDeny: false, source: 'market', fresh, sourceIndex, ...fp }).catch(() => null);
    if (granted === null && wipeFailed) return this.fail(id, { error: 'disk' });
    if (granted === null && promptFailed) return this.fail(id, { error: 'unavailable' });
    if (granted === null) { const s: InstallState = { id, phase: 'denied' }; this.emit(s); return s; }
    // Nothing of the id is registered, so a database under its data folder belongs to an earlier copy (the allowed install is the first start of this one): it goes first.
    if (fresh && this.d.ownerDeletes) {
      try { await this.d.ownerDeletes.freshInstall(id, false); } catch (e) { log(`INSTALL ${id} fresh_delete_failed ${codeOf(e)}`); await this.undoGrant(id, before); return this.fail(id, { error: 'disk' }); }
    }
    try { return await this.moveIn(v, st, before, sourceId); }
    catch (e) { await this.undoGrant(id, before); throw e; } // install() reports it (`disk`)
  }

  /**
   * Step 6 after Allow: the preconditions again, the rename, the record (firstParty from the listing read after Allow, never for a private
   * source; a private source's binding as the source is then) and the registry.
   */
  private async moveIn(v: ListingVersion, st: Staged, before: GrantRecord | undefined, sourceId: string | null): Promise<InstallState> {
    const id = st.manifest.id;
    const undo = async (f: Fail): Promise<InstallState> => { await this.undoGrant(id, before); return this.fail(id, f); };
    const again = this.preconditions(id, sourceId, { version: v.version, sha256: st.sha256 });
    if ('error' in again) return undo(again);
    this.emit({ id, phase: 'installing' });
    const T = path.join(this.d.installedDir, id);
    const idn = dirIdentity(st.dir); // before the rename: the record names the folder that was checked
    if (idn === null) return undo({ error: 'disk' });
    try { this.fs.rename(st.dir, T); } catch (e) { log(`INSTALL ${id} rename ${codeOf(e)}`); return undo({ error: 'disk' }); } // EXDEV included: never a copy
    const back = (): void => { try { this.fs.rename(T, st.dir); } catch (e) { log(`INSTALL ${id} move_back_failed ${codeOf(e)}`); } };
    try {
      const bound = again.o.source ? recordSourceOf(again.o.source) : {};
      this.d.records.set(id, { version: v.version, sha256: st.sha256, firstParty: firstPartyOf(again.o, again.l), dev: idn.dev, ino: idn.ino, at: new Date().toISOString(), ...bound });
    }
    catch (e) { log(`INSTALL ${id} record ${codeOf(e)}`); back(); return undo({ error: 'disk' }); }
    let added: { ok: true; id: string } | { ok: false; code: string };
    try { added = this.d.registry.addPluginDir(T); } catch (e) { added = { ok: false, code: codeOf(e) }; }
    if (!added.ok) {
      log(`INSTALL ${id} register ${added.code}`);
      try { this.d.records.delete(id); } catch (e) { log(`INSTALL ${id} record_delete_failed ${codeOf(e)}`); }
      back();
      return undo({ error: refusalCode(added.code) });
    }
    const s: InstallState = { id, phase: 'installed', version: v.version };
    this.emit(s);
    void this.d.registry.startAdded(id).catch(e => log(`INSTALL ${id} start ${codeOf(e)}`));
    return s;
  }

  private async undoGrant(id: string, before: GrantRecord | undefined): Promise<void> {
    try { if (before) this.d.grants.set(before); else await forgetGrant(this.d.grants, id); }
    catch (e) { log(`INSTALL ${id} grant_undo_failed ${codeOf(e)}`); }
  }

  /** A theme archive at `v` fetched into `dir` and checked: `theme.json` and an optional `LICENSE` at the root and nothing else, matching its listing. */
  private async themeBytes(l: Listing, v: ListingVersion, dir: string, emit: Emit, signal?: AbortSignal): Promise<{ json: Buffer; license: Buffer | null }> {
    const buf = await this.fetchArchive(l.id, v, dir, emit, signal, this.d.download); // theme packages: the official index only
    emit({ id: l.id, phase: 'checking' });
    const entries = this.entries(buf);
    const json = entries.find(e => e.name === 'theme.json' && !e.dir)?.data ?? null;
    const license = entries.find(e => e.name === 'LICENSE' && !e.dir)?.data ?? null;
    if (json === null || entries.some(e => e.dir || (e.name !== 'theme.json' && e.name !== 'LICENSE'))) throw installError('archive');
    let pkg: ReturnType<typeof parsePackage>;
    try { pkg = parsePackage(json); } catch { throw installError('archive'); }
    if (themeListingDifference(pkg, l, v) !== null) throw installError('listing_mismatch');
    return { json, license };
  }

  /** A theme listing: values only, no prompt; `theme.json` and an optional `LICENSE` at the archive root and nothing else. */
  private async installTheme(l: Listing, v: ListingVersion): Promise<InstallState> {
    const id = l.id;
    let dir: string | null = null;
    try {
      dir = this.makeStaging();
      const { json, license } = await this.themeBytes(l, v, dir, s => this.emit(s));
      const again = this.preconditions(id, null, { version: v.version, sha256: v.archive.sha256.toLowerCase() });
      if ('error' in again) throw installError(again.error);
      this.emit({ id, phase: 'installing' });
      let result: string;
      try { result = (await this.d.themes.addBytes(json, license)).result; }
      catch (e) { const c = codeOf(e); throw installError(c === 'too_large' ? 'theme_full' : c === 'bad_params' ? 'archive' : 'disk'); }
      if (result === 'already') throw installError('busy'); // that version or a newer one is there already
      const s: InstallState = { id, phase: 'installed', version: v.version };
      this.emit(s);
      return s;
    } catch (e) {
      if (isFail(e)) return this.fail(id, e);
      throw e;
    } finally { if (dir) this.removeStaging(dir); }
  }
}

/** Only the official index's listings can be first-party; a private source's never is, whatever its catalog says. */
const firstPartyOf = (o: Origin, l: Listing): boolean => o.source === undefined && l.firstParty === true;

/** The archive of `v` is under the index's prefix: always for the official index (its client checked it); for a private source, its folder. */
function underSource(o: Origin, v: ListingVersion): boolean {
  if (!o.source) return true;
  try { return v.archive.url.startsWith(sourcePrefix(o.source.indexUrl)); } catch { return false; }
}

/** The verified catalog's own entry of the listing that is `v` by value (version, archive URL, size, SHA-256), or undefined. */
function catalogVersion(l: Listing, v: ListingVersion): ListingVersion | undefined {
  if (typeof v !== 'object' || v === null || typeof v.archive !== 'object' || v.archive === null) return undefined;
  return l.versions.find(x => x.version === v.version && x.archive.url === v.archive.url && x.archive.size === v.archive.size
    && typeof v.archive.sha256 === 'string' && x.archive.sha256.toLowerCase() === v.archive.sha256.toLowerCase());
}
