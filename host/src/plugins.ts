// Plugin host: one Node-less sandboxed WebContentsView per plugin, its own partition, strict CSP, an exact-host
// network allowlist, and a MessagePort to the host API. The host API is the only thing a plugin can reach.
import { TEST_BUILD } from './buildinfo';
import { pageThrottling } from './pageprefs';
import { BaseWindow, MessageChannelMain, MessagePortMain, Rectangle, WebContents, WebContentsView, app, session, utilityProcess } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { Cynod } from './cynod';
import type { EgressMode } from './egress'; // types only: the proxy itself runs in its own process (egress-proc.ts)
import { EgressHost, confirmProxy, forwardLines, wireEgressProc } from './egresshost';
import { egressProcEnv } from './egresspool';
import type { ChildLike, RemoteProxy } from './egresshost';
import { bundledDataDir, devEnv, egressTestSwitches } from './paths';
import { Dispatcher } from './hostapi/registry';
import type { PageRef } from './hostapi/registry';
import { registerCoreMethods } from './hostapi/methods';
import type { CoreHandle } from './hostapi/methods';
import { IDLE_MS, IdleTracker } from './idle';
import { registerOsMethods } from './hostapi/osmethods';
import { registerFilesMethods } from './hostapi/filesmethods';
import { registerDataMethods } from './hostapi/datamethods';
import { registerImagesMethods, wireTypeIcons } from './hostapi/imagesmethods';
import type { TypeIconDeps } from './typeicons';
import { registerDbMethods } from './hostapi/dbmethods';
import { permissionsDeps, registerPermissionsMethods } from './hostapi/permissionsmethods';
import { engineItemNames, registerEsiWrite } from './hostapi/esiwrite';
import { PER_CHARACTER_SCOPES } from './optional';
import type { EsiConfirmHandle, EsiWriteConfirm } from './hostapi/esiwrite';
import { StoreHost } from './storehost';
import { databaseDamagedNotice, storageDamagedPoster, pluginFilesMissingNotice } from './hostnotices';
import { MissGuard, alertSuppresses, effectiveDevReload, guardQuiet, isLoadCritical, isMissing, joinScanMiss, relRequestPath } from './hostguard';
import type { ScanMissNote } from './hostguard';
import { existingDbDir, storeDbDir, storeProcEnv } from './storepath';
import { DataPacks, readCapped } from './datapacks';
import { registerGamelogMethods } from './hostapi/gamelogmethods';
import { registerChatMethods } from './hostapi/chatmethods';
import { registerAiMethods } from './hostapi/aimethods';
import { registerFitMethods } from './hostapi/fitmethods';
import type { FitHandle } from './hostapi/fitmethods';
import { purgeFitJobsOnCharacterRemoved, purgeFitJobsOnGrantChange, purgeFitJobsOnReset } from './hostapi/fitjobs';
import type { FitEngineLike } from './fitengine';
import { registerDataApiMethods, registerDatasetMethods } from './hostapi/dataapimethods';
import type { AiPages } from './hostapi/aimethods';
import { GamelogHub } from './gamelog';
import { getChatChannels, setChatChannels, watchChatChannels } from './grants';
import { ChannelPicker, ChatHub } from './chat';
import type { ChannelAsk } from './chat';
import { FilesService } from './files';
import type { FileDialogs } from './files';
import type { AiService } from './ai/service';
import type { DataApiBroker } from './ai/dataapi';
import type { DatasetBroker } from './ai/datasets';
import { OsServices } from './os';
import type { WindowSession } from './oswindows';
import { electronBackend } from './hotkeys';
import type { HotkeyBackend } from './hotkeys';
import { ElectronOverlayWindow, electronOverlayFactory } from './overlaywin';
import { electronSurfaceFactory, installThumbIpc } from './thumbnails';
import type { OverlayWindowLike } from './overlays';
import { electronScreen } from './osscreen';
import { GestureGrants, GestureSource } from './gesture';
import { VaultCache } from './vaultcache';
import { TailLease } from './taillease';
import type { VaultService } from './vaultservice';
import { ClipboardService, clipboardFile, electronClipboardPort } from './clipboard';
import type { ClipboardPort } from './clipboard';
import { NotificationCenter } from './notify';
import { paletteClass } from './appearance';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { GroupsStore } from './groups';
import { Contributions } from './contributions';
import { ServiceBroker } from './services';
import { onFlushAll, onStorageQuarantined, storageFor } from './storage';
import { TileStore } from './tiles';
import { IMPLEMENTED, capabilities, namespacesFor } from './namespaces';
import { DenyPrompter, GrantStore, emptyGranted } from './grants';
import type { Granted, PermissionPrompter, SourceIndex } from './grants';
import { coded } from './errors';
import type { ManifestV1 } from './manifest';
import type { PluginSource } from './market/names';
import type { CopyOrigin } from './firstpartyallow';
import { PluginPrefs } from './pluginprefs';
import { PluginRegistry, openPluginFile, readPluginFile, watchDir } from './loader';
import { ServeBudget, ServeBusy } from './servebudget';
import { allowedPluginNavigation } from './navguard';
import type { EgressPlan, MissingMain, Runtime, SourceHold, Spec } from './loader';
import { PRESSURE, availableFraction, pressureVictims } from './memwatch';
import type { Rect, ViewState } from '../shared/hostui';
import { isHostChordKey } from './hostchord';
import { HideReasons } from './hidereasons';
import { IssuedKeys } from './issuedkeys';
import { wipePlugin } from './reset';
import { csp } from './plugincsp';
import { networkReach } from './networkreach';
import type { WipeMode } from './reset';
import { wireEsiCache } from './esiforget';
import type { EsiCall, EsiForgets } from './esiforget';
import type { crashRenderer as CrashRenderer } from './testmode-helpers';
import { whenDestroyed } from './wcgone';
import { DbBackup } from './dbbackup';
import { ownerDeleteOwedNotice, pendingDeletesLostNotice, resetNotice, revokeNotSavedNotice, wipeFailedNotice } from './hostnotices';
import { FilePendingStore, OwnerDeletes } from './ownerdelete';
import type { PluginControl } from './ownerdelete';
import { textZoom } from './textzoom';

export type Manifest = ManifestV1;

// Egress layers of one plugin partition. Product builds always run the full stack; the individual switches exist
// only so the egress test can switch layers off one at a time (a positive control needs everything off), in test builds only.
//  csp/filter: CSP connect-src and the webRequest allowlist; rtcPolicy: WebRTC IP-handling policy;
//  h2: WebRTC constructors removed from the plugin's main world; egress: the host proxy (default 'allow');
//  preconnectEcho: turn every preconnect hint into ses.preconnect() (egress test only: every matrix partition except `control-noecho`; the shipping host never does);
//  loopbackBypass: keep Chromium's implicit loopback bypass (only the egress test sets it, to show why '<-loopback>' is needed).
export type Layers = { csp: boolean; filter: boolean; rtcPolicy: boolean; h2: boolean; egress: EgressMode; loopbackBypass: boolean; preconnectEcho: boolean };
const EGRESS_MODES = ['off', 'deny', 'allow', 'dead'];
// Dev-only override (ignored when packaged): EVECYNO_DEV_EGRESS=off|deny|allow|dead picks the proxy variant of every plugin.
const defaultEgress = (): EgressMode => {
  const v = devEnv('EGRESS');
  return v && EGRESS_MODES.includes(v) ? (v as EgressMode) : 'allow';
};
export const fullLayers = (): Layers => ({ csp: true, filter: true, rtcPolicy: true, h2: true, egress: defaultEgress(), loopbackBypass: false, preconnectEcho: false });

type Entry = { view: WebContentsView; manifest: Manifest; granted: Granted; dir: string; bounds: Rectangle; restarts: number; layers: Layers; query?: string };
type Opts = { bounds: Rectangle; layers: Layers; query?: string };

// Fixtures of the test builds get `eveCyno.test.report`; the host dispatcher only knows `test.report` in a test build.
// Test seam: the test modes (testmode-dispatch.ts) install the renderer-crash helper here. The helper lives in a testmode-* module, which
// the product package leaves out, so plugins.ts must never require it (selftest-packaging.ts checks that).
export const testHooks: { crashRenderer?: typeof CrashRenderer } = {};
const crashWith = (wc: Parameters<typeof CrashRenderer>[0]) => testHooks.crashRenderer ? testHooks.crashRenderer(wc) : Promise.reject(new Error('no crash helper installed (test modes only)'));
const isFixture = (id: string) => TEST_BUILD && id.startsWith('dev.evecyno.');

const DEFAULT_BOUNDS: Rectangle = { x: 0, y: 0, width: 300, height: 200 };
const SERVE_CHUNK = 256 * 1024;

/**
 * The host guard's page of a request that missed: `main` when the request's referrer is the plugin's own main page, `?` for
 * anything else (another page of the plugin, another origin, no referrer, a referrer that cannot be parsed). Never throws.
 */
export function pageOf(req: Request, id: string, main: string): string {
  try {
    const own = req.referrer;
    const ref = own && own !== 'about:client' && own !== 'no-referrer' ? own : req.headers.get('referer') ?? '';
    if (!ref) return '?';
    const r = new URL(ref);
    if (r.protocol !== 'eve-plugin:' || r.host !== id) return '?';
    const page = relRequestPath(r.pathname);
    return page !== null && page === relRequestPath(`/${main}`) ? 'main' : '?';
  } catch {
    return '?';
  }
}
const sleepMs = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export const READY_MS = 15_000; // a page that has not connected its preload port by then is not started

/**
 * The plugin egress proxies' process: dist/egress-proc.js in a utilityProcess. Its output lines reach this console (and the log
 * file). Its environment is main's plus UV_THREADPOOL_SIZE, which sizes the DNS lookup caps, and NO_COLOR=1 without FORCE_COLOR, so
 * it never colours a dump (egresspool.ts; PK-egress-spawn-env). `testArgs`: test builds only (--test-dns).
 */
export function spawnEgressProc(testArgs: readonly string[] = []): ChildLike {
  const p = utilityProcess.fork(path.join(__dirname, 'egress-proc.js'), TEST_BUILD ? [...testArgs] : [], { serviceName: 'EVE-Cyno egress proxy', stdio: 'pipe', env: egressProcEnv() });
  wireEgressProc(p);
  return p;
}

/**
 * A plugin's database process: dist/store-proc.js in a utilityProcess, started at the plugin's first `db` call. Its working directory is the
 * plugin's `db` directory, its environment is storeProcEnv(), its V8 heap is capped, and its output lines reach this console as `[store]`.
 * It is not sandboxed (Electron offers no way to sandbox a utility process): that is why `db` is for built-in plugins only (namespaces.ts).
 */
export function spawnStoreProc(pluginId: string): ChildLike {
  const cwd = storeDbDir(app.getPath('userData'), pluginId);
  const p = utilityProcess.fork(path.join(__dirname, 'store-proc.js'), [], {
    serviceName: `EVE-Cyno database: ${pluginId}`, stdio: 'pipe', execArgv: ['--max-old-space-size=256'], env: storeProcEnv(), cwd,
  });
  forwardLines(p.stdout, l => console.log('[store]', l));
  forwardLines(p.stderr, l => console.error('[store]', l));
  p.on('error', (type, location) => console.error('STORE_PROC_FATAL', String(type), String(location).slice(0, 300))); // the diagnostic report lists the environment: not logged
  return p;
}

