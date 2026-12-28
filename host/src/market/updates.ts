// Staged plugin updates. Pure Node, no Electron: main.ts wires the real parts, the self-test fakes the network.
//
// Candidate: the newest version the verified catalog lists above the installed one whose `engines` admits HOST_API.version (never across an
// API major) and that is not revoked. Only plugins registered from the installed root (marketplace or manual), never a bundled id; theme
// packages that were added (never a bundled one, never an older version: no downgrade). Checked after every catalog change and every registry
// change (`refresh`).
//
// Review: an update whose manifest asks for more than the plugin's grant, whose Allow would fire the data reset, or that would newly run in the
// background (grants.ts reviewNeeded); and, failing closed, every update of a copy that is not the marketplace's (records
// sourceOf: manual) or whose name or author is not the installed one's (`identity` on the row says what changed). Before it is staged the
// listing's permissions, name and author stand in for the manifest's (the catalog check makes them equal); once staged, the staged manifest
// decides (it also says whether the new version provides a service or runs in the background, which the listing does not). A review update
// never prompts by itself: it is listed with `review` and the prompt opens on the user's `update(id)` (with `previous`, "Keep <installed>", the
// new author and the marketplace as the source). Keep: the staged copy goes, `skipped[id] = version` in market/state.json, no grant is
// written. A newer version clears the skip; `force` prompts again.
//
// Plain update with "Update plugins automatically" on (default): downloaded and staged at once (Installer.stage: the catalog's own version, its
// size and SHA-256 checked, the manifest compared with the listing), then swapped while the plugin is not running (stopped, suspended or
// disabled) and no grant decision of it is open, else when it next stops, or at the next start by `applyStaged()`, before any plugin is
// registered. One notice per update applied by itself. With the switch off, or the app's "Check for updates" off (plugin updates stop
// too), nothing is fetched or applied by itself, at a start included, until the user's `update(id)`. Switching "Check for updates" off ends an
// automatic download in flight at once (`checkChanged`: the copy goes, nothing is staged, the row stays available; on: a new look,
// which fetches it again). Nothing is fetched while the install gate
// is closed (no verified index, stale, a failed verify or a rollback). A version the registry refused once it was swapped in (a service another
// plugin provides, the names rule) is rolled back and remembered (`refused[id] = version`): not fetched by itself again until a newer one.
//
// The swap (PluginRegistry.replaceFiles): the plugin stopped and its pages closed; the preconditions again (the gate, the same catalog version,
// not revoked, no uninstall pending, and for a plain update still no review: the grant may have changed meanwhile); the staged folder's
// identity taken BEFORE the journaled rename (swap.ts swapPluginDir) and compared with the one kept when it was staged (a folder replaced
// since is not swapped in, at a start neither), the install record written after it; the new folder registered (on
// refusal the record and then the swap roll back, and the old version is registered again). Then market/state.json loses the entry and the
// staging folder goes (with the parked `<id>.old`). A swap step that could not be undone leaves the journal, the entry and the staging folder
// for the next start (Installer.recover, then applyStaged). A failure of any other kind removes the staged copy.
// At a start the same swap runs before any plugin is registered; the parked old version stays until `confirmStarted()` (right after startAll
// registered every plugin) sees the registry hold the new one, else it is put back, registered and started as startAll would.
// Right before every swap its staged entry gets the install record it replaces (`prev`) and whether it applies by itself (`auto`), and no
// swap runs when that cannot be written: a crash after the swap leaves the next start's repair the record to put back with the old version
// and the notice it owes. While the old version is parked the repair never removes it: one that cannot finish (the
// installed folder unreadable for a moment, the record not written) leaves the entry and the folder for the next start.
// State: market/state.json `staged[id] = {version, sha256, dir: '<random>/<id>', dev, ino, prev?, auto?}` (relative to the staging root; the
// staged folder's identity), `skipped`, `refused`, `autoPlugins`.
// An installed plugin updates only from the index its install record binds it to (records.ts boundSource): a plugin bound to
// a private source from that source's verified catalog, under that source's gate (per source), fetched with its download
// (Installer.stage `sourceId`); every other one (a record without a source, or none: a manual copy) from the official index. Another
// index's listing of the id is never offered, whatever its version: an update never switches source. Theme packages update only from the
// official index. While the records are held by another process (Windows) no plugin update is offered. The record an update writes keeps
// the binding of the record it replaces (updateRecord), and a private one never claims first-party (records.ts refuses it).
// For privacy: a private source chooses its archive names and may sign a head per request, so a name held since an earlier
// check can be unique to this install; asked for from a later address it ties that address to the install. So a private source's archive is
// downloaded by itself only on the look that its own verified check starts (its client told `checking`, then `ok`), at most once per check
// (that look takes it); never on a start's load look, a `checking`, `error` or `stale` look, or a registry or switch look while an old `ok`
// is held. Right before that download is asked for, the source's client must still hold that check's `ok` (the same `checkedAt`) and the
// check must be at most FRESH_WINDOW_MS (60 s) old on the injected clock (time between the head and the request, such as
// a machine that slept and woke on another network, must not stretch a verified check); else nothing is asked for and the update waits for
// the next verified check. The user's Update of such a plugin that has to download checks the source first (sources.verifyNow) and ends
// `offline` with no archive request when the head fails; the version then comes from the catalog that check verified. A copy staged before makes no request:
// it still applies by itself, and the user's Update or Review of it does not check the source (with update checks off, the source down).
// The official index keeps its behaviour: its updates come from its held verified catalog (the project's own index, whose archives are
// named by their SHA-256).
// Log lines: `MARKET update_<what> <id> [<version>|<code>]`; never a path, a URL or a value from an archive.
import * as path from 'node:path';
import * as semver from 'semver';
import { ensureGrant, forgetGrant, grantPending, reviewNeeded, wasmGainReviewed } from '../grants';
import { isFirstPartyExempt } from '../firstpartyallow';
import type { OwnerDeletes } from '../ownerdelete';
import type { GrantHooks, GrantRecord, GrantStore, PermissionPrompter, Providers, SourceIndex } from '../grants';
import { pluginUpdatedNotice } from '../hostnotices';
import { HOST_API, isPluginId } from '../manifest';
import type { ManifestV1 } from '../manifest';
import { inspectPluginDir } from '../loader';
import type { PluginRegistry } from '../loader';
import type { ThemePackages } from '../themes/packages';
import type { UpdateIdentity } from '../../shared/hostui';
import type { IndexState, MarketClient, MarketStateData, MarketStateFile } from './client';
import type { Listing, ListingVersion, Revocation } from './indexformat';
import type { InstallError, Installer, InstallState } from './installer';
import { foldName } from './names';
import { dirIdentity, recordSource } from './records';
import type { InstallRecord, InstallRecords } from './records';
import { refusalCode } from './stagecheck';
import { productSwapFs, rollbackSwap, swapPluginDir } from './swap';
import type { SwapFs } from './swap';

export type UpdatePhase = 'available' | 'downloading' | 'staged' | 'applying' | 'failed';
/**
 * The update is not the installed plugin's own next version as far as the app can tell: a copy that is not the marketplace's, another
 * author, another name (`lookalike`: one that folds to the old text). hostui.d.ts's type, which the page draws.
 */
export type { UpdateIdentity };
/** An install's reasons, or `refused`: the registry refused the new version once it was swapped in (8-fix2 Minor 5). */
export type UpdateError = InstallError | 'refused';
/**
 * One update on offer. `progress` while it downloads; `identity` (always with `review`) when it changes who the plugin is; `newPermissions`
 * (always with `review`) when what it asks needs the user (new permissions, the data reset, running in the background), with or without `identity`.
 */
export type PluginUpdateRow = {
  id: string; type: 'plugin' | 'theme'; name: string; colorClass: string; from: string; to: string; review: boolean; skipped: boolean;
  phase: UpdatePhase; error?: UpdateError; progress?: { received: number; total: number }; identity?: UpdateIdentity; newPermissions?: true;
};
export type PluginUpdatesView = { index: IndexState; auto: boolean; rows: PluginUpdateRow[]; upToDate: number };
export type UpdateResult = PluginUpdateRow | { id: string; phase: 'updated'; version: string };
/**
 * The base deps, plus: `installer.stageTheme` (a theme package update's bytes), `registry.activate` (a plugin stopped for a data wipe that
 * failed runs again), `registry.addPluginDir`/`startAdded` (the old version put back at a start), `pendingUninstall` (an id with an
 * unfinished uninstall is never updated), `checkOn` (the app's "Check for updates": off, nothing is fetched or applied by itself; main.ts calls
 * `checkChanged` when it changed) and `fs` (the
 * swap's disk effects; productSwapFs by default).
 */