export type HostOptions = {
  /**
   * Whether an id is a built-in plugin (main.ts: the id is in a scanned root that is not the installed one). Without it no plugin is built-in,
   * and the `data` namespace (API 1.3.0) does not exist for anyone. It is combined with the registry's own record of where the plugin was
   * loaded from (`fromBundledRoot`), so a sideloaded or dev-folder plugin never counts, whatever its id.
   */
  isBuiltIn?: (id: string) => boolean;
  /** API 1.29.0: the Linux session as main.ts read it at start (`windowSession(process.env)`); window moves follow it. Default: this process's environment. */
  windowSession?: WindowSession;
  /** API 1.3.0: where the bundled data packs live (<dir>/<pack id>/manifest.json). Default: `bundledDataDir()`. */
  dataDir?: string;
  /** The plugin roots the registry scans (`startAll`). */
  dirs?: string[];
  /** The root of user-installed plugins (no hard-linked files there). */
  installedDir?: string;
  /** Ids with an unfinished uninstall: the registry never loads them. */
  skipPlugin?: (id: string) => boolean;
  /** The admission rule for plugins of the installed root (the registry's `admit`); bundled and fixture roots are never asked. */
  admitPlugin?: (id: string, manifest: ManifestV1, strict: boolean) => string | null;
  /** Where a registered plugin came from, named in its grant requests (the registry's `sourceOf`; wire.ts installedPluginRules). */
  sourceOfPlugin?: (id: string, manifest: Readonly<ManifestV1>, strict: boolean) => PluginSource;
  /** The install record's facts for the first-party verdict (the registry's `originOf`; wire.ts installedPluginRules). Absent: no plugin is exempt. */
  originOfPlugin?: (id: string, manifest: Readonly<ManifestV1>, at: { strict: boolean; dev: bigint; ino: bigint }) => CopyOrigin;
  /** The index a marketplace plugin's grant requests name (the registry's `sourceIndexOf`; main.ts: hostui/sourceview.ts sourceIndexOf). */
  sourceIndexOfPlugin?: (id: string) => SourceIndex;
  /** Whether the marketplace revoked this version of the plugin (the registry's `revoked`; main.ts: Revocations.revocationOf). */
  revokedPlugin?: (id: string, version: string) => boolean;
  /** Why a plugin of the installed root is held off while its private source is not live (the registry's `sourceHold`; main.ts: SourcePlugins.holdOf). */
  sourceHeldPlugin?: (id: string) => SourceHold | null;
  /** Opens a URL in the user's browser, for `host.openLink`. Without one the call is `unavailable`. */
  openLink?: (url: string) => Promise<void>;
  /** `characters.open` (API 1.17.0, main.ts): the main window, then the Characters page focused on `focus` or the re-authorisation dialog of `reauth`; `pluginId` asked. Without one the call is `unavailable`. */
  openCharacters?: (o: { focus?: number; reauth?: number }, pluginId: string) => void;
  /** Whether a prompt of the plugin is on screen or queued (main.ts: the prompt queue). `permissions.request` is then `rate_limited`, beside the grant queue's own test. */
  promptOpen?: (id: string) => boolean;
  /** The channel picker's dialog (main.ts: productChannelAsk). Without one `chat.pickChannels` is `unavailable`. */
  channelAsk?: ChannelAsk;
  /** Who decides new permissions. The product passes the host UI's UiPrompter (main.ts); test modes pass a ScriptedPrompter; without one nothing new is ever granted (DenyPrompter). */
  prompter?: PermissionPrompter;
  /** Default: <userData>/grants.json. */
  grantsFile?: string;
  /** The vault service (sign-in rounds and the re-auth queue). main.ts wires its `onPending` to `host.clipboard.pendingRound`. */
  vault?: VaultService;
  /** The character groups (host data) that `characters.groups` serves. */
  groups?: GroupsStore;
  /** The user's order of the characters; `characters.list` and `characters.groups` follow it. */
  characterOrder?: () => readonly number[];
  /** The portrait fetcher behind `characters.portrait` (API 1.7.0). */
  portraits?: { get(characterId: number): Promise<string | null> };
  /** The item-picture fetcher behind `images.typeIcon` (API 1.34.0): its network deps. The type ids and the "Item images" switch are the host's own (wireTypeIcons). */
  typeIcons?: Omit<TypeIconDeps, 'typeIds' | 'enabled'>;
  /** Test builds only: the clipboard the watch service polls (a stub, so a test never reads the owner's clipboard). */
  clipboardPort?: ClipboardPort;
  /** Test builds only: the system side of hotkeys, in place of Electron and the sidecar's portal. */
  hotkeyBackend?: HotkeyBackend;
  /** The egress proxies' process (main.ts passes the app's one, which its quit stops); without it the host starts its own. */
  egress?: EgressHost;
  /**
   * The OS dialogs of `files.saveText` / `files.openText` (API 1.1.0): main.ts passes Electron's, parented to the main window; a test mode
   * passes scripted ones (the seam). Without them both calls fail with `unavailable` (after the gesture is spent).
   */
  fileDialogs?: FileDialogs;
  /**
   * The AI service behind `eveCyno.ai` (API 1.4.0): main.ts builds it over the profile's stores; `--test=ai` passes one over a fake provider.
   * Without it the `ai` methods are not registered (a plugin granted `ai` gets `not_permitted`): only a test mode that does not use them.
   */
  ai?: AiService;
  /**
   * The Product A broker behind `eveCyno.dataapi` (API 1.4.0): main.ts builds it over the profile's settings and the vault; `--test=ai` passes one over a
   * fake server. Without it the `dataapi` methods are not registered (a plugin granted the origin gets `not_permitted`).
   */
  dataApi?: DataApiBroker;
  /**
   * The dataset cache behind `eveCyno.dataapi.dataset` (API 1.25.0) and the downloaded data packs `market.hubs` (API 1.27.0) and `market.depth` (API 1.37.0): main.ts builds one over
   * `<userData>/datasets`, shared by every plugin. Without it `dataapi.dataset` is not registered (a plugin granted the origin gets `not_permitted` for that
   * method) and both packs are `unavailable`.
   */
  datasets?: DatasetBroker;
  /**
   * The fitting engine supervisor behind `eveCyno.fit` (API 1.14.0): main.ts builds one `FitEngine` over the cynod binary and stops it on exit.
   * Without it the `fit` methods are not registered (a plugin granted `fit` gets `not_permitted`): only a test mode that does not use them.
   */
  fit?: FitEngineLike;
  /**
   * Test builds reload a non-strict plugin when its folder changes (dev reload). On Windows that watcher also fires on reads and virus scans of the plugin's own
   * files, so a test that needs a page to stay put (a call in flight must not lose its document) passes `false`. Default: on in test builds, as before; a product build never has it (effectiveDevReload).
   */
  devReload?: boolean;
  /**
   * The host's confirmation of an ESI fitting write (main.ts: EsiConfirms over the prompt queue) and its cancel when the plugin's main
   * page stops, crashes or reloads. Without it `esi.saveFitting` and `esi.deleteFitting` fail with `unavailable` once their checks pass, and nothing is written.
   */
  esiConfirm?: { confirm(req: EsiWriteConfirm): EsiConfirmHandle; cancelPlugin(pluginId: string): void };
};

const noFileDialogs: FileDialogs = {
  save: () => Promise.reject(coded('unavailable', 'file dialogs are not available')),
  open: () => Promise.reject(coded('unavailable', 'file dialogs are not available')),
};

// The Electron side of the plugin runtime: sessions, views and ports. The PluginRegistry (loader.ts) decides what runs and when.
export class PluginHost implements Runtime {
  private entries = new Map<string, Entry>();
  private hiddenSince = new Map<string, number>();   // opt-in background plugins: when the host first saw the view hidden (suspendUnderPressure)
  private blocked = new Map<string, number>();       // webRequest refusals per plugin (counted, only the first few are logged)
  private preconnects = new Map<string, string[]>(); // preconnect hints the renderer sent to the session (acted on only by the test control)
  private cleanups = new Map<string, (() => void)[]>(); // undo of everything start() registered, run by stop()
  private devReload = false; // set in the constructor: whether dev reload really runs (a test build only)
  private watches = new Map<string, string[]>();         // proxy target prefixes to count (test hook, applied when the proxy exists)
  private options = new Map<string, Opts>();             // bounds, layers and probe query of a plugin (set by `open`; defaults otherwise)
  private dispatcher = new Dispatcher({ testFixture: isFixture, builtIn: id => this.isBuiltIn(id), firstPartyExempt: id => this.firstPartyExempt(id) });
  private builtInRule: (id: string) => boolean = () => false;
  private core: CoreHandle;
  private files: FilesService; // `files.saveText` / `files.openText` (API 1.1.0)
  private gamelog: GamelogHub; // `gamelog.subscribe` / `gamelog.characters` (API 1.2.0)
  private chat: ChatHub; // `eveCyno.chat` (API 1.5.0): the channels the user picked
  private picker: ChannelPicker;
  private aiPages?: AiPages; // a closed overlay page's streams (the main page's go through `ai.abortAll`)
  private fitHandle?: FitHandle; // `fit.*` (API 1.14.0): a stopped plugin's caps and engine calls go
  private dataApi?: DataApiBroker; // `dataapi.*` (API 1.4.0): a stopped plugin's calls close and its rate state goes; a page that went away only closes them
  private ai?: AiService; // `ai.providers` / `ai.chat` / `ai.abort` (API 1.4.0): a plugin's open streams end when its page does
  private lease: TailLease; // the tail count for `logs` and `gamelog` (test hook `tailWant`)
  private specs = new Map<string, Spec>();                  // each running plugin's scan (where its files are served from)
  private overlayPages = new Map<number, { plugin: string; view: WebContentsView; port?: MessagePortMain }>(); // the page of each open overlay
  private lastBroadcast = new WeakMap<MessagePortMain, Map<string, string>>(); // the last data `broadcast` sent per event, per page
  private ports = new Map<string, MessagePortMain>(); // the host side of each loaded page's channel (the way to message a provider)
  /** The plugin databases (API 1.12.0): one process per plugin that called `db`, results straight to the page's reply port. `stopAll` is the quit's. */
  readonly store: StoreHost;
  /** The owner-delete layer: character removal, narrowing, revoke, reset and uninstall deletes of the plugin databases, with the pending-delete file `<userData>/pending-store-deletes.json`. */
  readonly ownerDeletes: OwnerDeletes;
  private readonly quietDeleteNotice = new Set<string>(); // plugin ids whose failed delete is reported by the caller's own notice (the data reset)
  private storePageSeq = 0;
  private storePages = new Map<number, WebContents>(); // each page connection's webContents: where its reply port goes
  private budgets = new Map<string, ServeBudget>();     // each running plugin's serving budget: reset when its page goes away
  private ready = new Set<string>();                   // pages whose preload has connected its port and said so
  private waiters = new Map<string, { resolve(): void; reject(e: unknown): void; timer: NodeJS.Timeout }[]>();
  readonly grants: GrantStore;
  /** The character keys handed to each plugin (the data reset keeps overlay positions saved under them). */
  readonly issuedKeys: IssuedKeys;
  readonly vaultService?: VaultService;
  /** The character groups (host data); the UI edits them through this. */
  readonly groupsStore?: GroupsStore;
  /** Clipboard watching: the per-plugin switches and the sign-in pause. */
  readonly clipboard: ClipboardService;
  /** The host theme for one plugin page, by the plugin's palette class; main.ts sets it once the appearance service exists (`theme.get`). */
  themeFor: ((paletteClass: string) => ThemeInfo) | undefined;
  /** Runs when an overlay was shown or raised (main.ts raises the toasts again). */
  onOverlayTop: () => void = () => {};
  /** The notification centre: plugin notices (`notifications.show`) and the host's own. The UI reads and shows it. */
  readonly notifications: NotificationCenter;
  readonly contributions: Contributions;
  /** Tile summaries (tile API v2), persisted in tiles.json. */
  readonly tiles: TileStore;
  /** The user's plugin preferences (switched-off plugins, tile order, muted notifications, the open rail), in plugin-prefs.json. */
  readonly prefs: PluginPrefs;
  readonly services: ServiceBroker;
  readonly registry: PluginRegistry;
  /** Where every plugin's egress proxy runs (its own process). */
  readonly egress: EgressHost;
  /** cynod's ESI cache forgets: the uninstall's forget goes through it, so a success clears a kept grant-change forget it covers. */
  readonly esiForgets: EsiForgets;
  /** Last activity of each running plugin: its ready time and every message it sends. */
  readonly idle = new IdleTracker();
  /** Gesture credits, OS settings and the window service (public for the test modes). */
  readonly os: OsServices;
  private placed = new Map<string, { win: BaseWindow; bounds: Rect }>(); // where each plugin's view is wanted (survives restarts and suspension)
  private parents = new Map<string, BaseWindow>();       // the window each live main view is a child of
  private hideReasons = new HideReasons();                // why a view is invisible: it is visible only when it has no reason left
  private quietStop = new Set<string>();                 // ids whose next stop() is not announced (the state stays `crashed`)
  private viewListeners: ((e: { pluginId: string; state: ViewState }) => void)[] = [];
  // The host guard: a plugin's load-critical file that is missing on disk gives one log line and at most one host notice per session.
  // A developer folder plugin or a non-strict root under dev reload is logged only: its rebuilds make short-lived misses.
  // A scan miss (a plugin refused because its main page is not on disk) has no spec to read: what the scan knew is kept here until the guard
  // forgets the plugin or the plugin starts (its main page is there again). `quiet`: a non-strict root under dev reload, as for a started
  // plugin, joined over every record of the id (a quiet copy never hides a loud one); `name`: the manifest name, for the notice.
  private scanMisses = new Map<string, ScanMissNote>();
  private readonly guard = new MissGuard({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: t => clearTimeout(t as NodeJS.Timeout),
    log: line => console.error(line),
    notify: id => { this.notifications.post({ kind: 'host' }, { ...pluginFilesMissingNotice(this.registry.manifestOf(id)?.name ?? this.scanMisses.get(id)?.name ?? 'A plugin'), severity: 'attention' }); },
    quiet: id => {
      if (this.scanMisses.get(id)?.quiet === true) return true;
      const s = this.specs.get(id);
      return s !== undefined && guardQuiet(s, this.devReload);
    },
    // A plugin that MOVED INTO `alert` tile severity since the batch's first miss has told the user itself, so the host
    // adds no notice (the line is still logged). Any page. Only a move counts: a plugin already in alert (Intel) that re-sends a changed alert text
    // keeps its earlier time, so it still hears of a new break. The previous severity starts fresh each run (stop, reload, reinstall), so a run's
    // first alert counts. No upper bound: suppress runs once, at the decision, so every recorded time is already at or before it (timer jitter included).
    suppress: (id, _page, firstMissAt) => alertSuppresses(this.contributions.lastAlertRequestAt(id), firstMissAt),
  });
  // The host guard's scan trigger. Developer folders come only through addPluginDir, which never tells onMissingMain.
  private missingMain(m: MissingMain): void {
    this.scanMisses.set(m.id, joinScanMiss(this.scanMisses.get(m.id), { quiet: guardQuiet({ strict: m.strict }, this.devReload), name: m.name }));
    this.guard.miss(m.id, 'scan', m.file);
  }
  private forgetMisses(id: string): void {
    this.guard.forget(id);
    this.scanMisses.delete(id);
    this.contributions.forgetAlertRequest(id); // the guard's suppress record goes with the batch it would have judged
  }
  private chordListeners: ((pluginId: string, chord: 'Ctrl+K') => void)[] = [];

  constructor(private win: BaseWindow, private cynod: Cynod,
              private onReport: (id: string, r: Record<string, string>) => void, opts: HostOptions = {}) {
    this.devReload = effectiveDevReload(opts.devReload, TEST_BUILD); // only a test build watches plugin roots
    const userData = app.getPath('userData');
    this.grants = new GrantStore(opts.grantsFile ?? path.join(userData, 'grants.json'));
    this.grants.load();
    this.issuedKeys = new IssuedKeys(path.join(userData, 'issued-keys.json'));
    onFlushAll(() => this.issuedKeys.flush());
    this.builtInRule = opts.isBuiltIn ?? (() => false);
    this.vaultService = opts.vault;
    this.groupsStore = opts.groups;
    this.clipboard = new ClipboardService({ file: clipboardFile(userData), port: (TEST_BUILD && opts.clipboardPort) || electronClipboardPort(), test: TEST_BUILD });
    this.tiles = new TileStore(path.join(userData, 'tiles.json'));
    onFlushAll(() => this.tiles.flush()); // the newest coalesced summary is kept on quit
    this.prefs = new PluginPrefs(path.join(userData, 'plugin-prefs.json'));
    onFlushAll(() => this.prefs.flush());
    this.notifications = new NotificationCenter({ muted: id => this.prefs.isMuted(id) });
    // A plugin's storage.json was damaged and set aside: one notice per plugin per session, naming the kept file (its name only).
    onStorageQuarantined(storageDamagedPoster(id => this.registry.manifestOf(id), (src, n) => this.notifications.post(src, n)));
    this.store = new StoreHost({
      spawn: id => spawnStoreProc(id),
      dbDir: id => existingDbDir(userData, id),
      timers: { setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clearTimeout: t => clearTimeout(t as NodeJS.Timeout) },
      now: () => Date.now(),
      makePorts: () => { const { port1, port2 } = new MessageChannelMain(); return { forProc: port1, forPreload: port2 }; },
      sendToPage: (page, port) => {
        const wc = this.storePages.get(page);
        if (wc && !wc.isDestroyed()) { try { wc.postMessage('eve-cyno:store-port', null, [port as MessagePortMain]); return; } catch { /* the page went away */ } }
        try { (port as MessagePortMain).close(); } catch { /* already closed */ }
      },
      notice: (id, _kind) => { this.notifications.post({ kind: 'host' }, { ...databaseDamagedNotice(this.registry.manifestOf(id)?.name ?? 'A plugin'), severity: 'attention' }); },
      log: code => console.warn(code), // codes only: never a path, a message or SQL
    });
    this.contributions = new Contributions({
      tiles: this.tiles,
      storage: m => storageFor(userData, m, this.grants.get(m.id)?.granted ?? emptyGranted()),
      activate: (id, command) => this.registry.activate(id, { command }),
    });
    // API 1.23.0: one gesture grant store, made here because the broker needs it before the OS services exist; OsServices takes the same one.
    const gestureGrants = new GestureGrants();
    this.services = new ServiceBroker({ activate: (id, iface) => this.registry.activate(id, { service: iface }), grants: gestureGrants, builtIn: id => this.isBuiltIn(id), firstParty: id => this.firstPartyExempt(id), log: l => console.log(l) });
    const vault = new VaultCache(cynod, () => this.cynod); // one vault cache for `logs` and the window list
    const lease = new TailLease({ events: cynod, cynod: () => this.cynod, log: c => console.warn('TAIL_SEND_FAILED', c) }); // one tail count for every stream
    this.lease = lease;
    this.core = registerCoreMethods(this.dispatcher, { testBuild: TEST_BUILD, openLink: opts.openLink, openCharacters: opts.openCharacters, mainCredits: () => this.os.mainCredits, builtIn: id => this.isBuiltIn(id), firstPartyExempt: id => this.firstPartyExempt(id), onReport: this.onReport, cynodEvents: cynod, userData, contributions: this.contributions, services: this.services, vault, lease, groups: opts.groups, characterOrder: opts.characterOrder, portraits: opts.portraits, clipboard: this.clipboard, begin: (id, pageId) => this.os.begin(id, pageId),
      theme: id => this.themeOf(id),
      notify: (id, p) => {
        const m = this.registry.manifestOf(id);
        if (!m) throw coded('unavailable', 'plugin is not registered');
        return this.notifications.post({ kind: 'plugin', pluginId: id, name: m.name, colorClass: paletteClass(m) }, p);
      },
      networkDenial: (id, origin) => this.egress.networkDenial(id, origin),
    });
    this.os = new OsServices({
      cynod, screen: electronScreen(process.platform), userData, platform: process.platform, vault, grants: gestureGrants, ...(opts.windowSession ? { session: opts.windowSession } : {}),
      native: process.platform === 'win32' ? () => require('./win32').nativeWindows : undefined,
      onKey: (id, key) => this.issuedKeys.record(id, key),
      thumbs: electronSurfaceFactory,
      // The hidden window that receives WM_HOTKEY (Windows): made on the first registration, a child of the plugin window so it closes with it.
      hotkeys: (TEST_BUILD && opts.hotkeyBackend) || electronBackend(cynod, () => new BaseWindow({ parent: this.win, show: false, width: 1, height: 1, skipTaskbar: true, focusable: false })),
      overlay: {
        factory: electronOverlayFactory,
        openPage: (id, win, entry, page) => this.openOverlayPage(id, win, entry, page),
        entryExists: (id, entry) => this.entryExists(id, entry),
        // From the scan, not the page entry: stop() closes the plugin's overlays after its entry is gone, and their positions are still saved.
        storage: id => { const s = this.specs.get(id); if (!s) throw coded('unavailable', 'plugin is not running'); return storageFor(userData, s.manifest, s.granted); },
        // Any registered plugin, running or not: Settings lists and resets its saved spots (as resetPlugin reaches its store).
        savedStorage: id => {
          const s = this.specs.get(id), m = s?.manifest ?? this.registry.manifestOf(id);
          if (!m) throw coded('not_found', 'plugin');
          return storageFor(userData, m, s?.granted ?? this.grants.get(id)?.granted ?? emptyGranted());
        },
        manifest: id => this.specs.get(id)?.manifest,
        onTop: () => this.onOverlayTop(),
        emitMain: (id, event, data) => { if (this.isReady(id)) this.ports.get(id)?.postMessage({ event, data }); },
      },
    });
    installThumbIpc(this.os.thumbnails); // the slot views' pointer and state messages
    registerOsMethods(this.dispatcher, this.os, id => this.isBuiltIn(id)); // windows.setBounds is for built-in plugins only (API 1.29.0)
    // `files` (API 1.1.0): the host's dialogs, the main pages' own gesture credits, every overlay hidden while a dialog is up.
    this.files = new FilesService({
      dialogs: opts.fileDialogs ?? noFileDialogs, mainCredits: this.os.mainCredits, overlays: this.os.overlays,
      nameOf: id => this.registry.manifestOf(id)?.name ?? 'A plugin', log: line => console.warn(line),
    });
    registerFilesMethods(this.dispatcher, this.files);
    // `data` (API 1.3.0): the bundled packs, for an allowlisted plugin that is built-in or the first-party exempt install only (namespaces.ts, hostapi/datamethods.ts).
    // API 1.27.0: the hub price table `market.hubs` is downloaded by the dataset fetcher (one cache, one request in flight), so it needs `datasets`.
    const packs = new DataPacks(opts.dataDir ?? bundledDataDir(), readCapped, opts.datasets ? { 'market.hubs': opts.datasets.hubPack } : {});
    if (opts.datasets) packs.setSource('market.depth', opts.datasets.depthPack); // API 1.37.0: the order books of the hubs, from the same fetcher
    registerDataMethods(this.dispatcher, packs);
    // `images` (API 1.34.0): every plugin; the ids come from the verified `sde.types` pack, the switch from the global settings, read at every call.
    registerImagesMethods(this.dispatcher, opts.typeIcons ? wireTypeIcons(opts.typeIcons, packs, this.os.settings) : null);
    // `db` (API 1.12.0): the plugin's own SQLite database in a separate process; the namespace exists for a built-in plugin with the `database` grant only (namespaces.ts).
    // `db` is registered at the end of the constructor, with db.backup and db.restore: they need the owner-delete layer, built last.
    // `gamelog` (API 1.2.0): typed game events keyed per plugin; it shares the vault cache and the tail count with `logs`.
    this.gamelog = new GamelogHub({ events: cynod, hostKey: () => this.os.hostKey, vault, lease, cynod: () => this.cynod });
    registerGamelogMethods(this.dispatcher, this.gamelog, (id, pageId) => this.os.begin(id, pageId));
    // `chat` (API 1.5.0): the lines of the channels the user picked, for a plugin with no way out or a built-in one.
    const chatPicks = (id: string): string[] => this.chatPicks(id);
    this.chat = new ChatHub({ events: cynod, cynod: () => this.cynod, picks: chatPicks, log: c => console.warn('CHAT_SEND_FAILED', c) });
    this.picker = new ChannelPicker({
      credits: this.os.mainCredits, ask: opts.channelAsk ?? (async () => { throw coded('unavailable', 'no channel picker here'); }),
      cynod: () => this.cynod, picks: chatPicks, save: (id, list) => setChatChannels(this.grants, id, list),
    });
    registerChatMethods(this.dispatcher, this.chat, chatPicks, id => this.isBuiltIn(id), this.picker, id => this.firstPartyExempt(id));
    watchChatChannels(this.grants, id => this.chat.picksChanged(id));
    // `ai` (API 1.4.0): the user's providers and keys stay in the AiService; the page gets a stream of events and nothing else.
    this.ai = opts.ai;
    if (opts.ai) this.aiPages = registerAiMethods(this.dispatcher, opts.ai, this.os.credits, this.os.grants); // API 1.23.0: a grant pays a Claude Code turn in ask mode
    // `dataapi` (API 1.4.0): the user's data key stays in the vault; the page gets a fixed result shape and nothing else.
    this.dataApi = opts.dataApi;
    if (opts.dataApi) registerDataApiMethods(this.dispatcher, opts.dataApi);
    if (opts.datasets) registerDatasetMethods(this.dispatcher, opts.datasets); // `dataapi.dataset` (API 1.25.0): keyless, one cache for every plugin
    // `fit` (API 1.14.0): the engine child is the host's, shared by every plugin; the page gets checked results and nothing else.
    if (opts.fit) {
      const fit = registerFitMethods(this.dispatcher, opts.fit);
      this.fitHandle = fit;
      // A job holds a character's skills: the grant store's changes purge it (the uninstall's grant step, `fit` withdrawn, Characters revoked or narrowed).
      purgeFitJobsOnGrantChange(this.grants, id => fit.purge(id));
    }
    this.egress = opts.egress ?? new EgressHost(spawnEgressProc);
    this.egress.onDown(ids => this.networkStopped(ids));
    // cynod forgets the cached ESI answers of characters a grant change takes away (a Characters revoke, a narrowed selection); a failed
    // forget is sent again at every cynod start. The ids come from the grant store and the registry, never from a plugin's message.
    const esiCall: EsiCall = (m, p) => this.cynod.call(m, p);
    const esiCache = wireEsiCache(this.grants, esiCall, cynod);
    this.esiForgets = esiCache.forgets;
    this.registry = new PluginRegistry({
      dirs: () => opts.dirs ?? [], installedDir: opts.installedDir, skip: opts.skipPlugin, admit: opts.admitPlugin, sourceOf: opts.sourceOfPlugin, originOf: opts.originOfPlugin, sourceIndexOf: opts.sourceIndexOfPlugin, builtIn: id => this.isBuiltIn(id), revoked: opts.revokedPlugin, sourceHold: opts.sourceHeldPlugin,
      prefs: this.prefs, grants: this.grants, prompter: opts.prompter ?? new DenyPrompter(),
      services: this.services, contributions: this.contributions, runtime: this,
      proxyFactory: (id, mode, g, m) => { // the granted origins and the localNetwork state; the proxy process makes them host:port
        const net = networkReach(m, g);
        return this.egress.proxyFor(id, mode, net.origins, net.lan);
      },
      egress: id => ({ mode: this.options.get(id)?.layers.egress ?? defaultEgress(), watches: this.watches.get(id) ?? [] }),
      resetPlugin: (id, prompted, mode) => this.resetPlugin(id, prompted, userData, undefined, mode),
      owner: () => this.ownerDeletes,
      onFirstScan: ids => {
        void esiCache.onFirstScan(ids);
        void this.ownerDeletes.replay().catch(() => console.warn('STORE_DELETE_REPLAY_FAILED')); // what a crash or a failed delete left owed is finished before the owing plugins start (their start is held until then)
      }, // every other plugin's cached ESI answers go, and those of a plugin without Characters
      onMissingMain: m => this.missingMain(m), // the host guard: a plugin whose main page is not on disk at a scan
      notSaved: id => { this.notifications.post({ kind: 'host' }, { ...revokeNotSavedNotice(this.registry.manifestOf(id)?.name ?? 'A plugin'), severity: 'attention' }); },
      readyMs: READY_MS, idle: this.idle, onSuspending: id => this.quietStop.add(id), onSuspended: id => { this.quietStop.delete(id); this.emitView(id, 'suspended'); },
      gestureGrants: this.os.grants, // a closed window ends the grants its plugin gave (API 1.23.0)
      forgetPresses: id => this.os.forgetPresses(id), // and its closing press (Alt+F4) is not a credit
    });
    // `permissions` (API 1.17.0): the manifest's optional items. A request asks through the registry (the optional-only prompt, then the restart); the handler names
    // the asker 'plugin' itself. Every permission question of a plugin runs in its grant queue, so a queued or running grant change counts as an open question.
    registerPermissionsMethods(this.dispatcher, permissionsDeps({ mainCredits: () => this.os.mainCredits, grants: this.grants, registry: this.registry, promptOpen: opts.promptOpen }));
    // `esi.saveFitting` / `esi.deleteFitting` (API 1.24.0): the only ESI write route besides the waypoints. The call spends one main-page credit, which only
    // opens the host's confirmation (through the prompt queue); the write runs on the user's press there. A page that stops, crashes or reloads answers
    // its open confirmation cancel (OsServices.onReset), and `begin` makes the call stale, so nothing is written for a page that is gone.
    const esiConfirm = opts.esiConfirm;
    registerEsiWrite(this.dispatcher, {
      mainCredits: () => this.os.mainCredits,
      perCharacter: s => PER_CHARACTER_SCOPES.has(s),
      itemNames: ids => engineItemNames(opts.fit, ids),
      confirm: req => { if (!esiConfirm) throw coded('unavailable', 'the host cannot confirm an ESI write here'); return esiConfirm.confirm(req); },
      begin: id => this.os.begin(id),
    });
    if (esiConfirm) this.os.onReset(id => esiConfirm.cancelPlugin(id));
    const control: PluginControl = {
      withDb: () => this.registry.list().flatMap(({ id }) => { const q = this.registry.manifestOf(id)?.permissions.database?.quotaMB; return q === undefined ? [] : [{ id, quotaMB: q }]; }),
      isRunning: id => this.registry.isLive(id),
      stop: id => this.registry.stopAndWait(id),
      // Not awaited: a start may wait for a permission question, and a delete (inside a grant decision or the Characters page) must not wait for the user. A replay starts only what starts at startup.
      start: (id, why) => {
        const m = this.registry.manifestOf(id);
        if (m && !(why === 'replay' && !m.activationEvents.includes('onStartup'))) void this.registry.activate(id).catch(() => undefined);
        return Promise.resolve();
      },
    };
    this.ownerDeletes = new OwnerDeletes({
      userData, pending: new FilePendingStore(path.join(userData, 'pending-store-deletes.json')), store: this.store, plugins: control,
      vault: {
        remove: id => this.vaultService ? this.vaultService.remove(id) : Promise.reject(coded('unavailable', 'no vault')),
        list: () => this.vaultService ? this.vaultService.trustedIds() : Promise.resolve(null),
      },
      granted: id => {
        const r = this.grants.get(id);
        if (!r || r.granted.characters === 'none' || (r.revoked ?? []).includes('characters')) return 'none';
        return r.granted.characters === 'all' ? 'all' : [...r.granted.selected];
      },
      pruneSelected: id => this.pruneSelected(id),
      lostNotice: () => { this.notifications.post({ kind: 'host' }, { ...pendingDeletesLostNotice(), severity: 'attention' }); },
      log: line => console.warn(line), // plugin ids and codes only: never a path, a message or SQL
      failedNotice: id => { if (!this.quietDeleteNotice.has(id)) this.notifications.post({ kind: 'host' }, { ...ownerDeleteOwedNotice(this.registry.manifestOf(id)?.name ?? 'A plugin'), severity: 'attention' }); },
    });
    registerDbMethods(this.dispatcher, this.store, new DbBackup({
      files: this.files, store: this.store, ownerDeletes: this.ownerDeletes,
      quotaMB: id => this.registry.manifestOf(id)?.permissions.database?.quotaMB ?? 0, nameOf: id => this.registry.manifestOf(id)?.name ?? 'A plugin',
    }));
    // Idle suspension and the memory-pressure check, once a minute. holds() is the union of windows subscriptions, overlays, slots,
    // hotkeys (ok entries only) and log subscriptions; while a portal bind failed its chords count as not held, so holds() can be false
    // then, which is acceptable: suspension also needs 30 idle minutes.
    setInterval(() => { this.idleTick(); }, 60_000).unref();
  }