export type PluginUpdatesDeps = {
  client: Pick<MarketClient, 'catalog' | 'installGate' | 'state' | 'onChange'>; installer: Pick<Installer, 'stage' | 'stageTheme'>;
  registry: Pick<PluginRegistry, 'replaceFiles' | 'stopAndWait' | 'manifestOf' | 'dirOf' | 'state' | 'onState' | 'list' | 'activate' | 'addPluginDir' | 'startAdded'>;
  grants: GrantStore; prompter: PermissionPrompter; providersFor(m: ManifestV1): Providers; reset(id: string, prompted: boolean): Promise<void>;
  themes: Pick<ThemePackages, 'addBytes' | 'list'>; state: MarketStateFile; revocationOf(id: string, version: string): Revocation | null;
  records: InstallRecords; isBuiltIn(id: string): boolean; installedDir: string; journal: string;
  notice(n: { title: string; body: string }): void; nameOf(id: string): string; colorClass(id: string): string;
  pendingUninstall?(id: string): boolean; checkOn?(): boolean; fs?: SwapFs;
  /** An update whose consent shrinks the plugin's character selection deletes the rows of the characters it loses first (the old grant stays when that fails). */
  ownerDeletes?: Pick<OwnerDeletes, 'narrow'>;
  /** The private sources (market/sources.ts MarketSources); absent, every plugin updates from the official index. */
  sources?: UpdateSources;
  /** The clock the index clients' `checkedAt` comes from (Date.now by default, as market/wire.ts gives the clients): the private window. */
  now?(): number;
};
/** Each private source's client, and the changes of each (null: the official index's, which `client` tells). */
export type UpdateSources = {
  client(sourceId: string): Pick<MarketClient, 'catalog' | 'installGate' | 'state'> | undefined;
  sourceIds(): string[];
  /** The source's name for the update prompt; undefined for a source not in the list now (the review then ends `not_found`). */
  source(sourceId: string): { name: string } | undefined;
  /** Every state change of every index client, with its source (null: the official index); a private source's `checking` then `ok` is a verified check. */
  onChange(fn: (sourceId: string | null, s: IndexState) => void): () => void;
  /** One check of the source now that must verify its list (MarketSources.verifyNow): the user's Update of its plugin asks for no archive otherwise. */
  verifyNow(sourceId: string): Promise<boolean>;
};

/** An update on offer; `sourceId` the index it comes from (null: the official one), the one the plugin is bound to. */
type Cand = { id: string; type: 'plugin' | 'theme'; name: string; from: string; v: ListingVersion; sourceId: string | null };
/**
 * A staged plugin update held in this run: `dir` is <staging>/<random>/<id>, `rel` its `<random>/<id>`; `dev`/`ino` the identity the folder
 * had when it was staged and checked (state.json; absent for an entry written without one).
 */
type Up = { version: string; sha256: string; rel: string; dir: string; manifest: ManifestV1; dev?: string; ino?: string };
type Track = { to: string; phase: 'downloading' | 'applying' | 'failed'; error?: UpdateError; progress?: { received: number; total: number } };
type Staged = NonNullable<MarketStateData['staged']>;
/** An update applyStaged put in place at this start, until confirmStarted: `notice` (it applied by itself: a swap of this start, or a repaired automatic one), the record before it, the undo. */
type AtStart = { version: string; name: string; notice: boolean; prev: InstallRecord | undefined; rollback: (() => void) | null };
type Marks = 'skipped' | 'refused';

const STAGE_DIR = /^i-[A-Za-z0-9]{1,32}$/; // Installer.makeStaging's <random>
/** For privacy: how old a private source's verified check (its `checkedAt`) may be when its archive is asked for by itself. */
const FRESH_WINDOW_MS = 60_000;
const log = (line: string): void => { console.log(line); };
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[A-Za-z_]{1,32}$/.test(c) ? c : 'error'; };
const samePath = (a: string, b: string): boolean => path.relative(a, b) === '';
class UpdateFail extends Error { constructor(readonly error: InstallError) { super(`update: ${error}`); } }
class NeedsReview extends Error { constructor() { super('update: needs review'); } }
const gt = (a: string, b: string): boolean => { try { return semver.gt(a, b); } catch { return false; } };
/**
 * The staged folder is still the one that was staged and checked (the identity state.json kept for it). What the record
 * then calls the marketplace's ("signed") is a folder installed from the marketplace by identity, not its files checked again (platform-notes).
 */
const sameStaged = (s: { dev?: string; ino?: string }, now: { dev: string; ino: string }): boolean =>
  s.dev === undefined || s.ino === undefined || (s.dev === now.dev && s.ino === now.ino);

export class PluginUpdates {
  private readonly fs: SwapFs;
  private readonly staging: string;
  private readonly fns = new Set<() => void>();
  private readonly tracks = new Map<string, Track>();
  private readonly ups = new Map<string, Up>();
  private readonly chains = new Map<string, Promise<unknown>>(); // one update of an id at a time (a background stage, the user's update)
  private readonly work = new Set<Promise<unknown>>();
  private readonly atStart = new Map<string, AtStart>();
  private readonly repairs = new Set<string>(); // crash repairs that could not finish at this start: their entry and parked old version wait for the next one
  // `busy`: state.json was held by another process when it was read: the view is empty for now, nothing is written from it, and the
  // next look reads the file again.
  private mem: { staged: Staged; skipped: Record<string, string>; refused: Record<string, string>; auto: boolean; busy?: true } | null = null;
  private loaded = false; // the staged entries of state.json read into `ups`
  private queued = false;
  private sig = '';
  private bg = new AbortController(); // the automatic downloads': aborted when "Check for updates" goes off
  // For privacy: the private sources whose check just verified their list (`checking`, then `ok`), each with that check's
  // `checkedAt`, until the next look takes them; and each source's last phase heard. Only that look may download an update from the source by
  // itself, and only while that check is the source's `ok` and at most FRESH_WINDOW_MS old (stillFresh, right before the request).
  private fresh = new Map<string, number>();
  private readonly phases = new Map<string, IndexState['phase']>();
  private readonly now: () => number;

  constructor(private readonly d: PluginUpdatesDeps) {
    this.fs = d.fs ?? productSwapFs();
    this.now = d.now ?? Date.now;
    this.staging = path.dirname(d.journal);
    const look = (): void => { // a new look at an index: a failed background attempt may be tried again
      for (const [id, t] of this.tracks) if (t.phase === 'failed') this.tracks.delete(id);
      this.refresh();
    };
    d.client.onChange(look);
    d.sources?.onChange((sourceId, s) => { // the official index's changes come through d.client
      if (sourceId === null) return;
      const was = this.phases.get(sourceId);
      this.phases.set(sourceId, s.phase);
      if (s.phase === 'ok' && was === 'checking') this.fresh.set(sourceId, s.checkedAt); // a check verified a head just now (a 304 never answers a source)
      look();
    });
    d.registry.onState(() => this.refresh());
  }

  // ---- the view --------------------------------------------------------------------------------------------------------------------

  /** Looks again (coalesced): rows, stale staged copies and skips, and the background work of the automatic updates. */
  refresh(): void {
    if (this.queued) return;
    this.queued = true;
    const p = Promise.resolve().then(() => { this.queued = false; this.check(); }).catch(e => log(`MARKET update_check_failed ${codeOf(e)}`));
    this.hold(p);
  }

  view(): PluginUpdatesView {
    const rows: PluginUpdateRow[] = [];
    let upToDate = 0;
    for (const l of this.listings()) {
      if (!this.eligible(l)) continue;
      const c = this.candidateIn(l);
      if (c) rows.push(this.rowFor(c)); else upToDate++;
    }
    rows.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { index: this.d.client.state(), auto: this.auto(), rows, upToDate };
  }

  /** The update on offer for the plugin (not one the user kept the old version over), or null: the tile's and the Plugins row's "Update". */
  updateOf(id: string): { version: string; review: boolean } | null {
    const c = this.candidateOf(id);
    if (!c) return null;
    const r = this.rowFor(c);
    return r.skipped ? null : { version: r.to, review: r.review };
  }

  auto(): boolean { return this.state().auto; }

  setAuto(on: boolean): void {
    const s = this.state();
    s.auto = on === true;
    if (!this.d.state.patch({ autoPlugins: s.auto })) log('MARKET update_auto_unsaved');
    this.refresh();
    this.changed();
  }