  /**
   * The data wipe of a plugin that is not registered yet (an install, market/installer.ts): what an earlier copy of the id left (its storage,
   * the web data of `persist:plugin-<id>`, the host's texts) goes before the staged manifest's grant is stored. `m` is the staged manifest.
   */
  resetStaged(m: ManifestV1, prompted: boolean): Promise<void> {
    return this.resetPlugin(m.id, prompted, app.getPath('userData'), m);
  }

  /**
   * The data wipe: storage down to `__settings` and the host-issued overlay keys, the web data of `persist:plugin-<id>` cleared.
   * `staged`: the manifest of a plugin not registered yet (resetStaged), used only while the registry has none of the id.
   */
  private resetPlugin(id: string, prompted: boolean, userData: string, staged?: ManifestV1, mode: WipeMode = 'reset'): Promise<void> {
    const manifestOf = (pid: string): ManifestV1 | undefined => this.registry.manifestOf(pid) ?? (staged?.id === pid ? staged : undefined);
    return wipePlugin({
      storage: pid => {
        const m = manifestOf(pid);
        if (!m) throw coded('not_found', 'plugin');
        return storageFor(userData, m, this.grants.get(pid)?.granted ?? emptyGranted());
      },
      issued: pid => this.issuedKeys.of(pid),
      clearPartition: async pid => { const ses = session.fromPartition(`persist:plugin-${pid}`); await ses.clearStorageData(); await ses.clearCache(); },
      dropJobs: pid => { if (this.fitHandle) purgeFitJobsOnReset(id => this.fitHandle!.purge(id), pid, c => console.warn(c)); },   // a job result carries skill-derived data: the data reset takes it too
      clearHostTexts: pid => { this.tiles.forget(pid); this.contributions.clearTexts(pid); this.notifications.dropFor(pid); },
      notice: pid => { this.notifications.post({ kind: 'host' }, { ...resetNotice(manifestOf(pid)?.name ?? 'A plugin'), severity: 'attention' }); },
      failed: pid => { this.notifications.post({ kind: 'host' }, { ...wipeFailedNotice(manifestOf(pid)?.name ?? 'A plugin'), severity: 'attention' }); },
      // The data reset deletes the plugin's database file (never creating a db/); a failure is a failed wipe, with the wipe's own notice
      database: async pid => { this.quietDeleteNotice.add(pid); try { await this.ownerDeletes.resetFile(pid); } finally { this.quietDeleteNotice.delete(pid); } },
    }, id, prompted, mode);
  }