  onChange(fn: () => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn); }; }

  /**
   * The app's "Check for updates" switch changed (main.ts, through market/wire.ts UpdateCheckSwitch); `checkOn` tells which
   * way. Off: an automatic download in flight ends at once and nothing it fetched is staged (the user's own Update goes on). Either way a new
   * look: off, nothing new is fetched or applied by itself; on, the automatic updates resume (the index client's check that follows brings
   * a newer index).
   */
  checkChanged(): void {
    if (!this.checkOnNow()) { this.bg.abort(); this.bg = new AbortController(); }
    this.refresh();
  }

  /** Resolves once no look and no update is running (tests). */
  async settled(): Promise<void> {
    for (let i = 0; i < 1000 && this.work.size > 0; i++) await Promise.all([...this.work]);
  }

  // ---- the user's update -----------------------------------------------------------------------------------------------------------

  /**
   * The user's Update (or Review). A plain one is applied now (a running plugin restarts with it); a review one opens the prompt on the staged
   * manifest. A version the user kept the old one over is left alone unless `force` ("Update anyway"). Answers `updated`, or the row as it is.
   */
  update(id: string, o: { force?: boolean } = {}): Promise<UpdateResult> {
    if (typeof id !== 'string' || !isPluginId(id)) return Promise.resolve(this.failRow(typeof id === 'string' ? id : '', 'not_found'));
    const force = o?.force === true;
    return this.run(id, () => this.userUpdate(id, force));
  }

  private async userUpdate(id: string, force: boolean): Promise<UpdateResult> {
    const c0 = this.candidateOf(id);
    const gate = this.gateOk(id);
    if (!c0) return this.failRow(id, gate ? 'not_found' : 'not_allowed');
    const row = this.rowFor(c0);
    if (row.skipped && !force) return row; // kept: nothing asked, nothing fetched
    if (!gate) return this.failed(c0, 'not_allowed');
    if (c0.type === 'theme') return this.themeUpdate(c0, true);
    let c = c0;
    if (c0.sourceId !== null && !this.upFor(c0)) {
      // For privacy: an update that has to download checks the source first; a head that fails (or update checks off) ends it
      // `offline` with no archive request, and the version comes from the catalog that check verified (a staged copy of another version goes
      // below). A staged copy of this version asks nothing of the source, so it applies without a check (checks off, the source down).
      let ok = false;
      try { ok = (await this.d.sources?.verifyNow(c0.sourceId)) === true; } catch { ok = false; }
      if (!ok) return this.failed(c0, 'offline');
      const now = this.candidateOf(id);
      if (!now) return this.failRow(id, this.gateOk(id) ? 'not_found' : 'not_allowed');
      if (!this.gateOk(id)) return this.failed(now, 'not_allowed');
      const r = this.rowFor(now);
      if (r.skipped && !force) return r;
      c = now;
    }
    let up = this.upFor(c);
    if (!up) {
      const r = await this.stageFor(c);
      if ('error' in r) return this.rowFor(c);
      up = r;
    }
    const now = this.candidateOf(id);
    if (!now || now.v.version !== up.version) { this.drop(id); return this.failed(c, 'not_found'); } // the catalog moved during the download
    return this.reviewOf(up) ? this.review(now, up) : this.swapIn(now, up, { restart: false, notice: false });
  }

  /**
   * The review prompt (`recordDeny: false`: a Deny writes nothing; `keep`: the installed version, unless it is revoked). Its `current` is the preconditions of the
   * swap, so an uninstall, a revocation or a closed gate that came while it was open leaves no grant behind. Allow: the data wipe (when announced)
   * after the plugin stopped and its pages closed, then the swap; nothing of the old version is stopped before the answer.
   */
  private async review(c: Cand, up: Up): Promise<UpdateResult> {
    const id = c.id;
    const prev = this.d.registry.manifestOf(id);
    if (!prev) return this.failed(c, 'not_found');
    let providers: Providers;
    try { providers = this.d.providersFor(up.manifest); } catch { return this.failed(c, 'unavailable'); }
    const before: GrantRecord | undefined = this.d.grants.get(id);
    const identity = this.identityOf(id, prev, up.manifest); // Minor 4: the prompt shows what the row shows
    // A revoked installed version cannot run, so the prompt offers no "Keep <old>" ("Don't allow"; the plugin stays off). In doubt: none.
    const keep = this.revoked(id, prev.version) ? {} : { keep: prev.version };
    // The prompt names the index. A source whose name cannot be read now is never named as another index: not_found, nothing asked.
    let sourceIndex: SourceIndex = { kind: 'official' };
    if (c.sourceId !== null) {
      let name: string | undefined;
      try { name = this.d.sources?.source(c.sourceId)?.name; } catch { name = undefined; }
      if (typeof name !== 'string' || name === '') { this.drop(id); return this.failed(c, 'not_found'); }
      sourceIndex = { kind: 'private', name };
    }
    let answered: 'allow' | 'deny' | null = null, promptFailed = false, wipeFailed = false, stoppedLive = false;
    const prompter: PermissionPrompter = {
      ask: async req => {
        // An optional-only ask has no Keep: its refusal, "Not now", applies the update with the items declined, so it counts as an
        // Allow here. A Not now that ends with no grant is a failed update, never a kept (skipped) version.
        try { const a = await this.d.prompter.ask(req); answered = a.decision === 'allow' || req.optionalOnly === true ? 'allow' : 'deny'; return a; }
        catch (e) { promptFailed = true; log(`MARKET update_prompt_failed ${id} ${codeOf(e)}`); throw e; }
      },
    };
    const hooks: GrantHooks = {
      wipe: async prompted => {
        const s = this.d.registry.state(id);
        if (s === 'running' || s === 'starting') stoppedLive = true;
        await this.d.registry.stopAndWait(id); // the wipe meets no live page of the plugin
        try { await this.d.reset(id, prompted); } catch (e) { wipeFailed = true; log(`MARKET update_reset_failed ${id} ${codeOf(e)}`); throw e; }
      },
      ...(this.d.ownerDeletes ? { narrow: async (keep: number[] | 'none') => {
        const s = this.d.registry.state(id);
        if (s === 'running' || s === 'starting') stoppedLive = true;
        await this.d.registry.stopAndWait(id);
        try { await this.d.ownerDeletes!.narrow(id, keep, { restart: false }); } catch (e) { wipeFailed = true; log(`MARKET update_narrow_failed ${id} ${codeOf(e)}`); throw e; }
      } } : {}),
    };
    let granted: unknown = null;
    try {
      granted = await ensureGrant(this.d.grants, prompter, up.manifest, providers, hooks,
        { recordDeny: false, source: 'market', ...keep, ...(identity ? { identity } : {}), sourceIndex, ...(up.manifest.id === id && this.firstPartyExempt(id) ? { firstPartyExempt: true } : {}),
          ...(wasmGainReviewed(up.manifest, prev) ? { wasmGain: true } : {}), // a refusal keeps `prev`, never an optional-only Not now
          current: () => this.applyCheck(id, up) === null });
    } catch { granted = null; }
    // No await between the answer and replaceFiles: a start of the old version queued behind this prompt is no longer current once it begins.
    if (granted !== null) return this.swapIn(c, up, { restart: stoppedLive, notice: false, reviewed: true, undoGrant: { before } });
    if (stoppedLive) void this.d.registry.activate(id).catch(e => log(`MARKET update_restart_failed ${id} ${codeOf(e)}`)); // the old grant stands
    if (wipeFailed) { this.drop(id); return this.failed(c, 'disk'); }
    if (promptFailed) { this.drop(id); return this.failed(c, 'unavailable'); }
    if (answered !== 'deny') { this.drop(id); return this.failed(c, this.applyCheck(id, up) ?? 'not_found'); } // the preconditions failed: nothing written
    // Keep: the old version stays as it is, the staged copy goes, this version is not offered by itself again.
    this.drop(id);
    this.setMark('skipped', id, up.version);
    this.tracks.delete(id);
    log(`MARKET update_kept ${id} ${up.version}`);
    this.changed();
    return this.rowFor(c);
  }

  // ---- the background --------------------------------------------------------------------------------------------------------------

  private check(): void {
    const fresh = this.fresh; // this look takes them, whatever it then does: a later look (a registry change, the switch) never downloads from a source
    this.fresh = new Map();
    if (this.mem?.busy) { this.mem = null; this.loaded = false; } // read again: what it names must not be lost or written over
    const st = this.state();
    if (st.busy) { this.changed(); return; } // still held: nothing dropped, cleared, fetched or applied until it reads (the next look)
    this.loadUps();
    const cands = new Map<string, Cand>();
    for (const l of this.listings()) { const c = this.candidateIn(l); if (c) cands.set(c.id, c); }
    // A staged copy that is no longer the update on offer (a newer version, a revocation, the update applied another way) goes. An id the
    // registry does not hold (not registered yet, or uninstalled) is left to the next start.
    for (const id of new Set([...Object.keys(st.staged), ...this.ups.keys()])) {
      if (this.chains.has(id) || this.repairs.has(id) || this.d.registry.manifestOf(id) === undefined) continue;
      const c = cands.get(id), up = this.ups.get(id), s = Object.hasOwn(st.staged, id) ? st.staged[id] : undefined;
      const version = up?.version ?? s?.version, sha = up?.sha256 ?? s?.sha256;
      if (!c || c.type !== 'plugin' || c.v.version !== version || c.v.archive.sha256.toLowerCase() !== sha) { log(`MARKET update_dropped ${id}`); this.drop(id); }
    }
    // A skip (or a refusal) ends when a newer version is on offer or the installed one reached it.
    for (const key of ['skipped', 'refused'] as const) {
      for (const [id, v] of Object.entries(st[key])) {
        const c = cands.get(id);
        const installed = this.d.registry.manifestOf(id)?.version ?? this.d.themes.list().find(p => p.id === id && p.source === 'added')?.version;
        if ((c && gt(c.v.version, v)) || (installed !== undefined && !gt(v, installed))) this.setMark(key, id, undefined);
      }
    }
    if (this.autoOn()) {
      for (const c of cands.values()) {
        if (!this.gateOk(c.id)) continue; // the gate of the index it updates from (per source)
        const now = this.state();
        if (this.chains.has(c.id) || now.skipped[c.id] === c.v.version || now.refused[c.id] === c.v.version) continue; // kept, or refused by the registry
        const t = this.tracks.get(c.id);
        if (t && t.to === c.v.version) continue; // downloading, applying, or failed: tried again at the next look at the index
        if (c.type === 'theme') { const sig = this.bg.signal; void this.run(c.id, () => this.themeUpdate(c, false, sig)); continue; }
        const up = this.upFor(c);
        if (!up) {
          // For privacy: a private source's archive only on the look its own verified check started (at most once per check:
          // the look takes it); never on the load, checking, error or stale looks, nor on an `ok` held for hours (a registry change, setAuto).
          const at = c.sourceId === null ? null : fresh.get(c.sourceId);
          if (at === undefined) continue;
          if (!this.previewReview(c)) void this.run(c.id, () => this.autoStage(c, at));
          continue;
        }
        if (!this.reviewOf(up) && this.mayApplyNow(c.id)) void this.run(c.id, () => this.applyPlain(c.id));
      }
    }
    this.changed();
  }

  /** "Update plugins automatically" and the app's "Check for updates" both on: updates are fetched and applied by themselves. */
  private autoOn(): boolean { return this.checkOnNow() && this.auto(); }

  /** The app's "Check for updates" (absent: on; a throw: off). */
  private checkOnNow(): boolean {
    try { return this.d.checkOn?.() !== false; } catch { return false; }
  }

  private autoOk(id: string): boolean { return this.autoOn() && this.gateOk(id); }

  /** Not running and no grant decision of it open: a plain update may be swapped in now. */
  private mayApplyNow(id: string): boolean {
    const s = this.d.registry.state(id);
    return (s === 'stopped' || s === 'suspended' || s === 'disabled') && !grantPending(this.d.grants, id);
  }

  /**
   * `at`: the `checkedAt` of the private source's verified check whose look queued this (null for the official index). Right before the
   * request (stageFor asks for the archive with no await before it), a private source's update downloads only while that check is still the
   * source's `ok` and at most FRESH_WINDOW_MS old (stillFresh); else nothing is asked for and it waits for the next verified check.
   */
  private async autoStage(c0: Cand, at: number | null): Promise<UpdateResult | null> {
    const c = this.candidateOf(c0.id);
    if (!this.autoOk(c0.id) || !c || c.type !== 'plugin' || c.v.version !== c0.v.version || this.previewReview(c)) return null;
    if (c.sourceId !== null && (c.sourceId !== c0.sourceId || at === null || !this.stillFresh(c.sourceId, at))) { log(`MARKET update_wait_check ${c.id}`); return null; }
    const r = await this.stageFor(c, this.bg.signal);
    return 'error' in r ? null : this.applyPlain(c.id);
  }

  /**
   * For privacy: the source's client still holds the `ok` of the check made at `at` (no check since, none
   * in flight, none failed, not stale) and that check is at most FRESH_WINDOW_MS old on the injected clock (a clock that went back: no).
   */
  private stillFresh(sourceId: string, at: number): boolean {
    try {
      const s = this.d.sources?.client(sourceId)?.state();
      const age = this.now() - at;
      return s?.phase === 'ok' && s.checkedAt === at && age >= 0 && age <= FRESH_WINDOW_MS;
    } catch { return false; }
  }

  /**
   * A staged update applied by itself, when it needs no review (the staged manifest decides: it may provide a service the listing could not
   * show) and the plugin is (still) not running. One that needs review waits for the user's Review.
   */
  private async applyPlain(id: string): Promise<UpdateResult | null> {
    const c = this.candidateOf(id);
    const up = c ? this.upFor(c) : undefined;
    if (!c || !up) return null;
    if (this.reviewOf(up)) { log(`MARKET update_review ${id} ${up.version}`); this.changed(); return null; }
    if (!this.autoOk(id) || !this.mayApplyNow(id)) return null;
    return this.swapIn(c, up, { restart: false, notice: true });
  }

  // ---- staging and the swap --------------------------------------------------------------------------------------------------------

  /** `signal`: an automatic update's (this.bg); once it aborted ("Check for updates" off) nothing is staged, even a download that finished. */
  private async stageFor(c: Cand, signal?: AbortSignal): Promise<Up | { error: InstallError }> {
    if (signal?.aborted) { this.stopped(c); return { error: 'offline' }; }
    if (this.ups.has(c.id) || Object.hasOwn(this.state().staged, c.id)) this.drop(c.id); // an older staged copy
    this.setTrack(c, { phase: 'downloading', progress: { received: 0, total: c.v.archive.size } });
    let s: Awaited<ReturnType<Installer['stage']>>;
    try {
      s = await this.d.installer.stage(c.id, c.v, (x: InstallState) => {
        if (x.phase === 'downloading') this.setTrack(c, { phase: 'downloading', progress: { received: x.received, total: x.total } });
      }, signal, c.sourceId);
    } catch (e) { log(`MARKET update_stage_bug ${c.id} ${codeOf(e)}`); s = { id: c.id, phase: 'failed', error: 'disk' }; }
    if (signal?.aborted) { if (!('phase' in s)) s.cleanup(); this.stopped(c); return { error: 'offline' }; }
    if ('phase' in s) { const error: InstallError = s.phase === 'failed' ? s.error : 'disk'; this.failed(c, error); return { error }; }
    const rel = path.relative(this.staging, s.dir).split(path.sep);
    if (rel.length !== 2 || !STAGE_DIR.test(rel[0]) || rel[1] !== c.id) { s.cleanup(); this.failed(c, 'disk'); return { error: 'disk' }; }
    const idn = dirIdentity(s.dir); // the crash repair at a start asks the installed folder for it; every swap asks the staged one
    const up: Up = { version: c.v.version, sha256: s.sha256, rel: rel.join('/'), dir: s.dir, manifest: s.manifest, ...(idn ? { dev: idn.dev, ino: idn.ino } : {}) };
    this.ups.set(c.id, up);
    const st = this.state();
    st.staged = { ...st.staged, [c.id]: { version: up.version, sha256: up.sha256, dir: up.rel, ...(idn ? { dev: idn.dev, ino: idn.ino } : {}) } };
    if (st.busy || !this.d.state.patch({ staged: st.staged })) log(`MARKET update_staged_unsaved ${c.id}`); // this run keeps it; the next start cleans it
    this.tracks.delete(c.id);
    log(`MARKET update_staged ${c.id} ${up.version}`);
    this.changed();
    return up;
  }

  /**
   * The preconditions of the swap, checked after the prompt and again inside replaceFiles: null, or why not. The staged copy must be the
   * version (by SHA-256) the index the plugin is bound to lists now: a copy staged from another index is never swapped in.
   */
  private applyCheck(id: string, up: Up): InstallError | null {
    if (!this.gateOk(id)) return 'not_allowed';
    if (this.pending(id)) return 'busy';
    if (this.builtIn(id)) return 'built_in';
    const m = this.d.registry.manifestOf(id), dir = this.d.registry.dirOf(id);
    if (!m || !dir || !samePath(dir, path.join(this.d.installedDir, id))) return 'busy'; // uninstalled or replaced meanwhile
    const l = this.listing(id);
    const v = l?.type === 'plugin' ? l.versions.find(x => x.version === up.version && x.archive.sha256.toLowerCase() === up.sha256) : undefined;
    if (!v) return 'not_found';
    if (v.engines === undefined || !semver.satisfies(HOST_API.version, v.engines)) return 'incompatible_api';
    if (this.revoked(id, up.version)) return 'revoked';
    if (!gt(up.version, m.version)) return 'not_found';
    return null;
  }

  /**
   * The swap through the registry. `restart`: the plugin was stopped for the data wipe and runs again with the new files. `reviewed`: the user
   * allowed it in the review prompt (a plain update is checked again inside the swap: it may need review by then). `undoGrant`: the grant
   * the prompt wrote, taken back when the update does not end installed, before the old version is started again.
   */
  private async swapIn(c: Cand, up: Up, o: { restart: boolean; notice: boolean; reviewed?: boolean; undoGrant?: { before: GrantRecord | undefined } }): Promise<UpdateResult> {
    const id = c.id, T = path.join(this.d.installedDir, id);
    this.setTrack(c, { phase: 'applying' });
    let held = false; // a step could not be undone: the journal, the entry and the staging folder stay for the next start
    // The review's grant goes back before the old version starts again (replaceFiles `failed`), never after: read against the new
    // version's grant, the old version's start could fire the data reset and wipe its own data. Once only (a throw before the stop: the catch).
    let undone = false;
    const undoGrant = async (): Promise<void> => { if (!o.undoGrant || undone) return; undone = true; await this.undoGrant(id, o.undoGrant.before); };
    try {
      await this.d.registry.replaceFiles(id, async () => {
        const why = this.applyCheck(id, up);
        if (why !== null) throw new UpdateFail(why);
        if (o.reviewed !== true && this.reviewOf(up)) throw new NeedsReview(); // the grant or the record changed while the plugin stopped
        const idn = dirIdentity(up.dir); // before the rename (6b carry): the record names the folder that was checked
        if (idn === null) throw new UpdateFail('disk');
        if (!sameStaged(up, idn)) { log(`MARKET update_staged_replaced ${id}`); throw new UpdateFail('disk'); } // not the folder staged
        const prev = this.d.records.get(id);
        if (!this.markSwap(id, { version: up.version, sha256: up.sha256, dir: up.rel, dev: idn.dev, ino: idn.ino }, prev, o.notice)) throw new UpdateFail('disk');
        const r = swapPluginDir(up.dir, T, this.d.journal, this.fs);
        if (!r.ok) {
          if (r.code === 'undo_failed' || this.journalThere()) held = true;
          log(`MARKET update_swap_failed ${id} ${r.step} ${r.code}`);
          throw new UpdateFail('disk');
        }
        try {
          this.d.records.set(id, this.updateRecord(id, prev, { version: up.version, sha256: up.sha256, dev: idn.dev, ino: idn.ino }));
        } catch (e) {
          log(`MARKET update_record_failed ${id} ${codeOf(e)}`);
          try { r.rollback(); } catch (u) { held = true; log(`MARKET update_rollback_failed ${id} ${codeOf(u)}`); }
          throw new UpdateFail('disk');
        }
        return {
          rollback: () => {
            // The record first: a crash inside the folder rollback leaves the record of the folder the journal puts back at the next start.
            try { if (prev) this.d.records.set(id, prev); else this.d.records.delete(id); } catch (e) { log(`MARKET update_record_restore_failed ${id} ${codeOf(e)}`); }
            try { r.rollback(); } catch (u) { held = true; log(`MARKET update_rollback_failed ${id} ${codeOf(u)}`); throw u; }
          },
        };
      }, { restart: o.restart, failed: undoGrant });
    } catch (e) {
      if (e instanceof NeedsReview) { // nothing moved: the staged copy stays for the user's Review
        this.tracks.delete(id);
        log(`MARKET update_review ${id} ${up.version}`);
        this.changed();
        return this.rowFor(c);
      }
      const code = codeOf(e);
      // The registry refused the new folder (replaceFiles rolled it back): not fetched by itself again until a newer version.
      const refused = !(e instanceof UpdateFail) && (code === 'service_conflict' || code === 'bad_manifest');
      const error: UpdateError = e instanceof UpdateFail ? e.error : refused ? 'refused' : code === 'not_found' ? 'not_found' : code === 'unavailable' ? 'busy' : refusalCode(code);
      if (refused) { this.setMark('refused', id, up.version); log(`MARKET update_refused ${id} ${up.version}`); }
      await undoGrant();
      if (held || this.journalThere()) log(`MARKET update_held ${id}`); else this.drop(id);
      return this.failed(c, error);
    }
    this.tracks.delete(id);
    this.drop(id); // the entry and the staging folder, with the old version parked in it
    this.setMark('skipped', id, undefined);
    this.setMark('refused', id, undefined);
    log(`MARKET update_applied ${id} ${up.version}`);
    if (o.notice) this.notify(c.name, up.version);
    this.changed();
    return { id, phase: 'updated', version: up.version };
  }

  private async undoGrant(id: string, before: GrantRecord | undefined): Promise<void> {
    try { if (before) this.d.grants.set(before); else await forgetGrant(this.d.grants, id); }
    catch (e) { log(`MARKET update_grant_undo_failed ${id} ${codeOf(e)}`); }
  }

  /** A theme package update: its bytes checked as an install checks them, then added over the old package (values only, no prompt). */
  /** `signal` as for stageFor: an automatic theme update stops before it applies once "Check for updates" went off. */
  private async themeUpdate(c: Cand, user: boolean, signal?: AbortSignal): Promise<UpdateResult> {
    if (signal?.aborted) return this.stopped(c);
    this.setTrack(c, { phase: 'downloading', progress: { received: 0, total: c.v.archive.size } });
    let r: Awaited<ReturnType<Installer['stageTheme']>>;
    try {
      r = await this.d.installer.stageTheme(c.id, c.v, (x: InstallState) => {
        if (x.phase === 'downloading') this.setTrack(c, { phase: 'downloading', progress: { received: x.received, total: x.total } });
      }, signal);
    } catch (e) { log(`MARKET update_stage_bug ${c.id} ${codeOf(e)}`); r = { id: c.id, phase: 'failed', error: 'disk' }; }
    if (signal?.aborted) return this.stopped(c);
    if ('phase' in r) return this.failed(c, r.phase === 'failed' ? r.error : 'disk');
    const now = this.candidateOf(c.id);
    if (!this.d.client.installGate().ok) return this.failed(c, 'not_allowed');
    if (!now || now.v.version !== c.v.version) return this.failed(c, 'not_found');
    this.setTrack(c, { phase: 'applying' });
    let result: string;
    try { result = (await this.d.themes.addBytes(r.json, r.license)).result; }
    catch (e) { const k = codeOf(e); return this.failed(c, k === 'too_large' ? 'theme_full' : k === 'bad_params' ? 'archive' : 'disk'); }
    if (result !== 'updated') return this.failed(c, 'busy');
    this.tracks.delete(c.id);
    this.setMark('skipped', c.id, undefined);
    log(`MARKET update_applied ${c.id} ${c.v.version}`);
    if (!user) this.notify(c.name, c.v.version);
    this.changed();
    return { id: c.id, phase: 'updated', version: c.v.version };
  }

  // ---- at start --------------------------------------------------------------------------------------------------------------------

  /**
   * At start, after Installer.recover() and before any plugin is registered (main.ts): every staged update that still applies, needs no review
   * and may apply by itself ("Update plugins automatically" and "Check for updates" on) is swapped in directly and recorded; its parked old
   * version stays until `confirmStarted()`. A review update, one waiting for the switches or for a verified index stays; every other entry goes
   * (a bundled id, an uninstall pending, nothing installed, a version that is not newer, refused before, no longer the catalog's, across an API
   * major or revoked). A swap journal still there (recover failed) leaves everything as it is. Never throws.
   */
  async applyStaged(): Promise<void> {
    try {
      if (this.journalThere()) { log('MARKET update_staged_held journal'); return; }
      const st = this.state();
      for (const [id, s] of Object.entries(st.staged)) {
        let what: 'keep' | 'drop' | 'applied';
        try { what = this.applyAtStart(id, s); } catch (e) {
          log(`MARKET update_start_failed ${id} ${codeOf(e)}`);
          what = this.journalThere() ? 'keep' : this.parked(id, s) ? this.waitRepair(id) : 'drop'; // Minor 2: never the parked old version
        }
        if (what === 'drop') this.drop(id);
        else if (what === 'keep') this.loadUp(id, s);
        // 'applied': confirmStarted() keeps it or puts the old version back
      }
      this.loaded = true;
    } catch (e) { log(`MARKET update_start_failed ${codeOf(e)}`); }
  }

  /**
   * At start, right after startAll registered every plugin (main.ts; it registers synchronously): an update applyStaged put in place stays
   * when the registry holds its new version from the installed folder (then its staging folder goes, with the old version parked in it, and
   * one notice). One the registry refused (a service another plugin provides, the names rule) is undone before anything of it runs: the record
   * first, then the folder (journaled), and the old version is registered and started as startAll starts a plugin; the version is remembered
   * as refused. A rollback that fails leaves the journal for the next start. Never throws.
   */
  confirmStarted(): void {
    for (const [id, a] of [...this.atStart]) {
      this.atStart.delete(id);
      try { this.confirmOne(id, a); } catch (e) { log(`MARKET update_start_failed ${id} ${codeOf(e)}`); }
    }
    this.changed();
  }

  private confirmOne(id: string, a: AtStart): void {
    const T = path.join(this.d.installedDir, id), dir = this.d.registry.dirOf(id);
    if (this.d.registry.manifestOf(id)?.version === a.version && dir !== undefined && samePath(dir, T)) {
      this.drop(id);
      if (a.notice) { log(`MARKET update_applied ${id} ${a.version}`); this.notify(a.name, a.version); }
      return;
    }
    log(`MARKET update_refused ${id} ${a.version}`);
    this.setMark('refused', id, a.version);
    try { if (a.prev) this.d.records.set(id, a.prev); else this.d.records.delete(id); } catch (e) { log(`MARKET update_record_restore_failed ${id} ${codeOf(e)}`); }
    if (!a.rollback) { this.drop(id); return; } // the old version is no longer parked: nothing to put back
    try { a.rollback(); } catch (e) { log(`MARKET update_rollback_failed ${id} ${codeOf(e)}`); return; } // the journal finishes it at the next start
    this.drop(id);
    const r = this.d.registry.addPluginDir(T);
    if (!r.ok) { log(`MARKET update_restore_refused ${id} ${r.code}`); return; }
    void this.d.registry.startAdded(id).catch(e => log(`MARKET update_restart_failed ${id} ${codeOf(e)}`));
  }

  private applyAtStart(id: string, s: Staged[string]): 'keep' | 'drop' | 'applied' {
    const parts = s.dir.split('/');
    if (!isPluginId(id) || parts.length !== 2 || !STAGE_DIR.test(parts[0]) || parts[1] !== id) return 'drop';
    if (this.builtIn(id) || this.pending(id)) return 'drop';
    const F = path.join(this.staging, parts[0], id), O = F + '.old', T = path.join(this.d.installedDir, id);
    const there = (p: string): boolean => { try { return this.fs.exists(p); } catch { return true; } };
    if (!there(T)) return 'drop';
    const repair = !there(F), parked = repair && there(O);
    const inst = inspectPluginDir(this.d.installedDir, id, true);
    if (inst === null || 'refused' in inst) return parked ? this.waitRepair(id) : 'drop'; // Minor 2: a plugin.json held for a moment never costs the old version
    if (repair) return this.repairAtStart(id, s, F, T, parked, inst.manifest);
    if (this.state().refused[id] === s.version) return 'drop';
    const staged = inspectPluginDir(path.dirname(F), id, true);
    if (staged === null || 'refused' in staged || staged.manifest.version !== s.version) return 'drop';
    if (!gt(s.version, inst.manifest.version)) return 'drop';
    if (!this.gateOk(id)) return 'keep'; // waits for a verified index (the one it is bound to)
    const l = this.listing(id);
    const v = l?.type === 'plugin' ? l.versions.find(x => x.version === s.version && x.archive.sha256.toLowerCase() === s.sha256) : undefined;
    if (!v || v.engines === undefined || !semver.satisfies(HOST_API.version, v.engines) || this.revoked(id, s.version)) return 'drop';
    // Review (in doubt: yes), or a switch off: it waits for the user.
    if (!this.autoOn() || this.needsReview(staged.manifest, inst.manifest)) return 'keep';
    const idn = dirIdentity(F);
    if (idn === null) return 'drop';
    if (!sameStaged(s, idn)) { log(`MARKET update_staged_replaced ${id}`); return 'drop'; } // not the folder staged and checked
    const prev = this.d.records.get(id);
    if (!this.markSwap(id, { version: s.version, sha256: s.sha256, dir: s.dir, dev: idn.dev, ino: idn.ino }, prev, true)) return 'keep'; // Minor 1: no swap a repair could not undo
    const r = swapPluginDir(F, T, this.d.journal, this.fs);
    if (!r.ok) { log(`MARKET update_swap_failed ${id} ${r.step} ${r.code}`); return r.code === 'undo_failed' || this.journalThere() ? 'keep' : 'drop'; }
    try {
      this.d.records.set(id, this.updateRecord(id, prev, { version: s.version, sha256: s.sha256, dev: idn.dev, ino: idn.ino }));
    } catch (e) {
      log(`MARKET update_record_failed ${id} ${codeOf(e)}`);
      try { r.rollback(); } catch (u) { log(`MARKET update_rollback_failed ${id} ${codeOf(u)}`); return 'keep'; }
      return 'drop';
    }
    this.atStart.set(id, { version: s.version, name: staged.manifest.name, notice: true, prev, rollback: () => r.rollback() });
    return 'applied';
  }

  /**
   * The staged folder is gone but its entry is there: a swap of an earlier run that went past step 2 and stopped before its commit. The
   * installed folder is recorded as the marketplace's only when it is the folder that was staged (the identity state.json kept); while
   * the old version is still parked it waits for confirmStarted like a swap of this start, with the record the swap replaced (the entry's
   * `prev`; an entry without one: the record now, unless it already names the new folder) and the notice an automatic swap owes
   * (`auto`). A repair that cannot finish while the old version is parked (the folder's identity unreadable) or whose record cannot
   * be written leaves the entry, and the parked folder, for the next start.
   */
  private repairAtStart(id: string, s: Staged[string], F: string, T: string, parked: boolean, m: ManifestV1): 'keep' | 'drop' | 'applied' {
    if (m.version !== s.version || s.dev === undefined || s.ino === undefined) return 'drop';
    const idn = dirIdentity(T);
    if (idn === null) return parked ? this.waitRepair(id) : 'drop';
    if (idn.dev !== s.dev || idn.ino !== s.ino) return 'drop';
    const before = this.d.records.get(id);
    const named = before !== undefined && before.version === s.version && before.dev === s.dev && before.ino === s.ino;
    const prev = s.prev !== undefined ? s.prev ?? undefined : named ? undefined : before;
    try {
      this.d.records.set(id, this.updateRecord(id, prev ?? before, { version: s.version, sha256: s.sha256, dev: idn.dev, ino: idn.ino }));
    } catch (e) { log(`MARKET update_record_failed ${id} ${codeOf(e)}`); return this.waitRepair(id); }
    log(`MARKET update_repaired ${id} ${s.version}`);
    if (!parked) return 'drop';
    this.atStart.set(id, { version: s.version, name: m.name, notice: s.auto === true, prev, rollback: () => rollbackSwap(F, T, this.d.journal, this.fs) });
    return 'applied';
  }

  /** Minor 2: a crash repair waits for the next start; this run leaves its entry and its staging folder (the parked old version) alone. */
  private waitRepair(id: string): 'keep' {
    this.repairs.add(id);
    log(`MARKET update_repair_waits ${id}`);
    return 'keep';
  }

  /** The old version of the staged entry is parked at `<staging>/<random>/<id>.old` (in doubt: yes). */
  private parked(id: string, s: Staged[string]): boolean {
    const parts = s.dir.split('/');
    if (parts.length !== 2 || !STAGE_DIR.test(parts[0]) || parts[1] !== id) return false;
    try { return this.fs.exists(path.join(this.staging, parts[0], `${id}.old`)); } catch { return true; }
  }

  /**
   * Minor 1: right before a swap its staged entry takes the install record the swap replaces (`prev`, null for none) and whether the update
   * applies by itself (`auto`). False, and nothing is swapped, when state.json could not be written.
   */
  private markSwap(id: string, entry: Staged[string], prev: InstallRecord | undefined, auto: boolean): boolean {
    const st = this.state();
    const next = { ...st.staged, [id]: { ...entry, prev: prev ?? null, auto } };
    if (st.busy || !this.d.state.patch({ staged: next })) { log(`MARKET update_staged_unsaved ${id}`); return false; }
    st.staged = next;
    return true;
  }

  // ---- candidates and rows ---------------------------------------------------------------------------------------------------------

  /**
   * The index the installed plugin `id` updates from: a private source's id when its record is bound to one; null, the official
   * index (a record without a source, or none: a manual copy, a theme package); undefined while that is not known (the records held).
   */
  private sourceFor(id: string): string | null | undefined {
    let b: string | null | undefined | 'busy';
    try { b = this.d.records.boundSource(id); } catch { return undefined; }
    return b === 'busy' ? undefined : b ?? null;
  }

  /** The client of the index `sourceId` (null: the official one), or undefined for a source without one. */
  private clientFor(sourceId: string | null): Pick<MarketClient, 'catalog' | 'installGate'> | undefined {
    if (sourceId === null) return this.d.client;
    try { return this.d.sources?.client(sourceId); } catch { return undefined; }
  }

  /** The install gate of the index `id` updates from (per source): closed for a source without a client; the official one's while not known. */
  private gateOk(id: string): boolean {
    const sid = this.sourceFor(id);
    try { return this.clientFor(sid ?? null)?.installGate().ok === true; } catch { return false; }
  }

  /**
   * The listing `id` updates from: the one of the index it is bound to. A theme package's comes only from the official index; while the
   * binding is not known, only a theme package's listing is (no plugin update is offered).
   */
  private listing(id: string): Listing | undefined {
    const sid = this.sourceFor(id);
    const l = this.clientFor(sid ?? null)?.catalog()?.plugins.find(x => x.id === id);
    return l && (sid === null || l.type === 'plugin') && (sid !== undefined || l.type === 'theme') ? l : undefined;
  }

  /** Every listing an update may come from: each index's listings of the ids it is the one to update (listing(id)), the official index's first. */
  private listings(): Listing[] {
    const out: Listing[] = [];
    let ids: string[] = [];
    try { ids = this.d.sources?.sourceIds() ?? []; } catch { /* the official index only */ }
    for (const sid of [null, ...ids]) {
      for (const l of this.clientFor(sid)?.catalog()?.plugins ?? []) if (this.listing(l.id) === l) out.push(l);
    }
    return out;
  }

  /**
   * The install record of an update of `id` to `x`: the binding of the record it replaces stays (an update never switches source);
   * firstParty from the listing it came from (a private source's never is: privateListing, and records.ts refuses a private first-party record).
   */
  private updateRecord(id: string, prev: InstallRecord | undefined, x: { version: string; sha256: string; dev: string; ino: string }): InstallRecord {
    return { ...x, firstParty: this.listing(id)?.firstParty === true, at: new Date().toISOString(), ...(recordSource(prev) ?? {}) };
  }

  private candidateOf(id: string): Cand | null {
    const l = this.listing(id);
    return l ? this.candidateIn(l) : null;
  }

  /** The listing names something this module updates: a plugin registered from the installed root, or an added theme package. */
  private eligible(l: Listing): boolean {
    if (!isPluginId(l.id) || this.builtIn(l.id)) return false;
    if (l.type === 'theme') return this.d.themes.list().some(p => p.id === l.id && p.source === 'added');
    const dir = this.d.registry.manifestOf(l.id) ? this.d.registry.dirOf(l.id) : undefined;
    return dir !== undefined && samePath(dir, path.join(this.d.installedDir, l.id));
  }

  private candidateIn(l: Listing): Cand | null {
    if (!this.eligible(l)) return null;
    if (l.type === 'theme') {
      const p = this.d.themes.list().find(x => x.id === l.id && x.source === 'added');
      const v = p ? this.newestAbove(l, p.version, false) : undefined;
      return p && v ? { id: l.id, type: 'theme', name: p.name, from: p.version, v, sourceId: null } : null;
    }
    const sourceId = this.sourceFor(l.id);
    const m = this.d.registry.manifestOf(l.id);
    const v = m && sourceId !== undefined ? this.newestAbove(l, m.version, true) : undefined;
    return m && v && sourceId !== undefined ? { id: l.id, type: 'plugin', name: m.name, from: m.version, v, sourceId } : null;
  }

  /** The newest listed version above `installed` whose engines admit the host API (plugins) and that is not revoked. */
  private newestAbove(l: Listing, installed: string, plugin: boolean): ListingVersion | undefined {
    const vs = l.versions.filter(x => semver.valid(x.version) !== null).sort((a, b) => semver.rcompare(a.version, b.version));
    for (const x of vs) {
      if (!gt(x.version, installed)) return undefined;
      if (plugin && (x.engines === undefined || !semver.satisfies(HOST_API.version, x.engines))) continue;
      if (this.revoked(l.id, x.version)) continue;
      return x;
    }
    return undefined;
  }

  private rowFor(c: Cand): PluginUpdateRow {
    const up = c.type === 'plugin' ? this.upFor(c) : undefined;
    const review = c.type === 'plugin' && (up ? this.reviewOf(up) : this.previewReview(c));
    const t = this.tracks.get(c.id);
    const tr = t && t.to === c.v.version ? t : undefined;
    const refused = c.type === 'plugin' && this.state().refused[c.id] === c.v.version; // shown as failed until a newer version or the user's Update
    const installed = c.type === 'plugin' ? this.d.registry.manifestOf(c.id) : undefined;
    const next = up?.manifest ?? this.listing(c.id);
    const identity = installed && next ? this.identityOf(c.id, installed, next) : undefined;
    // What the version asks for needs the user apart from who it is (the page keeps "asks for new permissions" beside an identity change)
    const asksMore = c.type === 'plugin' && review && this.asksMore(up?.manifest ?? this.previewOf(c), installed);
    let colorClass = '';
    try { colorClass = this.d.colorClass(c.id); } catch { /* none */ }
    const error: UpdateError | undefined = tr ? tr.error : refused ? 'refused' : undefined;
    return {
      id: c.id, type: c.type, name: c.name, colorClass, from: c.from, to: c.v.version, review, skipped: this.state().skipped[c.id] === c.v.version,
      // `staged` only for a copy that applies by itself (when the plugin stops, or at the next start): with a switch off it waits for Update.
      phase: tr ? tr.phase : refused ? 'failed' : up && !review && this.autoOn() ? 'staged' : 'available', ...(error ? { error } : {}),
      ...(tr?.progress ? { progress: { ...tr.progress } } : {}), ...(identity ? { identity } : {}), ...(asksMore ? { newPermissions: true as const } : {}),
    };
  }

  /** A failed update of an id that is no update candidate (unknown, bundled, up to date, the gate closed). */
  private failRow(id: string, error: InstallError): PluginUpdateRow {
    const m = id ? this.d.registry.manifestOf(id) : undefined;
    let name = 'A plugin', colorClass = '';
    try { name = id ? this.d.nameOf(id) : name; colorClass = id ? this.d.colorClass(id) : ''; } catch { /* the defaults */ }
    return { id, type: 'plugin', name, colorClass, from: m?.version ?? '', to: '', review: false, skipped: false, phase: 'failed', error };
  }

  private failed(c: Cand, error: UpdateError): PluginUpdateRow {
    this.setTrack(c, { phase: 'failed', error });
    log(`MARKET update_failed ${c.id} ${error}`);
    return this.rowFor(c);
  }

  /** An automatic download "Check for updates" ended: no error on the row (it is available again), nothing staged. */
  private stopped(c: Cand): PluginUpdateRow {
    this.tracks.delete(c.id);
    log(`MARKET update_stopped ${c.id}`);
    this.changed();
    return this.rowFor(c);
  }

  /** The staged copy of exactly the version on offer (the catalog's SHA-256), or undefined. */
  private upFor(c: Cand): Up | undefined {
    this.loadUps();
    const up = this.ups.get(c.id);
    return up && up.version === c.v.version && up.sha256 === c.v.archive.sha256.toLowerCase() ? up : undefined;
  }

  /** What the staged manifest asks, and who it is, decide (in doubt: review). */
  private reviewOf(up: Up): boolean {
    const m = this.d.registry.manifestOf(up.manifest.id);
    return m ? this.needsReview(up.manifest, m) : true;
  }

  /** Review for an update from `installed` to `next`: it changes who the plugin is, or what it asks needs the user (reviewNeeded). */
  private needsReview(next: ManifestV1, installed: Readonly<ManifestV1>): boolean {
    return this.identityOf(next.id, installed, next) !== undefined || this.asksMore(next, installed);
  }

  /**
   * What `next` asks needs the user (new permissions, the data reset, running in the background, and over `installed` making outside code possible, `wasm` with a
   * way out: grants.ts reviewNeeded). In doubt (no manifest): yes. A preview (previewOf) holds the registered `wasm`: a gain shows once the copy is staged.
   */
  private asksMore(next: ManifestV1 | undefined, installed: Readonly<ManifestV1> | undefined): boolean {
    if (!next) return true;
    try { return reviewNeeded(this.d.grants, next, this.d.providersFor(next), false, this.firstPartyExempt(next.id), installed); } catch { return true; }
  }

  /**
   * The first-party verdict of an update's review and prompt, read from the listing it comes from (firstpartyallow.ts), as
   * updateRecord writes the record's firstParty: the official index's (the binding is null: never a private source, never while not known) and its mark.
   */
  private firstPartyExempt(id: string): boolean {
    return isFirstPartyExempt(id, () => {
      const official = this.sourceFor(id) === null;
      return { source: 'market', official, firstParty: official && this.listing(id)?.firstParty === true };
    });
  }

  /** Before staging: the registered manifest with the listing's version, name, author, permissions and engines stands in for the new one. */
  private previewOf(c: Cand): ManifestV1 | undefined {
    const m = this.d.registry.manifestOf(c.id), l = this.listing(c.id);
    if (!m || !l) return undefined;
    return { ...m, version: c.v.version, name: l.name, author: l.author, permissions: c.v.permissions ?? {}, engines: { 'eve-cyno-api': c.v.engines ?? '' } } as ManifestV1;
  }

  private previewReview(c: Cand): boolean {
    const m = this.d.registry.manifestOf(c.id), preview = this.previewOf(c);
    return m && preview ? this.needsReview(preview, m) : true;
  }

  /**
   * Failing closed: undefined when the update is the installed plugin's own next version as far as the app can tell (the installed copy is
   * the marketplace's, the same name and author); else what differs. A manual copy (or one the records cannot tell) is never updated by itself.
   */
  private identityOf(id: string, installed: { name: string; author?: string; version: string }, next: { name: string; author?: string }): UpdateIdentity | undefined {
    let manual = true;
    try { manual = this.d.records.sourceOf(id, installed.version, path.join(this.d.installedDir, id)) !== 'market'; } catch { /* in doubt: not the market's */ }
    const from = installed.author ?? null, to = next.author ?? null;
    if (!manual && from === to && installed.name === next.name) return undefined;
    // Minor 4: another text that reads like the old one (the names rule's fold) is said so; the page shows it apart from a plain rename.
    const look = (a: string | null, b: string | null): { lookalike?: true } => (a !== null && b !== null && a !== b && foldName(a) === foldName(b) ? { lookalike: true } : {});
    return {
      manual, ...(from !== to ? { author: { from, to, ...look(from, to) } } : {}),
      ...(installed.name !== next.name ? { name: { from: installed.name, to: next.name, ...look(installed.name, next.name) } } : {}),
    };
  }

  // ---- the little things -----------------------------------------------------------------------------------------------------------

  private state(): { staged: Staged; skipped: Record<string, string>; refused: Record<string, string>; auto: boolean; busy?: true } {
    if (!this.mem) {
      let s: MarketStateData & { status?: string } = {};
      try { s = this.d.state.read(); } catch { /* unreadable: nothing staged, nothing skipped or refused, automatic */ }
      this.mem = { staged: { ...(s.staged ?? {}) }, skipped: { ...(s.skipped ?? {}) }, refused: { ...(s.refused ?? {}) }, auto: s.autoPlugins !== false };
      if (s.status === 'busy') { this.mem.busy = true; log('MARKET update_state_busy'); }
    }
    return this.mem;
  }

  /** The kept staged entries of state.json, read into `ups` once (a run that did not go through applyStaged). */
  private loadUps(): void {
    if (this.loaded) return;
    this.loaded = true;
    for (const [id, s] of Object.entries(this.state().staged)) this.loadUp(id, s);
  }

  private loadUp(id: string, s: Staged[string]): void {
    if (this.ups.has(id)) return;
    const parts = s.dir.split('/');
    if (parts.length !== 2 || !STAGE_DIR.test(parts[0]) || parts[1] !== id) return;
    const f = inspectPluginDir(path.join(this.staging, parts[0]), id, true);
    if (f === null || 'refused' in f || f.manifest.version !== s.version) return;
    this.ups.set(id, { version: s.version, sha256: s.sha256, rel: s.dir, dir: f.dir, manifest: f.manifest, ...(s.dev !== undefined && s.ino !== undefined ? { dev: s.dev, ino: s.ino } : {}) });
  }

  /** The staged entry of `id` goes: from state.json, from this run, and its staging folder (never while a swap journal is there). */
  private drop(id: string): void {
    const up = this.ups.get(id);
    this.ups.delete(id);
    const st = this.state();
    const s = Object.hasOwn(st.staged, id) ? st.staged[id] : undefined;
    if (s) {
      const next = { ...st.staged };
      delete next[id];
      st.staged = next;
      if (st.busy || !this.d.state.patch({ staged: Object.keys(next).length > 0 ? next : undefined })) log(`MARKET update_staged_unsaved ${id}`);
    }
    for (const first of new Set([up?.rel.split('/')[0], s?.dir.split('/')[0]])) {
      if (first === undefined || !STAGE_DIR.test(first) || this.journalThere()) continue;
      try { this.fs.rm(path.join(this.staging, first)); } catch (e) { log(`MARKET update_staging_clean_failed ${id} ${codeOf(e)}`); } // the next start removes it
    }
  }

  /** `skipped[id]` (the user kept the old version over it) or `refused[id]` (the registry refused it): the version, or undefined to clear. */
  private setMark(key: Marks, id: string, version: string | undefined): void {
    const st = this.state();
    if (st[key][id] === version) return;
    const next = { ...st[key] };
    if (version === undefined) delete next[id]; else next[id] = version;
    st[key] = next;
    if (st.busy || !this.d.state.patch({ [key]: Object.keys(next).length > 0 ? next : undefined })) log(`MARKET update_${key}_unsaved ${id}`);
  }

  private setTrack(c: Cand, t: Omit<Track, 'to'>): void { this.tracks.set(c.id, { to: c.v.version, ...t }); this.changed(); }

  private journalThere(): boolean { try { return this.fs.exists(this.d.journal); } catch { return true; } }
  private pending(id: string): boolean { try { return this.d.pendingUninstall?.(id) === true; } catch { return true; } }
  private builtIn(id: string): boolean { try { return this.d.isBuiltIn(id); } catch { return true; } }
  private revoked(id: string, v: string): boolean { try { return this.d.revocationOf(id, v) !== null; } catch { return true; } }

  private notify(name: string, version: string): void {
    try { this.d.notice(pluginUpdatedNotice(name, version)); } catch (e) { log(`MARKET update_notice_failed ${codeOf(e)}`); }
  }

  /** One update of an id at a time; every run ends with a look. */
  private run<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(id) ?? Promise.resolve();
    const p = prev.then(fn, fn);
    const tail = p.then(() => undefined, e => { log(`MARKET update_bug ${id} ${codeOf(e)}`); });
    this.chains.set(id, tail);
    this.hold(tail.then(() => { if (this.chains.get(id) === tail) this.chains.delete(id); this.refresh(); }));
    return p;
  }

  private hold(p: Promise<unknown>): void {
    this.work.add(p);
    void p.finally(() => this.work.delete(p));
  }

  private changed(): void {
    let sig: string;
    try { sig = JSON.stringify(this.view()); } catch { return; }
    if (sig === this.sig) return;
    this.sig = sig;
    for (const fn of [...this.fns]) { try { fn(); } catch { /* a listener must not stop the updates */ } }
  }
}