  /** The removed character leaves the selection of every plugin's grant (saved: a selection kept in memory only would bring the id back at the next start). */
  private pruneSelected(characterId: number): void {
    if (this.fitHandle) purgeFitJobsOnCharacterRemoved(this.grants.all(), characterId, id => this.fitHandle!.purge(id));   // before the prune: a selection that held it still counts
    for (const rec of this.grants.all()) {
      if (!rec.granted.selected.includes(characterId)) continue;
      try { this.grants.setSaved({ ...rec, granted: { ...rec.granted, selected: rec.granted.selected.filter(n => n !== characterId) } }); }
      catch { console.warn('GRANT_PRUNE_NOT_SAVED'); }
    }
  }

  /** The share of memory available now (null: unknown), as the pressure check reads it. */
  private availableNow(): number | null {
    return availableFraction(process.platform, () => fs.readFileSync('/proc/meminfo', 'utf8'), () => { const i = process.getSystemMemoryInfo(); return { total: i.total, free: i.free }; });
  }

  /**
   * The 60 s tick: idle suspension with the real view predicate, then the memory-pressure check. `tracker` and `frac` (available
   * memory share; default: read from the system) are injectable for tests. Returns what it suspended.
   */
  idleTick(tracker: IdleTracker = this.idle, frac?: number | null, now?: number): { idle: string[]; pressure: number } {
    const idle = this.registry.suspendIdle(tracker, id => this.isHeld(id), id => this.countsAsShown(id));
    if (idle.length > 0) console.log('PLUGIN_SUSPENDED', idle.length);
    const avail = frac === undefined ? this.availableNow() : frac;
    const pressure = this.suspendUnderPressure(avail, now);
    if (pressure > 0) console.log('MEMORY_PRESSURE suspended=' + pressure); // a count only: no plugin ids
    this.store.idleTick(avail !== null && avail < PRESSURE); // idle database processes close (120 s), all of them under memory pressure
    return { idle, pressure };
  }

  /**
   * Suspends the hidden, unheld running plugins when available memory is below PRESSURE: non-background ones at once, and background ones that opted in
   * (`suspendUnderPressure`) once the host has seen their view hidden for IDLE_MS. For an opt-in plugin the time hidden is the idleness: its own API traffic
   * (another plugin polling its service) and a windows subscription (it subscribes again when it starts) do not keep it; every other hold does. `now` is injectable.
   * Returns how many were suspended.
   */
  suspendUnderPressure(frac: number | null = this.availableNow(), now: number = performance.now()): number {
    const snap = this.registry.snapshot();
    for (const id of [...this.hiddenSince.keys()]) if (!snap.some(p => p.id === id)) this.hiddenSince.delete(id);   // an id that left the registry
    for (const p of snap) {   // the clock runs on every tick, pressure or not
      if (!p.releasable || p.state !== 'running' || this.countsAsShown(p.id)) this.hiddenSince.delete(p.id);
      else if (!this.hiddenSince.has(p.id)) this.hiddenSince.set(p.id, now);
    }
    if (frac === null || frac >= PRESSURE) return 0;
    const victims = pressureVictims(snap.map(p => ({
      id: p.id, state: p.state, background: p.background, shown: this.countsAsShown(p.id), held: this.isHeld(p.id, p.releasable, true), // a running database call holds against idle suspension, not against memory pressure: the close lets it end
      releasable: p.releasable, idle: p.releasable && now - (this.hiddenSince.get(p.id) ?? now) >= IDLE_MS,
    })));
    for (const id of victims) { this.hiddenSince.delete(id); this.registry.suspend(id); }
    return victims.length;
  }

  // ---- view placement ----------------------------------------------------------------------------------------------

  /**
   * Places the plugin's main view in `target.win` at `target.bounds` (above that window's host view), or parks it in the hidden plugin
   * window (`null`). A view that does not exist yet is placed when it is created. The page is never reloaded by a move.
   */
  placeView(id: string, target: { win: BaseWindow; bounds: Rect } | null): void {
    if (target === null || target.win.isDestroyed()) this.placed.delete(id); else this.placed.set(id, target);
    const e = this.entries.get(id);
    if (e) this.attach(id, e.view, e.bounds);
  }

  private attach(id: string, view: WebContentsView, parkBounds: Rectangle): void {
    const p = this.placed.get(id);
    const win = p && !p.win.isDestroyed() ? p.win : this.win;
    if (win.isDestroyed()) return; // the plugin window is gone (quitting): nothing to add to
    const cur = this.parents.get(id);
    if (cur !== win) {
      if (cur && !cur.isDestroyed()) { try { cur.contentView.removeChildView(view); } catch { /* already gone */ } }
      win.contentView.addChildView(view);
      this.parents.set(id, win);
    }
    view.setBounds(p && win === p.win ? p.bounds : parkBounds);
    view.setVisible(!this.isHidden(id));
  }

  /** The window the plugin's view is currently placed in (undefined: parked or not placed). */
  placedWindow(id: string): BaseWindow | undefined {
    const p = this.placed.get(id);
    return p && !p.win.isDestroyed() ? p.win : undefined;
  }

  /** Re-parks every view placed in `win` (the main window calls this before it closes: a plugin view must not be destroyed with it). */
  parkWindow(win: BaseWindow): void {
    for (const [id, p] of [...this.placed]) if (p.win === win) this.placeView(id, null);
  }

  /** Visible (`on`) or hidden by the reason `manual`; the host layer uses `hideView` with its own reasons. */
  setViewVisible(id: string, on: boolean): void {
    if (on) this.unhideView(id, 'manual'); else this.hideView(id, 'manual');
  }

  /** Hides the view for `reason`. Reasons count apart: the view is visible again only when every reason was removed. */
  hideView(id: string, reason: string): void {
    this.hideReasons.add(id, reason);
    this.entries.get(id)?.view.setVisible(false);
  }

  /** Removes one reason; the view shows when it was the last. */
  unhideView(id: string, reason: string): void {
    this.hideReasons.remove(id, reason);
    if (!this.isHidden(id)) this.entries.get(id)?.view.setVisible(true);
    this.noteShown(id);
  }

  /**
   * A look at a view, however short, restarts its memory-pressure clock (`hiddenSince`): the tick only samples once a minute and would miss it. Called when a reason is removed,
   * and by the window hooks (show, restore, move) in main.ts. Without `id`, for every view that counts as shown.
   */
  noteShown(id?: string): void {
    if (this.hiddenSince.size === 0) return;
    for (const k of id === undefined ? [...this.hiddenSince.keys()] : [id]) if (this.countsAsShown(k)) this.hiddenSince.delete(k);
  }

  private isHidden(id: string): boolean { return this.hideReasons.hidden(id); }

  /** Gives the plugin's view keyboard focus (after a host popup that took it closes). */
  focusView(id: string): void {
    const wc = this.entries.get(id)?.view.webContents;
    if (wc && !wc.isDestroyed()) wc.focus();
  }

  /** Whether the plugin's view holds the keyboard. */
  isViewFocused(id: string): boolean {
    const wc = this.entries.get(id)?.view.webContents;
    return !!wc && !wc.isDestroyed() && wc.isFocused();
  }

  /** Placed in a visible, non-minimised window and set visible. */
  isViewShown(id: string): boolean {
    return this.onScreen(id) && !this.isHidden(id);
  }

  /** What the user is looking at for idle and memory suspension: shown, or hidden only by host layers (`layer:<window>`) under a popup. */
  countsAsShown(id: string): boolean {
    return this.onScreen(id) && (!this.isHidden(id) || this.hideReasons.onlyLayers(id));
  }

  private onScreen(id: string): boolean {
    const p = this.placed.get(id);
    return !!p && this.entries.has(id) && !p.win.isDestroyed() && p.win.isVisible() && !p.win.isMinimized();
  }

  /** A `data:image/png` snapshot of the shown view, or null when it is not shown or the capture takes over 150 ms. */
  async capture(id: string): Promise<string | null> {
    const e = this.entries.get(id);
    if (!e || !this.isViewShown(id) || e.view.webContents.isDestroyed()) return null;
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const late = new Promise<null>(r => { timer = setTimeout(() => { over = true; r(null); }, 150); });
    // A view that has not produced a frame yet (just shown) makes capturePage reject at once with UnknownVizError (measured on KWin, about 1 run in 12 of
    // ui-home): ask again until a frame is there or the 150 ms are used up.
    const once = (): Promise<string | null> => e.view.webContents.capturePage()
      .then(img => (img.isEmpty() ? null : `data:image/png;base64,${img.toPNG().toString('base64')}`)).catch(() => null);
    const shot = (async (): Promise<string | null> => {
      for (;;) {
        const r = await once();
        if (r !== null || over || e.view.webContents.isDestroyed()) return r;
        await new Promise(res => setTimeout(res, 15));
        if (over || e.view.webContents.isDestroyed()) return null;
      }
    })();
    try { return await Promise.race([shot, late]); } finally { clearTimeout(timer); over = true; }
  }

  /** Follows the lifecycle of every plugin view. */
  onView(fn: (e: { pluginId: string; state: ViewState }) => void): void { this.viewListeners.push(fn); }

  /** Ctrl+K in a plugin view is swallowed before the plugin sees it and reported here. */
  onHostChord(fn: (pluginId: string, chord: 'Ctrl+K') => void): void { this.chordListeners.push(fn); }

  private emitView(pluginId: string, state: ViewState): void {
    for (const fn of [...this.viewListeners]) { try { fn({ pluginId, state }); } catch { /* a listener never breaks the lifecycle */ } }
  }

  // The egress process exited: every plugin that had a proxy in it is stopped as crashed ("network stopped"). Its session points at a
  // port that now refuses connections; it starts again on its next activation, with a proxy in the restarted process.
  private networkStopped(ids: string[]): void {
    if (this.win.isDestroyed()) return; // the plugin window lives until quit: the app is ending (app.exit kills the process too), nothing to stop
    for (const id of ids) {
      const st = this.registry.state(id);
      if (st !== 'running' && st !== 'starting') continue; // another host's plugin, or already torn down
      console.log('PLUGIN_GONE', id, 'egress', 'network stopped');
      this.emitView(id, 'crashed');
      this.quietStop.add(id); this.registry.gone(id); this.quietStop.delete(id); // the state stays `crashed`, as at the crash limit
    }
  }

  /** Starts the plugin again with a fresh restart budget (also after the crash limit was reached). */
  async restart(id: string): Promise<void> {
    const e = this.entries.get(id);
    if (e) e.restarts = 0;
    await this.registry.activate(id);
  }

  /** The built-in source, as the `data` namespace needs it: the caller's rule (main.ts) AND a registry entry from a non-strict root (never installed, never a dev folder). */
  private isBuiltIn(id: string): boolean { return this.builtInRule(id) === true && this.registry.fromBundledRoot(id); }
  /** The registry's first-party verdict (the install record, firstpartyallow.ts), for `chat` and `data` only; never part of isBuiltIn. */
  private firstPartyExempt(id: string): boolean { return this.registry.firstPartyExempt(id); }

  /** The channels the user picked for the plugin. */
  private chatPicks(id: string): string[] { return getChatChannels(this.grants, id); }

  /** Whether the plugin holds something that keeps it from being suspended. */
  isHeld(id: string, ignoreWindows = false, ignoreStore = false): boolean { return (!ignoreStore && this.store.inFlight(id)) || this.os.holds(id, ignoreWindows) || this.core.holds(id) || this.services.busy(id) || this.files.busy(id) || this.gamelog.holds(id) || this.chat.holds(id) || this.picker.busy(id); }

  /**
   * Adds the plugin in `dir` (its name is its id) and starts it, with these bounds, layers and probe query. Resolves with the id
   * once the page is up, or null when it did not load (logged; test builds exit on a refused manifest, which proves nothing).
   * probeQuery: test builds only; appended to the entry URL (the manifest's main never carries a query).
   */
  async open(dir: string, bounds: Rectangle, override: Partial<Layers> = {}, probeQuery?: string): Promise<string | null> {
    const r = this.registry.addPluginDir(dir);
    if (!r.ok) {
      console.error('PLUGIN_NOT_LOADED', path.basename(dir), r.code);
      if (TEST_BUILD) app.exit(1); // a test run with a refused manifest proves nothing: fail instead of hanging
      return null;
    }
    this.configure(r.id, bounds, override, probeQuery);
    try { await this.registry.activate(r.id); } catch { return null; } // the registry logged why
    return r.id;
  }

  /** Where a plugin's view sits and which egress layers it runs with (the defaults otherwise). Call before it starts. */
  configure(id: string, bounds: Rectangle, override: Partial<Layers> = {}, probeQuery?: string): void {
    // A caller's layers apply only in a test build, packaged or not: the product always runs the full stack.
    this.options.set(id, { bounds, layers: { ...fullLayers(), ...(egressTestSwitches(TEST_BUILD, '').layerOverride ? override : {}) }, query: TEST_BUILD ? probeQuery : undefined });
  }

  // ---- Runtime (driven by the registry) ----------------------------------------------------------------------------

  async start(spec: Spec, ctx: { egress: EgressPlan; isCurrent(): boolean }): Promise<void> {
    const manifest = spec.manifest;
    const o = this.options.get(manifest.id) ?? { bounds: DEFAULT_BOUNDS, layers: fullLayers() };
    const layers = o.layers;
    const undo: (() => void)[] = [];
    this.cleanups.set(manifest.id, undo);
    undo.push(() => this.forgetMisses(manifest.id)); // a stopped plugin's pending batch goes (before its line, nothing is logged)
    this.scanMisses.delete(manifest.id); // It starts, so its main page is there again; an old scan record goes (the guard's own state stays)
    const ses = session.fromPartition(`persist:plugin-${manifest.id}`);
    this.specs.set(manifest.id, spec);
    undo.push(() => { if (this.specs.get(manifest.id) === spec) this.specs.delete(manifest.id); });
    const root = spec.real; // the scan's real directory (loader.ts verified it is still that directory)
    // The page's files are served from one opened descriptor each (openPluginFile): no link swapped in later can leak a file.
    // A file is read whole and then streamed, so the bytes of unfinished responses count against a per-plugin budget (503 beyond it).
    const budget = new ServeBudget();
    this.budgets.set(manifest.id, budget);
    undo.push(() => { if (this.budgets.get(manifest.id) === budget) this.budgets.delete(manifest.id); });
    const net = networkReach(spec.manifest, spec.granted); // the policy, the filter and the CORS rewrite below hold what the proxy holds
    ses.protocol.handle('eve-plugin', req => {
      const notFound = () => new Response('not found', { status: 404 });
      const u = new URL(req.url);
      if (u.host !== manifest.id) return notFound();
      // Read whole from the checked descriptor, which is closed in every case (a stream could leak it on an aborted request).
      let f;
      try { f = readPluginFile(root, u.pathname, spec.strict, undefined, { dev: spec.dev, ino: spec.ino, native: spec.native }, budget); }
      catch (e) {
        if (e instanceof ServeBusy) return new Response('busy', { status: 503, headers: { 'Retry-After': '1' } });
        throw e;
      }
      if (!f) {
        const res = notFound();
        // The host guard: only this plugin's own 404, and only a load-critical file that is really missing (never a refusal). Nothing here reaches the response.
        try {
          const rel = relRequestPath(u.pathname);
          if (rel && isLoadCritical(rel) && isMissing(root, rel)) this.guard.miss(manifest.id, pageOf(req, manifest.id, manifest.main), rel);
        } catch { /* the guard never changes an answer */ }
        return res;
      }
      const headers = new Headers({ 'Content-Type': f.type, 'X-Content-Type-Options': 'nosniff' });
      if (layers.csp) headers.set('Content-Security-Policy', csp({ network: net.origins }, { wasm: spec.manifest.wasm === true }));
      // The budget is released when the body has been handed over, or when the request is cancelled or aborted.
      const { data, release } = f;
      let off = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (off < data.length) { c.enqueue(data.subarray(off, off + SERVE_CHUNK)); off += SERVE_CHUNK; }
          if (off >= data.length) { c.close(); release(); }
        },
        cancel() { release(); },
      });
      req.signal.addEventListener('abort', release, { once: true });
      return new Response(body, { status: 200, headers });
    });
    undo.push(() => ses.protocol.unhandle('eve-plugin'));
    const allowed = new Set(net.origins.map(h => new URL(h).origin));
    undo.push(() => { ses.webRequest.onBeforeRequest(null); ses.webRequest.onHeadersReceived(null); });
    if (layers.filter) ses.webRequest.onBeforeRequest((d, cb) => {
      const u = new URL(d.url);
      const ok = (u.protocol === 'eve-plugin:' && u.host === manifest.id) || allowed.has(u.origin);
      if (!ok) {
        // Plugin-chosen URLs are attacker data: count them, log only the first few and only the origin.
        const n = (this.blocked.get(manifest.id) ?? 0) + 1;
        this.blocked.set(manifest.id, n);
        if (n <= 3) console.log('BLOCKED', manifest.id, u.origin, n === 3 ? '(further refusals are only counted)' : '');
      }
      cb({ cancel: !ok });
    });
    // The data portal sends no CORS headers, so a fetch from the eve-plugin:// origin fails even though the network
    // allowlist permits it. Grant CORS only for allowlisted origins, and only to this plugin's own origin.
    ses.webRequest.onHeadersReceived((d, cb) => {
      const headers = { ...d.responseHeaders };
      if (allowed.has(new URL(d.url).origin)) {
        for (const k of Object.keys(headers)) if (k.toLowerCase().startsWith('access-control-')) delete headers[k];
        headers['Access-Control-Allow-Origin'] = [`eve-plugin://${manifest.id}`];
      }
      cb({ responseHeaders: headers });
    });
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    const noDownload = (e: Electron.Event) => e.preventDefault(); // a plugin never writes files to the user's disk
    ses.on('will-download', noDownload);
    undo.push(() => { ses.off('will-download', noDownload); ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false); }); // never null: Electron's default grants everything
    // Chromium reports preconnect hints to the session and leaves the socket to the app: the host never calls
    // ses.preconnect(), so a hint opens nothing. Recorded for the egress test only.
    const onHint = (_e: Electron.Event, url: string) => {
      const l = this.preconnects.get(manifest.id) ?? [];
      if (l.length < 20) l.push(url);
      this.preconnects.set(manifest.id, l);
      if (layers.preconnectEcho) ses.preconnect({ url, numSockets: 1 }); // test only: what an app that acts on hints would open
    };
    ses.on('preconnect', onHint);
    undo.push(() => ses.off('preconnect', onHint));
    // The proxy must be in place before the first request, so the view is created once the session is configured.
    // A plugin whose egress cannot be confirmed is not loaded at all (fail closed).
    await this.configureEgress(ses, layers, ctx.egress);
    // The switch is off, but the policy and the filter still hold the local origins (networkreach.ts), and the partition's HTTP cache outlives the page, a crash and
    // a restart of the app: a reply kept while the switch was on would be served without the proxy. A clear that fails stops the start.
    if (net.lan === 'off') await ses.clearCache();
    if (!ctx.isCurrent()) throw coded('unavailable', 'superseded');
    // Test-build dev reload is for fixture roots only. An installed copy changes only through the installer, which restarts the plugin itself; a dev folder has its own
    // watcher (devfolder.ts). On Windows the recursive watcher also fires on reads and AV scans, and it reloaded the installed Intel page under a press.
    if (!spec.strict && this.devReload) undo.push(this.watch(manifest.id, root));
    this.create({ view: undefined as unknown as WebContentsView, manifest, granted: spec.granted, dir: root, bounds: o.bounds, restarts: 0, layers, query: TEST_BUILD ? o.query : undefined }, 'starting');
    await this.waitReady(manifest.id, READY_MS); // resolves once the preload has connected its port
  }

  /** The host theme as plugin `id` sees it: the one place that maps a plugin to its palette class (`theme.get` and `theme.changed` both use it). */
  themeOf(id: string): ThemeInfo {
    const m = this.registry.manifestOf(id);
    if (!m || !this.themeFor) throw coded('unavailable', 'theme is not available');
    return this.themeFor(paletteClass(m));
  }

  /**
   * Sends `event` to every page that can take it: each ready main page and each open overlay page (an overlay's channel exists from its
   * preload's first message). `perPlugin` builds the data for the plugin the page belongs to; a throw skips that plugin only.
   * A page that already got exactly this data for this event is not sent it again (the last JSON is kept per port).
   */
  broadcast(event: string, perPlugin: (pluginId: string) => unknown): void {
    const send = (port: MessagePortMain | undefined, id: string): void => {
      if (!port) return;
      try {
        const data = perPlugin(id);
        const json = JSON.stringify(data);
        const last = this.lastBroadcast.get(port) ?? new Map<string, string>();
        if (last.get(event) === json) return;
        port.postMessage({ event, data });
        last.set(event, json); // after the send: a failed send is tried again next time
        this.lastBroadcast.set(port, last);
      } catch { /* a page that went away must not stop the others */ }
    };
    for (const id of this.ports.keys()) if (this.isReady(id)) send(this.ports.get(id), id);
    for (const rec of this.overlayPages.values()) send(rec.port, rec.plugin);
  }

  isReady(id: string): boolean { return this.ready.has(id) && this.ports.has(id); }

  whenReady(id: string, ms: number): Promise<void> { return this.waitReady(id, ms); }

  send(id: string, msg: object): void {
    const port = this.ports.get(id);
    if (!port || !this.ready.has(id)) throw coded('unavailable', 'plugin is not ready');
    port.postMessage(msg);
  }

  // Undoes start(): view, session handlers and listeners, file watcher, the page's channel. The proxy is the registry's.
  // Safe to call for an id that never started. The plugin's registration (services, contributions) stays.
  stop(id: string): void | Promise<void> {
    const e = this.entries.get(id);
    let gone: Promise<void> | undefined;
    if (e) {
      e.restarts = 99;
      const parent = this.parents.get(id) ?? this.win;
      if (!parent.isDestroyed()) { try { parent.contentView.removeChildView(e.view); } catch { /* already gone */ } }
      this.parents.delete(id);
      gone = whenDestroyed(e.view.webContents); // registered before close(): the caller may wait until the page is destroyed (the main page; overlay pages are not awaited)
      e.view.webContents.close(); this.entries.delete(id);
      if (!this.quietStop.delete(id)) this.emitView(id, 'stopped');
    }
    this.rejectWaiters(id);
    this.os.resetPlugin(id); // subscriptions and gesture credits of the main page
    this.core.forget(id); // flushes the plugin's storage
    this.gamelog.forget(id);
    this.chat.forget(id);
    this.files.forget(id); // an open stream save: its temp file goes
    this.dispatcher.forget(id);
    this.ai?.abortAll(id); // the stop and the reload of the plugin: its upstream requests close
    this.dataApi?.forget(id); // the same for its data API calls, and its rate state goes
    this.fitHandle?.forget(id); // its fit rate state and in-flight engine calls go
    this.contributions.connect(id, undefined);
    this.ports.get(id)?.close();
    this.ports.delete(id);
    this.ready.delete(id);
    for (const f of this.cleanups.get(id) ?? []) f();
    this.cleanups.delete(id);
    this.blocked.delete(id);
    this.preconnects.delete(id);
    // The plugin's database process closes with it (stop, suspend, crash given up, unregister): the call in flight ends, a stuck process is killed after 2 s.
    // The returned promise also waits for the exit, so a wipe or an uninstall never deletes a file the process still holds open (Windows).
    if (this.store.running().includes(id)) { const closed = this.store.close(id); return gone ? Promise.all([gone, closed]).then(() => undefined) : closed; }
    void this.store.close(id); // a pending restart, a give-up and the waiting calls end here
    return gone;
  }

  /** Stops the plugin's page; a later use starts it again. */
  unload(id: string) { this.registry.stop(id); }

  private waitReady(id: string, ms: number): Promise<void> {
    if (this.isReady(id)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const w = { resolve, reject, timer: setTimeout(() => {
        const l = this.waiters.get(id) ?? [];
        this.waiters.set(id, l.filter(x => x !== w));
        reject(coded('timeout', 'page did not become ready'));
      }, ms) };
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), w]);
    });
  }

  private rejectWaiters(id: string) {
    const l = this.waiters.get(id) ?? [];
    this.waiters.delete(id);
    for (const w of l) { clearTimeout(w.timer); w.reject(coded('unavailable', 'plugin was stopped')); }
  }

  private markReady(id: string) {
    this.ready.add(id);
    this.emitView(id, 'ready');
    const l = this.waiters.get(id) ?? [];
    this.waiters.delete(id);
    for (const w of l) { clearTimeout(w.timer); w.resolve(); }
  }

  // Points the plugin partition at its own host proxy. '<-loopback>' removes Chromium's implicit loopback bypass:
  // without it a plugin could reach 127.0.0.1 (cynod, the dev servers, the host's own listeners) around the proxy.
  // A plugin with an empty `network` list still gets a proxy (allow mode with an empty set refuses everything).
  private async configureEgress(ses: Electron.Session, layers: Layers, plan: EgressPlan) {
    if (plan.mode === 'off') return;
    // 'dead' (test only): nothing listens at port 1, every request fails to connect
    if (plan.mode !== 'dead' && plan.proxyPort === null) throw new Error('no egress proxy');
    const rules = plan.mode === 'dead' ? 'http://127.0.0.1:1' : `http://127.0.0.1:${plan.proxyPort}`;
    const PUBLIC = 'https://egress-check.example/', LOOPBACK = 'http://127.0.0.1:1/';
    // The answers before setProxy: stale ones confirmProxy may see again until the resolver has the new config.
    const before = await ses.resolveProxy(PUBLIC), beforeLo = await ses.resolveProxy(LOOPBACK);
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: rules, proxyBypassRules: layers.loopbackBypass ? '' : '<-loopback>' });
    // Do not trust the call: ask the session which proxy a public URL would use.
    const want = `PROXY ${rules.slice('http://'.length)}`;
    await confirmProxy(() => ses.resolveProxy(PUBLIC), want, sleepMs, { what: 'session', previous: before });
    // A dropped '<-loopback>' would show here: loopback must go to the proxy too (the egress test's allow-nolb layer expects DIRECT).
    const wantLo = layers.loopbackBypass ? 'DIRECT' : want;
    await confirmProxy(() => ses.resolveProxy(LOOPBACK), wantLo, sleepMs, { what: 'loopback', previous: beforeLo });
  }

  // Test hooks: what the plugin's proxy saw, the preconnect hints its session received, how many requests webRequest refused.
  // Main's mirror of the proxy (egresshost.ts): the counters follow the proxy process's events, which arrive a moment after the traffic.
  private proxy(id: string): RemoteProxy | undefined { return this.registry.proxyOf(id) as RemoteProxy | undefined; }
  proxyEvents(id: string) { return this.proxy(id)?.events ?? []; }
  hasProxy(id: string) { return this.proxy(id) !== undefined; }
  proxyCounts(id: string) { const p = this.proxy(id); return { denied: p?.denied() ?? 0, tunnelled: p?.tunnelled() ?? 0 }; }
  proxyPort(id: string) { return this.proxy(id)?.port ?? 0; }
  // Count proxy targets starting with `prefix` (counters, not the bounded event log). Call before open().
  watchProxy(id: string, prefix: string) { this.watches.set(id, [...(this.watches.get(id) ?? []), prefix]); this.proxy(id)?.watch(prefix); }
  proxyWatched(id: string, prefix: string) { return this.proxy(id)?.watchedCount(prefix) ?? { denied: 0, allowed: 0 }; }
  preconnectHints(id: string) { return this.preconnects.get(id) ?? []; }
  blockedCount(id: string) { return this.blocked.get(id) ?? 0; }

  pids(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [id, e] of this.entries) out.set(id, e.view.webContents.getOSProcessId());
    return out;
  }

  // Test hook: run a snippet in the plugin's main world (where eveCyno lives) from the host side.
  evalIn(id: string, code: string): Promise<unknown> {
    if (!TEST_BUILD) return Promise.reject(new Error('evalIn exists only in test builds'));
    const e = this.entries.get(id);
    if (!e) return Promise.reject(new Error(`no plugin ${id}`));
    return e.view.webContents.executeJavaScript(code);
  }

  // Test hook: the plugin page's webContents, for a measurement probe (CDP through webContents.debugger).
  pageContentsOf(id: string): Electron.WebContents {
    if (!TEST_BUILD) throw new Error('pageContentsOf exists only in test builds');
    const e = this.entries.get(id);
    if (!e) throw new Error(`no plugin ${id}`);
    return e.view.webContents;
  }

  // Test hook: what the host asks cynod to tail now (the union of what the open pages need).
  tailWant(): { lines: boolean; events: boolean } {
    if (!TEST_BUILD) throw new Error('tailWant exists only in test builds');
    return this.lease.current();
  }

  // Test hook: a synthetic input event into the plugin's main page (the path a user's click takes, with no OS input injection).
  inputIn(id: string, ev: Electron.MouseInputEvent | Electron.KeyboardInputEvent): void {
    if (!TEST_BUILD) throw new Error('inputIn exists only in test builds');
    const e = this.entries.get(id);
    if (!e) throw new Error(`no plugin ${id}`);
    e.view.webContents.sendInputEvent(ev);
  }

  // Test hook: run a snippet in the page of an open overlay.
  evalInOverlay(overlayId: number, code: string): Promise<unknown> {
    if (!TEST_BUILD) return Promise.reject(new Error('evalInOverlay exists only in test builds'));
    const rec = this.overlayPages.get(overlayId);
    if (!rec) return Promise.reject(new Error(`no overlay ${overlayId}`));
    return rec.view.webContents.executeJavaScript(code);
  }

  // Test hook: a synthetic input event into an overlay page (no OS input injection).
  inputInOverlay(overlayId: number, ev: Electron.MouseInputEvent | Electron.KeyboardInputEvent): void {
    if (!TEST_BUILD) throw new Error('inputInOverlay exists only in test builds');
    const rec = this.overlayPages.get(overlayId);
    if (!rec) throw new Error(`no overlay ${overlayId}`);
    rec.view.webContents.sendInputEvent(ev);
  }

  // Test hook: the OS process of an overlay page.
  overlayPid(overlayId: number): number | undefined {
    if (!TEST_BUILD) throw new Error('overlayPid exists only in test builds');
    return this.overlayPages.get(overlayId)?.view.webContents.getOSProcessId();
  }

  // Test hook: crash the renderer of an overlay page.
  crashOverlay(overlayId: number): Promise<'event' | 'killed'> {
    if (!TEST_BUILD) throw new Error('crashOverlay exists only in test builds');
    const wc = this.overlayPages.get(overlayId)?.view.webContents;
    return wc ? crashWith(wc) : Promise.reject(new Error('no overlay page'));
  }

  // Test hook: the plugin's main view (placement checks).
  viewOf(id: string): WebContentsView | undefined {
    if (!TEST_BUILD) throw new Error('viewOf exists only in test builds');
    return this.entries.get(id)?.view;
  }

  // Test hook: crash the renderer of a plugin's main page.
  crash(id: string): Promise<'event' | 'killed'> {
    if (!TEST_BUILD) throw new Error('crash exists only in test builds');
    const wc = this.entries.get(id)?.view.webContents;
    return wc ? crashWith(wc) : Promise.reject(new Error(`no page for ${id}`));
  }

  private create(e: Entry, state: ViewState) {
    const m = e.manifest;
    const p = this.placed.get(m.id);
    const at = p && !p.win.isDestroyed() ? p : undefined; // the wanted placement survives a crash restart and a suspension
    const target = at?.win ?? this.win;
    const view = this.openPage(m, e.granted, e.layers, target, at?.bounds ?? e.bounds, `eve-plugin://${m.id}/${m.main}${e.query ? `?${e.query}` : ''}`, { key: 'main' });
    this.parents.set(m.id, target);
    view.setVisible(!this.isHidden(m.id));
    e.view = view;
    this.entries.set(m.id, e);
    this.emitView(m.id, state);
  }

  /**
   * One page of a plugin: a hardened, sandboxed WebContentsView in `target`, loading `url`, with its own MessagePort to the host API. The
   * main page (`page.key === 'main'`) and each overlay page (`overlay:<id>`) go through here.
   *  - Main page only (keyed by plugin id): `ports`/`ready`, `contributions.connect`, `services.pageReloaded`/`providerGone`, restart on
   *    crash, the serve-budget reset, `os.resetPlugin`.
   *  - Overlay page: its own port, a transparent background; its page-change point runs `os.pageGone`, `core.forgetPage` and `gamelog.forgetPage`, and a crash
   *    closes that overlay (`OverlayManager.pageCrashed`) with no restart. With one renderer per site an overlay page shares the main
   *    page's renderer, so a renderer crash reaches both: the main page's handler resets and restarts the plugin, which closes every overlay.
   * Both: the navigation guard, the egress hardening (same partition), `input-event` gesture credits, and the host API dispatcher.
   */
  private openPage(m: Manifest, granted: Granted, layers: Layers, target: BaseWindow, bounds: Rectangle, url: string, page: PageRef): WebContentsView {
    const main = page.key === 'main';
    const pid = `${m.id}#${page.key}`;
    const view = new WebContentsView({ webPreferences: {
      partition: `persist:plugin-${m.id}`, sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, webviewTag: false, preload: path.join(__dirname, 'preload-plugin.js'), ...pageThrottling(main, this.isBuiltIn(m.id) ? m.id : undefined),
      ...(main ? textZoom.webPreferences() : {}), // the main page follows the text size (isolated zoom, born at the factor); an overlay page stays at 100 %
      additionalArguments: [`--evecyno-ns=${[...namespacesFor(granted, IMPLEMENTED, m, this.isBuiltIn(m.id), this.firstPartyExempt(m.id)), ...(isFixture(m.id) ? ['test'] : [])].join(',')}`, ...(layers.h2 ? ['--evecyno-h2'] : [])],
    } });
    if (!main) view.setBackgroundColor('#00000000'); // an overlay page is drawn over the game: transparent until the plugin paints
    target.contentView.addChildView(view);
    view.setBounds(bounds);
    const wc = view.webContents;
    if (main) textZoom.track(wc); // later size changes reach the main page; a crash restart makes a new view that is born at the factor
    let port: MessagePortMain | undefined; // this page's current channel (an overlay page's only copy; the main page's is also in this.ports)
    let storePage = 0; // this page connection's number for the plugin database's reply port (0: none yet)
    const releaseStorePage = (): void => { if (storePage !== 0) { this.store.pageGone(storePage); this.storePages.delete(storePage); storePage = 0; } };
    wc.once('destroyed', releaseStorePage);
    // No UDP unless proxied: stops WebRTC ICE/STUN/TURN from reaching arbitrary hosts outside CSP and webRequest.
    if (layers.rtcPolicy) wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev, navUrl) => { if (!allowedPluginNavigation(navUrl, m.id)) ev.preventDefault(); });
    wc.on('render-process-gone', (_ev, details) => {
      console.log('PLUGIN_GONE', m.id, main ? 'main' : 'overlay', details.reason);
      if (!main) {
        port?.close(); port = undefined;
        this.os.pageGone(pid);
        this.services.pageGone(m.id, page.key);
        this.core.forgetPage(m.id, page.key); this.gamelog.forgetPage(`${m.id}#${page.key}`); this.chat.forgetPage(`${m.id}#${page.key}`);
        this.aiPages?.forgetPage(m.id, page.key);
        if (page.overlayId !== undefined) this.os.overlays.pageCrashed(page.overlayId); // closes the overlay; no restart
        return;
      }
      const e = this.entries.get(m.id);
      if (!e || e.view !== view) return; // an old view's late crash event
      this.budgets.get(m.id)?.reset(); // the crashed page's pending responses never finish: their leases are not coming back
      this.contributions.connect(m.id, undefined);
      this.os.resetPlugin(m.id);
      this.core.forgetPage(m.id, 'main'); this.gamelog.forgetPage(`${m.id}#main`); this.chat.forgetPage(`${m.id}#main`);
      this.ai?.abortAll(m.id); // a crashed page can no longer take its events
      this.dataApi?.abortAll(m.id);
      this.ports.get(m.id)?.close();
      this.ports.delete(m.id);
      this.ready.delete(m.id);
      this.services.providerGone(m.id);
      this.emitView(m.id, 'crashed');
      if (e.restarts < 3) {
        const parent = this.parents.get(m.id) ?? this.win;
        if (!parent.isDestroyed()) { try { parent.contentView.removeChildView(view); } catch { /* already gone */ } }
        view.webContents.close(); // the crashed page's webContents is not left behind: create() makes a new one
        e.restarts++;
        this.create(e, 'restarting');
        console.log('PLUGIN_RESTARTED', m.id);
      } else { this.quietStop.add(m.id); this.registry.gone(m.id); this.quietStop.delete(m.id); } // restarts are used up: the state stays `crashed`; the next use starts it afresh
    });
    // A new main document has been committed: calls from the departed page no longer have a channel, and calls made before the new page
    // says ready wait for it instead of failing `unavailable`. Idempotent: the page-change point below repeats it.
    if (main) wc.on('did-navigate', () => {
      this.ports.get(m.id)?.close();
      this.ports.delete(m.id);
      this.ready.delete(m.id);
      this.services.pageReloaded(m.id);
    });
    // A new main document has arrived (a reload, an own-origin navigation, about:blank, a javascript: replacement; did-finish-load fires
    // for each and for none of: a navigation the will-navigate guard cancels, a download, window.stop. did-start-navigation fires
    // for those too, so it cannot be the trigger). The old page is gone: its aborted responses may never release their leases, its
    // pending service calls end now with `unavailable`, and calls wait for the new port. This runs before the new preload can say ready.
    wc.on('did-finish-load', () => {
      if (main) {
        this.ports.get(m.id)?.close(); // late messages of the departed page are not executed
        this.os.resetPlugin(m.id); // what the old page held (subscriptions, credits, overlays) is released, with no events
        this.core.forgetPage(m.id, 'main'); this.gamelog.forgetPage(`${m.id}#main`); this.chat.forgetPage(`${m.id}#main`);
        this.ai?.abortAll(m.id); // the old document's streams end with it
        this.dataApi?.abortAll(m.id);
        this.budgets.get(m.id)?.reset();
        this.ports.delete(m.id);
        this.ready.delete(m.id);
        this.services.pageReloaded(m.id);
      } else {
        port?.close(); // the same, for an overlay page: only its own subscriptions, credits-in-flight and service calls go
        this.os.pageGone(pid);
        this.services.pageGone(m.id, page.key);
        this.core.forgetPage(m.id, page.key); this.gamelog.forgetPage(`${m.id}#${page.key}`); this.chat.forgetPage(`${m.id}#${page.key}`);
        this.aiPages?.forgetPage(m.id, page.key);
      }
      releaseStorePage(); // the old document's reply port closes and its waiting database calls fail `unavailable`; a call in flight ends and its result is dropped
      storePage = ++this.storePageSeq;
      this.storePages.set(storePage, wc);
      const pageNo = storePage;
      const { port1, port2 } = new MessageChannelMain();
      port = port1;
      const rec = page.overlayId === undefined ? undefined : this.overlayPages.get(page.overlayId);
      if (rec) rec.port = port1;
      port1.on('message', msg => {
        const d = msg.data as { ready?: unknown } | null;
        // The preload says it has the port: only this page's current channel can mark it ready, once, and only with this exact message.
        if (typeof d === 'object' && d !== null && Object.keys(d).length === 1 && d.ready === true) {
          if (main && this.ports.get(m.id) === port1) this.markReady(m.id);
          return;
        }
        if (port !== port1) return; // a late message of a replaced channel
        this.idle.touch(m.id);
        void this.handle(m, granted, port1, msg.data, page, pageNo);
      });
      port1.start();
      if (main) {
        this.ports.set(m.id, port1);
        this.contributions.connect(m.id, (event, d) => { if (event === 'command') this.idle.touch(m.id); port1.postMessage({ event, data: d }); });
      }
      wc.postMessage('eve-cyno:port', null, [port2]);
    });
    // Ctrl+K in the plugin's main view is the host's chord: swallowed here, the plugin never sees it. The text size keys (Ctrl or Cmd with + - = 0) step
    // the size instead of the browser zoom. Nothing else is intercepted.
    if (main) wc.on('before-input-event', (ev, input) => {
      if (textZoom.handleKey(ev, input)) return;
      if (input.type === 'keyDown' && isHostChordKey(input)) {
        ev.preventDefault(); // a held key repeats: swallowed too, but the chord fires once
        if (!input.isAutoRepeat) for (const fn of [...this.chordListeners]) { try { fn(m.id, 'Ctrl+K'); } catch { /* a listener never breaks input */ } }
      }
    });
    // A user gesture in the plugin's own page earns the plugin one gesture credit: a mouse press or a non-repeat key press. A press in
    // the main page also earns one in the main pages' own store, the only one a `files` dialog spends (files.ts), and a move credit (windows.setBounds,
    // API 1.29.0); a press in an overlay page earns neither (OsServices.pagePress).
    const source = new GestureSource(); // one press may arrive as rawKeyDown and keyDown: one credit
    wc.on('input-event', (_ev, input) => {
      if (!source.accept(input)) return;
      this.os.pagePress(m.id, main);
    });
    if (page.overlayId !== undefined) this.overlayPages.set(page.overlayId, { plugin: m.id, view });
    void wc.loadURL(url);
    return view;
  }

  /** Opens the plugin's overlay page `entry` in an overlay window; `close()` ends the page. */
  private openOverlayPage(pluginId: string, win: OverlayWindowLike, entry: string, page: PageRef): { close(): void } {
    const e = this.entries.get(pluginId);
    if (!e || !(win instanceof ElectronOverlayWindow)) throw coded('unavailable', 'plugin is not running');
    const { width, height } = win.getBounds();
    const view = this.openPage(e.manifest, e.granted, e.layers, win.base, { x: 0, y: 0, width, height }, `eve-plugin://${pluginId}/${entry}`, page);
    win.setFill(view);
    return {
      close: () => {
        const rec = page.overlayId === undefined ? undefined : this.overlayPages.get(page.overlayId);
        if (page.overlayId !== undefined) this.overlayPages.delete(page.overlayId);
        rec?.port?.close();
        this.os.pageClosed(`${pluginId}#${page.key}`);
        this.services.pageGone(pluginId, page.key);
        this.core.forgetPage(pluginId, page.key); this.gamelog.forgetPage(`${pluginId}#${page.key}`); this.chat.forgetPage(`${pluginId}#${page.key}`);
        this.aiPages?.forgetPage(pluginId, page.key);
        if (!view.webContents.isDestroyed()) { try { win.base.contentView.removeChildView(view); } catch { /* the window is closing */ } view.webContents.close(); }
      },
    };
  }

  /** Whether the overlay page `entry` of a running plugin can be served (the same checked open the protocol handler uses). */
  private entryExists(pluginId: string, entry: string): boolean {
    const spec = this.specs.get(pluginId);
    if (!spec) return false;
    const f = openPluginFile(spec.real, `/${entry}`, spec.strict, { dev: spec.dev, ino: spec.ino, native: spec.native });
    if (!f) {
      try { // the host guard: an overlay page that is really missing on disk (a refused one is not)
        const rel = relRequestPath(`/${entry}`); // no isLoadCritical on purpose: a declared overlay entry that is not shipped is a real miss, whatever its extension
        if (rel !== null && isMissing(spec.real, rel)) this.guard.miss(pluginId, `overlay:${rel}`, rel);
      } catch { /* the guard never changes an answer */ }
      return false;
    }
    try { fs.closeSync(f.fd); } catch { /* already closed */ }
    return true;
  }

  private watch(id: string, dir: string): () => void {
    let t: NodeJS.Timeout | undefined;
    const stop = watchDir(dir, () => {
      clearTimeout(t);
      t = setTimeout(() => this.entries.get(id)?.view.webContents.reloadIgnoringCache(), 200);
    });
    return () => { clearTimeout(t); stop(); };
  }

  private async handle(m: Manifest, granted: Granted, port: MessagePortMain, data: unknown, page: PageRef, storePage?: number) {
    const msg = data as { id?: unknown; method?: unknown; params?: unknown } | null;
    // A message without a usable id cannot be answered: drop it.
    if (typeof msg !== 'object' || msg === null || typeof msg.id !== 'number' || !Number.isSafeInteger(msg.id)) return;
    const reply = await this.dispatcher.dispatch(
      { manifest: m, granted, cynod: this.cynod, page, ...(storePage !== undefined ? { storePage } : {}), emit: (event, d) => port.postMessage({ event, data: d }) },
      { id: msg.id, method: msg.method as string, params: msg.params });
    if (reply.direct === true) return; // answered over the page's reply port (hostapi/registry.ts DIRECT)
    port.postMessage(reply);
  }
}
