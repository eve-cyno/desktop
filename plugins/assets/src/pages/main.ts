// The page's wiring: boot gate, first run, store, engine, views. The missing-feature probe runs in
// front of the gate; the list and the tree sit behind the shell (src/pages/list-page.ts).
//
//   boot(host, doc, mount):
//     store.open -> characters.list() -> empty: the no-characters screen, nothing else starts
//     -> meta.first_run_done_at unset: the first-run screen (focus on Start), the engine is NOT created before Start
//        Start: one write sets first_run_done_at and hourly_days_applied (the setting as a window, settingDays), then the engine starts with no start-up spread
//               (the user asked) and the progress screen shows it; Open Assets opens the shell
//     -> set: the shell, and the engine starts with its start-up spread
//
// From the store on: the removal guard runs for the page's life and answers the engine's `characters-check`; the command `sync-now` is the
// shell's Sync now button (nothing while there is no engine).
//
// Behind the shell: the status line and the sync details dialog follow the engine's events; the shell's Sync button is Sync now; the end of a cycle is announced.
// The list page fills the shell's tab panel when a character has a completed assets snapshot (at once, or at the first swap) and adds the fallback note
// to the status line.
// The theme (src/theme.ts) is applied before the first screen: the host injects no CSS, and every `.as` root gets data-scheme as it is shown.
// `startPage` is the entry: a missing host feature (host.ts `probeFeatures`) shows the missing-features screen and starts nothing, else `boot`. `runPage` is the page script around it:
// the probes and the theme, then `startPage`. The last lines bind the real host when the module runs as the page script (a document and the host global
// exist); the tests import it on the fakes.
// Before either, the `assets.owned`, `assets.stock` and `assets.industry` services are registered: synchronously, before the first await, so a call that starts a suspended
// Assets is answered from the store before the gates, the engine, the packs or the Worker. `runPage` registers it before the probes and the theme resolve:
// a call that arrives meanwhile waits in the service (STORE_WAIT_MS) for the one store the probes allow. On the missing-features path that store never opens:
// every call is unavailable.
import { unavailableHubTablePort, type HostPort, type HubTablePort } from '../ports.js';
import { createPriceBasis } from './price-basis.js';
import { createHubPackRunner } from '../sync/hubpack-run.js';
import { outbidOn } from '../store/stations.js';
import { basisOf, basisQuery } from '../store/hub-basis.js';
import { openHubHelp, type HubHelp } from '../view/hubhelp.js';
import { api, hasHost, probeFeatures, realHost, type HostFeature } from '../host.js';
import { markRoot, startTheme } from '../theme.js';
import { withLegal } from '../view/legal.js';
import { openStore, type Store } from '../store/store.js';
import { createOwnedService } from '../service/owned.js';
import { createStockService } from '../service/stock.js';
import { createIndustryService } from '../service/industry.js';
import { Engine } from '../sync/engine.js';
import { createRemovalGuard } from '../sync/characters.js';
import type { PackIndex } from '../sync/runners.js';
import { loadStructureRows } from '../sync/structures-run.js';
import { decodeTypes, type TypesPack } from '../logic/typespack.js';
import { decodeUniverse, type Universe } from '../logic/universepack.js';
import {
  applyEvent, initFirstSync, placesProgress, setPlaces, viewOf, type FirstSyncState,
} from '../logic/firstsync.js';
import { clear, el, type DocLike } from '../view/dom.js';
import { createFirstSync, createIntro, createNoCharacters } from '../view/firstrun.js';
import { createShell } from '../view/shell.js';
import { createMissing } from '../view/missing.js';
import { cannotOpenBanner, createStatusView } from '../view/status.js';
import { openSyncDetails, type SyncDetails } from '../view/syncdetails.js';
import { openShortcuts, type Shortcuts } from '../view/shortcuts.js';
import { surfaceFeed } from './surface-feed.js';
import { retrySentence, type StatusInput } from '../logic/statusline.js';
import { LIST_TEXT, S36, S50 } from '../strings.js';
import type { ClientOptions } from './worker-client.js';
import { createWorthPage } from './worth-page.js';
import { packsLoader, type Packs } from './list-feed.js';
import { createBusinessPage, type BusinessPage } from './business-page.js';
import { createHistoryPage, type HistoryPage } from './history-page.js';
import { createStockpilesPage, type StockpilesPage } from './stockpiles-page.js';
import { createDataPage, type DataPage } from './data-page.js';
import { createWriteGate } from './write-gate.js';
import { createListPage, type ListPage } from './list-page.js';
import { SYNC_REPORT_COMMAND, openQ20 } from './q20-page.js';
import { STATUS_SETTINGS, statusFeed } from './status-feed.js';
import { CORP_ROLES_SCOPE } from '../logic/corp.js';
import { createRetention, settingDays, HOURLY_SETTING, type Retention, type RetentionOpts } from '../sync/retention-run.js';
import { retentionBannerHost } from '../view/retention-banner.js';
import { pruneBannerHost, type PruneBanner } from '../view/prune-banner.js';
import { openExportMenu, progressLine, resultLine, type ExportMenu, type ExportPick } from '../view/exportmenu.js';
import { createIconLoader, setIcons, typeIconPort } from '../view/icons.js';
import { streamCsv, type ExportJob, type ExportView } from './export.js';

/** The status line is drawn again at least this often: its price age is a text that changes with time alone. */
const STATUS_TICK_MS = 60_000;
export type Screen = 'no-characters' | 'intro' | 'first-sync' | 'shell' | 'missing';
export interface App {
  screen(): Screen;
  engine: Engine | null;
  /** Stops the engine (page unload, tests). */
  stop(): void;
}
/** Test seams of `boot`: the list client's Worker and timeouts. `store`: the store `startPage` already opens for the service (else `boot` opens it). */
export interface BootOptions {
  list?: Partial<ClientOptions>; store?: Promise<Store>;
  /** the hub table as the `Refresh` button asks for it. Default: the port that answers unavailable and never calls the host. */
  hubPort?: HubTablePort;
  /** Starts the page again (after a restore or a delete). Default: location.reload(). */
  reload?: () => void;
  /** The decoded item-data packs, shared with the `assets.stock` service so they are decoded once. Default: a new `packsLoader(host.data)`. */
  packs?: () => Promise<Packs>;
}

const REPORT_NOTE_MS = 10_000; // how long the sync-report message stays in the status line
const SYNC_NOW_COMMAND = 'sync-now'; // plugin.json contributes.commands; also the tile action

/** The item-data index the names and structures runners read, from the two decoded packs. */
export function packIndexOf(types: TypesPack, universe: Universe): PackIndex {
  return {
    shipOrContainer: types.shipOrContainerIds(),
    npcStations: types.stationIds(),
    systems: new Set(universe.systemIds()),
    typeNameOf: (id) => types.typeName(id),
  };
}

/** `deps.pack` of the engine: decodes `sde.types` and `sde.universe` once; a failure is not cached, so the next run asks again. */
export function packLoader(data: HostPort['data']): () => Promise<PackIndex> {
  let memo: Promise<PackIndex> | null = null;
  return () => {
    memo ??= Promise.all([data.getPack({ id: 'sde.types' }), data.getPack({ id: 'sde.universe' })])
      .then(([t, u]) => packIndexOf(decodeTypes(t.bytes, t.version), decodeUniverse(u.bytes, u.version)));
    memo.catch(() => { memo = null; });
    return memo;
  };
}

const FIRST_RUN_SQL = "SELECT value FROM meta WHERE key = 'first_run_done_at'";
const ROOTS_OF_SQL = "SELECT root_id, root_type, COUNT(*) FROM asset WHERE holder_kind = 'char' AND owner_char_id = ?1 AND root_type IN ('item','other') GROUP BY root_id, root_type";

const PRICES_JOB = { ownerCharId: 0, kind: 'prices', subjectId: 0 } as const;

export async function boot(host: HostPort, doc: DocLike & { addEventListener?(t: string, f: (e: any) => void): void }, mount: any, opts: BootOptions = {}): Promise<App> {
  const store = await (opts.store ?? openStore(host.db));
  const chars = await host.characters.list();
  // The sync measuring report: the command `sync-report` saves the summary; `say` is the status line of the shell, set once the shell is open.
  const q20 = await openQ20(host, store);
  let say: (m: string | object | null, ms?: number) => void = () => {};
  let screen: Screen = 'no-characters';
  let engine: Engine | null = null;
  let userSync = false;
  /** Sync now: the shell's button and the command `sync-now` (the tile action). Before Start there is no engine and nothing happens (no implied Start). */
  const syncNow = (): void => {
    if (engine === null) return;
    userSync = true;
    void engine.syncNow();
  };
  host.commands?.onCommand((c) => {
    if (c.id === SYNC_NOW_COMMAND) syncNow();
    else if (c.id === SYNC_REPORT_COMMAND) q20.requestReport((m, ms) => say(m, ms));
  });
  const disposers: Array<() => void> = [];
  if (doc.addEventListener) disposers.push(q20.watchGestures(doc as any));
  // The removal guard is the only delete before the host's per-character delete hook. A hidden character is dropped from the engine (a tick re-reads the list) and the
  // sync summary; the list page and the business tabs show only the characters the host lists, and read again here. The sync summary is a local table: it is
  // purged here, in the guard's path. An open Export menu is closed: it holds the view it was opened on (its lines, its counts), which may hold the hidden
  // character; a menu opened again asks for the view anew.
  let listPage: ListPage | null = null;
  let businessPage: BusinessPage | null = null;
  let historyPage: HistoryPage | null = null;
  let stockpilesPage: StockpilesPage | null = null;
  let worthPage: import('./worth-page.js').WorthPage | null = null;
  let closeExportMenu = (): void => {};
  /** A dialog of the Stockpiles page or of a business tab's filter is open: the shell's keys and the other dialogs wait. */
  const pageDialogOpen = (): boolean => stockpilesPage?.isDialogOpen() === true || businessPage?.isDialogOpen() === true || worthPage?.isDialogOpen() === true;
  const guard = createRemovalGuard({
    characters: host.characters, store, clock: host.clock, extraOwners: () => q20.collector.ownerIds(),
    // the menu closes last: a throw in its close (a focus) must not skip the drops before it
    onHide: (ids) => { q20.drop(ids); void engine?.tick(); void listPage?.refreshHolders().catch(() => undefined); businessPage?.refresh(); historyPage?.refresh(); stockpilesPage?.refresh(); closeExportMenu(); },
    onDelete: (ids) => q20.drop(ids),
  });
  disposers.push(() => guard.stop());
  void guard.start().catch(() => undefined);
  const show = (root: any, s: Screen): void => { clear(mount); markRoot(doc, root); mount.appendChild(withLegal(doc, root)); screen = s; };
  const app: App = {
    screen: () => screen,
    get engine() { return engine; },
    stop() { for (const d of disposers.splice(0)) d(); engine?.stop(); },
  };

  /** The tile and the status item get their state (an empty tile summary before any swap) when the plugin starts, not only once Start opens the first sync. */
  let idleSurfaces: ReturnType<typeof surfaceFeed> | null = null; // start() goes on with this feed, so the one-push-a-second rule holds across the two
  const pushIdleSurfaces = (): void => {
    const idle = { snapshot: () => ({ firstRunDone: false, syncPaused: false, pluginPausedUntil: 0, guardUntil: 0, running: 0, cycle: null }) } as unknown as Engine;
    const surfaces = (idleSurfaces = surfaceFeed(host, store));
    disposers.push(surfaces.stop);
    void statusFeed(host, store, idle).input().then((input) => surfaces.update(input)).catch(() => undefined);
  };

  if (chars.length === 0) {
    pushIdleSurfaces();
    show(createNoCharacters(doc).root, 'no-characters');
    return app;
  }

  /** the corporation jobs exist only while the plugin holds the roles scope as granted; a host without the `permissions` namespace never does. */
  const corporationScopesGranted = async (): Promise<boolean> => {
    try {
      return host.permissions ? ((await host.permissions.get()).granted.esi ?? []).includes(CORP_ROLES_SCOPE) : false;
    } catch { return false; }
  };
  // One decoded item-data index for the engine and the places line of the progress screen (a loader per places event read and decoded both packs again each time).
  const enginePack = packLoader(host.data);
  const makeEngine = (): Engine => {
    const eng = new Engine({
      store, esi: host.esi, characters: host.characters, settings: host.settings, clock: host.clock, rand: host.rand, pack: enginePack,
      corporations: corporationScopesGranted,
    });
    disposers.push(q20.attach(eng.events));
    // A call answered not_found, or a similar sign that a character left: compare with the host's list now (the timer would do it within 10 minutes).
    disposers.push(eng.events.on((e) => { if (e.type === 'characters-check') void guard.check().catch(() => undefined); }));
    // Value-point retention follows the engine's events from before the engine starts, so an asset run in flight when the shell
    // opens (the first run opens it while the engine runs) defers the daily thinning. The shell starts it and gives it the retention banner.
    retention = createRetention({ store, settings: host.settings, clock: host.clock, events: eng.events, onAsk: (d) => askRetention(d) });
    disposers.push(() => retention?.stop());
    return eng;
  };
  let retention: Retention | null = null;
  let askRetention: RetentionOpts['onAsk'] = () => {};

  /** Stops the tile and status item feed of the first-sync screen (the shell builds its own). */
  let stopFirstSurfaces: () => void = () => {};

  function openShell(): void {
    stopFirstSurfaces();
    const eng = engine!;
    let details: SyncDetails | null = null;
    let keys: Shortcuts | null = null;
    let list: ListPage | null = null;
    let data: DataPage | null = null;
    let exportMenu: ExportMenu | null = null;
    const shell = createShell(doc, {
      clock: host.clock,
      onSync: syncNow,
      onExport: () => toggleExport(),
      onTab: (t) => list?.showTab(t),
      onMore: (item) => { if (item === 'columns') list?.openColumns(); else if (item === 'shortcuts') openKeys(); else if (item === 'data') openData(); },
      onSearchChange: () => list?.searchChanged(),
      onScope: () => list?.openScope(),
      onEscape: (t) => {
        if (t === 'dialog') { if (exportMenu?.isOpen) exportMenu.close(); else if (keys?.isOpen) keys.close(); else if (details?.isOpen) details.close(); else if (data?.isOpen) data.escape(); else if (stockpilesPage?.closeDialog()) { /* closed */ } else if (businessPage?.closeDialog()) { /* closed */ } else list?.closeDialog(); }
        else if (t === 'detail') list?.closeDetail();
        else list?.focusGrid();
      },
      state: () => ({ dialogOpen: exportMenu?.isOpen === true || keys?.isOpen === true || details?.isOpen === true || data?.isOpen === true || list?.state().dialogOpen === true || pageDialogOpen(), detailOpen: list?.state().detailOpen === true, exportOpen: exportMenu?.isOpen === true }),
    });
    show(shell.root, 'shell');
    doc.addEventListener ? shell.bindKeys(doc as any) : undefined;

    // `?` and More > Keyboard shortcuts; one dialog or menu at a time (a second press does nothing)
    const openKeys = (): void => {
      if (keys?.isOpen || details?.isOpen || data?.isOpen || exportMenu?.isOpen || list?.state().dialogOpen === true || pageDialogOpen()) return;
      keys = openShortcuts(doc, { host: shell.root, before: shell.announcer.region, onClose: () => { keys = null; } });
    };
    // The page writers' gate: the shell's pages write through it, the deletes of Data and backup close it. Sync writes through `store` itself.
    const writes = createWriteGate();
    const pageHost = writes.host(host);
    const pageStore = writes.store(store);
    // More > Data and backup… and the storage banner button. Restore and Delete everything stop sync for good; the page then starts again.
    data = createDataPage({
      host, store, doc, root: shell.root, before: shell.announcer.region,
      stopSync: () => {
        eng.stop();
        retention?.stop();
        // A run that ends after stop() sends no run-end (Engine.finish), so it queues no summary save; the saves of the run-ends sent before stop() may still be
        // on the summary save chain: flush once the engine is idle, so no run's write is in flight and none of those saves is missed.
        return Promise.all([eng.idle(), retention?.idle()]).then(() => q20.flush());
      },
      reload: opts.reload ?? (() => { (globalThis as { location?: { reload(): void } }).location?.reload(); }),
      writes,
    });
    const openData = (): void => {
      if (keys?.isOpen || details?.isOpen || exportMenu?.isOpen || list?.state().dialogOpen === true || pageDialogOpen()) return;
      void data?.open();
    };
    const openDetails = (): void => {
      if (details?.isOpen || !last || exportMenu?.isOpen || keys?.isOpen || data?.isOpen || list?.state().dialogOpen === true || pageDialogOpen()) return;
      details = openSyncDetails(doc, {
        host: shell.root, before: shell.announcer.region, input: last,
        onTryAgain: (job) => { void eng.tryAgain(job ?? PRICES_JOB); },
        onSyncNow: syncNow,
        onClose: () => { details = null; },
      });
    };
    // The status view draws the lines; the list page adds its note (the fallback text) under them.
    // A scope that fell back to All adds its line under the first one until the user sets a scope.
    let note: string | null = null, lines: Parameters<typeof shell.setStatus>[0] = [];
    let scopeNote: string | null = null;
    let reportNote: string | object | null = null, reportTimer: unknown = null;
    // the export's line (progress with Cancel, then the result) stays after the others until the next export or menu
    let exportLine: object | null = null, exportTimer: unknown = null;
    /** A result that only reports (saved, cancelled, copied) leaves after a few seconds (`ms`) and floats over the status block (`data-x`; CSS position: absolute) so it does not move the layout; below 900 px it sits in its own row instead. The progress line and a failure (`ms` null) stay, in the flow of the block. */
    const setExportLine = (node: any, ms: number | null): void => {
      if (exportTimer !== null) host.clock.clearTimeout(exportTimer);
      exportTimer = null;
      if (ms !== null) node.setAttribute('data-x', 'overlay');
      exportLine = node;
      if (ms !== null) exportTimer = host.clock.setTimeout(() => { exportTimer = null; if (dead) return; if (exportLine === node) { exportLine = null; paintStatus(); } }, ms);
    };
    /** A result line that only reports (the overlay) belongs to the tab it was made on: a tab change removes it. The progress line and a failure stay. */
    const dropOverlay = (): void => {
      if (exportLine === null || (exportLine as { getAttribute?(n: string): string | null }).getAttribute?.('data-x') !== 'overlay') return;
      if (exportTimer !== null) host.clock.clearTimeout(exportTimer);
      exportTimer = null; exportLine = null; paintStatus();
    };
    const lineMs = (kind: string): number | null => (kind === 'failed' ? null : kind === 'too-many' ? 8_000 : 5_000);
    const paintStatus = (): void => shell.setStatus([
      ...lines.slice(0, 1), ...(scopeNote === null ? [] : [scopeNote]), ...lines.slice(1), ...(note === null ? [] : [note]), ...(reportNote === null ? [] : [reportNote]), ...(exportLine === null ? [] : [exportLine]),
    ]);
    say = (m, ms = REPORT_NOTE_MS) => {
      if (reportTimer !== null) host.clock.clearTimeout(reportTimer);
      reportNote = m;
      reportTimer = m === null ? null : host.clock.setTimeout(() => { reportTimer = null; reportNote = null; paintStatus(); }, ms);
      paintStatus();
    };
    disposers.push(() => { say = () => {}; if (reportTimer !== null) host.clock.clearTimeout(reportTimer); });
    // the price basis, shared by the Worth header, the Items toolbar and the hub line. The hub pack runner asks the host's `market.hubs` pack
    // under the lazy rule (a hub basis is picked or outbid marks are on); a host without the pack gets the port that answers unavailable and is never called.
    let basisCtl: ReturnType<typeof createPriceBasis>;
    const hubPort = opts.hubPort ?? host.hubTable ?? unavailableHubTablePort;
    const hubRunner = createHubPackRunner({
      port: hubPort, store: pageStore, clock: host.clock,
      wanted: async () => basisOf((await pageStore.all(basisQuery)).rows).basis !== 'esi_average' || await outbidOn(pageStore),
      // a held version or a failure only reads the basis state again; the Worker prices again only for a new table
      onChanged: async (tableChanged) => { await basisCtl.load(); if (tableChanged) await list?.refreshPrices(); },
      // `loading` shows only while the hub has no table: the line is redrawn then, with no store or `packVersion` read
      onBusy: () => { const s = basisCtl.state(); if (s.basis !== 'esi_average' && s.ages[s.hub] === null) basisCtl.notify(); },
    });
    disposers.push(hubRunner.stop);
    basisCtl = createPriceBasis({
      store: pageStore, onChanged: async () => { await list?.refreshPrices(); },
      refresh: () => hubRunner.refresh(), loading: () => hubRunner.busy(), ...(hubPort.retryAt ? { retryAt: () => hubPort.retryAt!() } : {}),
    });
    let help: HubHelp | null = null;
    /** The link `About these prices` as drawn now (the status area is drawn again now and then). */
    const aboutLink = (): any => {
      const find = (n: any): any => { for (const c of n.childNodes ?? []) { if (c.nodeType !== 1) continue; if (c.getAttribute?.('class') === 'as-link' && c.textContent === S50.about) return c; const r = find(c); if (r) return r; } return null; };
      return find(shell.status);
    };
    const view = createStatusView(doc, { setBanner: shell.setBanner, announcer: shell.announcer, setStatus: (l) => { lines = l; paintStatus(); } }, {
      onDetails: openDetails, onPricesNow: () => { void eng.tryAgain(PRICES_JOB); }, onDataBackup: openData,
      onTryAgain: (job) => { void eng.tryAgain(job); }, // the entry of a job stopped for this session
      onHubRefresh: () => { void basisCtl.refresh().catch(() => undefined); },
      onAbout: (link) => {
        if (help?.isOpen) { help.close(false); return; }
        help = openHubHelp(doc, { host: shell.root, before: shell.announcer.region, anchor: link, link: aboutLink, onClose: () => { help = null; } });
      },
    });
    disposers.push(() => help?.close(false));
    // The Worth tab: the list page hands it the Worker's client and the holders, and tells it when a tab opens or the data changed.
    const worth = createWorthPage({ host: pageHost, store: pageStore, doc, shell, events: eng.events, feed: () => list?.worthFeed() ?? null, onCustomPrices: () => list?.openCustomPrices(), basis: basisCtl });
    disposers.push(worth.stop);
    worthPage = worth;
    // The Orders and Jobs tabs: the page owns the tabs its factories name and hides itself on any other.
    const packs = opts.packs ?? packsLoader(host.data);
    const business = createBusinessPage({ onOutbidChanged: () => { void hubRunner.evaluate(); }, host: pageHost, store: pageStore, doc, shell, events: eng.events, packs, nudge: (kind, owner, subject) => eng.nudge(kind, owner, subject), bookStop: () => (eng.snapshot().stopped ?? []).some((s) => s.job.kind === 'station_book' && s.by === 'store') ? 'store' : null, onDetails: () => openDetails(), onSyncNow: syncNow, scope: { members: (v) => list?.scope.members(v) ?? null, corp: (v) => list?.scope.corp(v) ?? null } });
    disposers.push(business.stop);
    businessPage = business;
    list = createListPage({
      host: pageHost, store: pageStore, doc, shell, events: eng.events, packs, basis: basisCtl, ...(opts.list ? { client: opts.list } : {}), setNote: (t) => { note = t; paintStatus(); }, scopeNote: (t) => { scopeNote = t; paintStatus(); }, tryAgainPlace: (id) => eng.tryAgainPlace(id), settle: () => eng.idle(),
      addToStockpile: (type, returnFocus) => stockpilesPage?.addToStockpile(type, returnFocus),
      // Ctrl+C in the Items grid: the same overlay line as the CSV `Saved` (while an export runs its progress stays and the copy is announced instead)
      copyLine: (line) => {
        // the tab may have changed before the rows arrived: the line is drawn only on the Items tab, else announced
        if (exportJob !== null || (shell.activeTab !== 'items' && shell.activeTab !== 'tree')) { shell.announcer.polite(line.kind === 'copied' ? LIST_TEXT.copied(line.rows) : LIST_TEXT.tooManyToCopy); return; }
        setExportLine(resultLine(doc, line), lineMs(line.kind)); paintStatus();
      },
      tabShown: (t) => { dropOverlay(); help?.close(false); basisCtl.leave(); shell.announcer.polite(''); /* the left tab's text does not stay in the live region */ if (t === 'worth') worth.show(); else worth.hide(); if (t === 'history') historyPage?.show(); else historyPage?.hide(); business.show(t); showStockpiles(t === 'stockpiles'); }, dataChanged: () => { worth.dataChanged(); business.dataChanged(); historyPage?.refresh(); },
    });
    listPage = list;
    // The History tab: reads the store for the tab's scope; the list page owns the scope controller.
    const history = createHistoryPage({ store: pageStore, bus: eng.events, shell, doc, scope: list.scope, characters: host.characters, settings: host.settings, clock: host.clock });
    disposers.push(history.stop);
    historyPage = history;
    // The Stockpiles tab: the scope button is hidden there, the stockpile's own Characters field decides. `exportNow` is the
    // in-pane Export CSV: the same export as Export > This view.
    // The line the Stockpiles page said last: its clear (null) removes the status line only while that line is still the one shown (a later sync report stays).
    let stockNote: string | object | null = null;
    const stockpiles = createStockpilesPage({
      store: pageStore, bus: eng.events, shell, doc, characters: host.characters, clock: host.clock, packs: () => packs().catch(() => null),
      say: (line, ms) => { if (line === null) { if (stockNote !== null && reportNote === stockNote) say(null); stockNote = null; } else { stockNote = line; say(line, ms); } }, exportCsv: () => { const ev = exportJob === null ? stockpilesPage?.exportView() : null; if (ev?.canView === true) pickExport(ev, 'view'); },
    });
    disposers.push(stockpiles.stop);
    stockpilesPage = stockpiles;
    const showStockpiles = (on: boolean): void => {
      // the button keeps its slot (visibility:hidden also takes it out of the tab order and the accessibility tree), so the search box does not jump
      if (on) { shell.scopeBtn.setAttribute('style', 'visibility:hidden'); stockpiles.show(); }
      else { shell.scopeBtn.removeAttribute('style'); stockpiles.hide(); }
    };

    // Export (Ctrl+E and the Export button): the menu of the tab that is shown; one export at a time. The file name's date is in the time basis, read
    // from a copy kept here: beginSave must run in the click (the user gesture), before any await.
    let basis: 'local' | 'utc' = 'local';
    const readBasis = (): void => { void host.settings.get().then((s) => { basis = s.timeBasis === 'utc' ? 'utc' : 'local'; }).catch(() => undefined); };
    readBasis();
    host.settings.onChanged((c) => { if (c.key === 'timeBasis') readBasis(); });
    let exportJob: ExportJob | null = null;
    const exportViewOf = (): ExportView | null => {
      const t = shell.activeTab;
      return t === 'items' || t === 'tree' ? (list?.exportView() ?? null) : t === 'stockpiles' ? (stockpiles.exportView() ?? null) : (business.exportView() ?? null);
    };
    const toggleExport = (): void => {
      if (exportMenu?.isOpen) { exportMenu.close(); return; }
      if (shell.menu !== null) return; // the More menu is open: no second menu over it
      if (keys?.isOpen || details?.isOpen || data?.isOpen || list?.state().dialogOpen === true || pageDialogOpen()) return;
      const ev = exportJob === null ? exportViewOf() : null;
      exportMenu = openExportMenu(doc, {
        host: shell.root, before: shell.announcer.region, button: shell.exportBtn,
        canView: ev?.canView === true, selected: ev?.selected ?? 0,
        onPick: (p) => { if (ev) pickExport(ev, p); },
        onClose: () => { exportMenu = null; },
      });
    };
    const pickExport = (ev: ExportView, p: ExportPick): void => {
      if (p === 'copy') {
        // the copy's line (1.4) is the export line; while an export runs its progress line stays and the copy is announced instead
        ev.copy((line) => {
          if (exportJob !== null) { shell.announcer.polite(line.kind === 'copied' ? LIST_TEXT.copied(line.rows) : LIST_TEXT.tooManyToCopy); return; }
          setExportLine(resultLine(doc, line), lineMs(line.kind));
          paintStatus();
        });
        shell.exportBtn.focus();
        return;
      }
      const source = ev.source(p === 'selected');
      const progress = progressLine(doc, 0, source.count, () => job.cancel());
      const job = streamCsv({
        files: host.files, source, now: host.clock.now(), basis, timeZone: host.clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        onProgress: (n, m) => progress.update(n, m),
      });
      exportJob = job;
      stockpiles.setExporting(true);
      setExportLine(progress.line, null);
      paintStatus();
      progress.cancel.focus();
      void job.done.then((r) => {
        if (dead) return;
        exportJob = null;
        stockpiles.setExporting(false);
        const hadFocus = (doc as { activeElement?: unknown }).activeElement === progress.cancel;
        setExportLine(resultLine(doc, r), lineMs(r.kind));
        paintStatus();
        if (hadFocus) shell.exportBtn.focus();
      });
    };
    closeExportMenu = () => exportMenu?.close();
    disposers.push(() => { closeExportMenu = () => {}; exportMenu?.close(false); exportJob?.cancel(); if (exportTimer !== null) host.clock.clearTimeout(exportTimer); });
    disposers.push(() => { listPage = null; list?.stop(); });
    const feed = statusFeed(host, store, eng, (now) => basisCtl.line(now));
    // the tile and the status item follow the same input, at most once a minute or when the state changes
    const surfaces = surfaceFeed(host, store);
    disposers.push(surfaces.stop);
    let last: StatusInput | null = null;
    let busy = false, dirty = false, dead = false;
    let pauseTimer: unknown = null;
    const refresh = async (): Promise<void> => {
      if (busy) { dirty = true; return; }
      busy = true;
      try {
        do {
          dirty = false;
          const input = await feed.input();
          if (dead) return;
          last = input;
          view.update(input);
          details?.update(input);
          void surfaces.update(input).catch(() => undefined);
          // the pause line is redrawn when the ESI pause ends
          if (pauseTimer !== null) { host.clock.clearTimeout(pauseTimer); pauseTimer = null; }
          const left = (input.pausedUntil ?? 0) - input.now;
          if (left > 0) pauseTimer = host.clock.setTimeout(() => { pauseTimer = null; void refresh(); }, left + 50);
        } while (dirty);
      } catch { /* the status line stays as it was; the next event redraws it */ } finally { busy = false; }
    };
    // a new basis, hub or table, or a refusal, redraws the hub line
    disposers.push(basisCtl.subscribe(() => { void refresh(); void hubRunner.evaluate(); }));
    void basisCtl.load().then(() => { void hubRunner.evaluate(); return refresh(); }).catch(() => undefined);
    disposers.push(eng.events.on((e) => {
      if (e.type === 'cycle-end') {
        shell.announcer.polite(S36.finished(e.updated));
        userSync = false;
      }
      feed.onEvent(e, userSync);
      void refresh();
    }));
    host.settings.onChanged((c) => { if (STATUS_SETTINGS.includes(c.key)) void refresh(); });
    // The status line changes with time alone: the price age (`fetched 2 min ago`, which the Worth legend shows from the same clock) moves every minute; the database usage is read again every 10 minutes by the feed
    let tick: unknown = null;
    const arm = (): void => {
      tick = host.clock.setTimeout(() => { tick = null; void refresh().then(() => { if (!dead) arm(); }); }, STATUS_TICK_MS);
    };
    arm();
    disposers.push(() => { if (tick !== null) host.clock.clearTimeout(tick); if (pauseTimer !== null) host.clock.clearTimeout(pauseTimer); });
    disposers.push(() => { dead = true; details?.close(); keys?.close(); data?.close(); });
    // Value-point retention: the daily thinning with the applied window (a page timer that waits for asset runs), and the retention banner when
    // the setting was lowered over hourly points. Its banner sits after the status line; the outcome of Thin now goes to the status line.
    askRetention = retentionBannerHost(doc, shell, () => retention, (line) => say(line));
    void retention?.start();
    // the prune question at 80 % of the quota, checked at start, after each swap and every 10 minutes; it replaces the near-full text.
    const prune: PruneBanner = pruneBannerHost(doc, shell, { store, db: host.db, clock: host.clock, settings: host.settings, say: (line) => say(line), pruned: () => business.refresh() });
    disposers.push(prune.stop);
    disposers.push(eng.events.on((e) => { if (e.type === 'swap') void prune.check(); }));
    void prune.check();
    void refresh();
    void list.start();
  }

  const done = (await store.all({ name: 'meta.firstRun', sql: FIRST_RUN_SQL, params: [] })).rows.length > 0;
  if (done) {
    engine = makeEngine();
    openShell();
    await engine.start();
    return app;
  }

  // ---- first run: before Start only the store is read (the idle tile and status feed; no ESI call)
  pushIdleSurfaces();
  const names = new Map(chars.map((c) => [c.id, c.name]));
  const intro = createIntro(doc, { names: chars.map((c) => c.name), onStart: () => { void start(); } });
  show(intro.root, 'intro');
  intro.focusStart();
  let started = false;

  async function start(): Promise<void> {
    if (started) return;
    started = true;
    const now = host.clock.now();
    const hourly = settingDays((await host.settings.get())[HOURLY_SETTING]);
    await store.write('meta.start', [
      { sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_run_done_at', ?1)", params: [String(now)] },
      { sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', ?1)", params: [String(hourly)] },
    ]);
    let model: FirstSyncState = initFirstSync(chars.map((c) => c.id));
    const ui = createFirstSync(doc, { clock: host.clock, onOpen: () => openShell(), onRetry: (id) => { void engine?.tryAgain({ ownerCharId: id, kind: 'assets', subjectId: id }); } });
    // The retry time of a failed first run, from the same rows as the status line (the progress screen names it); null until a row is failing.
    let retryAt: string | null = null;
    const draw = (): void => { if (screen === 'first-sync') ui.render(viewOf(model), names, retryAt); };
    show(ui.root, 'first-sync');
    draw();
    engine = makeEngine();
    // The Home tile and the status item follow the sync from the first run on, not only once the shell is open
    {
      const feed = statusFeed(host, store, engine), surfaces = idleSurfaces ?? surfaceFeed(host, store);
      let busy = false, dirty = false, dead = false;
      const push = async (): Promise<void> => {
        if (busy) { dirty = true; return; }
        busy = true;
        try { do { dirty = false; const input = await feed.input(); if (dead) return; const at = retrySentence(input); if (at !== retryAt) { retryAt = at; draw(); } await surfaces.update(input); } while (dirty); } catch { /* the next event pushes again */ } finally { busy = false; }
      };
      // One push a second at most: the surfaces also push on a state change and each minute
      let timer: unknown = null;
      const off = engine.events.on((e) => {
        feed.onEvent(e, false);
        if (timer === null) timer = host.clock.setTimeout(() => { timer = null; void push(); }, 1000);
      });
      stopFirstSurfaces = () => { dead = true; off(); if (timer !== null) host.clock.clearTimeout(timer); surfaces.stop(); };
      disposers.push(() => stopFirstSurfaces());
      void push();
    }
    let places: Promise<void> = Promise.resolve();
    const refreshPlaces = (): void => {
      places = places.then(async () => {
        const pack = await enginePack();
        const rows = await loadStructureRows(store);
        for (const c of chars) {
          const r = await store.all({ name: 'firstsync.roots', sql: ROOTS_OF_SQL, params: [c.id] });
          const roots = r.rows.map((x) => ({ rootId: Number(x[0]), rootType: String(x[1]), items: Number(x[2]) }));
          model = setPlaces(model, c.id, placesProgress({ roots, npcStations: pack.npcStations, systems: pack.systems, rows: rows.filter((x) => x.ownerCharId === c.id) }));
        }
        draw();
      }).catch(() => { /* the Places line stays as it was */ });
    };
    disposers.push(engine.events.on((e) => {
      model = applyEvent(model, e, host.clock.now());
      draw();
      if (e.type === 'swap' || e.type === 'places' || (e.type === 'run-end' && e.job.kind === 'structures')) refreshPlaces();
    }));
    await engine.start({ spread: false });
  }
  return app;
}

/** What `startPage` needs. `owned` is the service's seam (tests): its consumer allowlist (default ALLOWED_CONSUMERS of service/accept.ts) and its log line sink. */
export interface PageEnv {
  host: HostPort; missing: readonly HostFeature[]; doc: DocLike & { addEventListener?(t: string, f: (e: any) => void): void }; mount: any;
  owned?: { allowed?: readonly string[]; log?: (line: string) => void };
  /**
   * The store `runPage` already opens and has registered the service on (null when the probes found a feature missing). Given, `startPage` neither opens
   * a store nor registers the service again.
   */
  store?: Promise<Store | null>;
  /** The packs loader `runPage` registered the services with; `startPage` hands it on to `boot`. Default: a new one. */
  packs?: () => Promise<Packs>;
}

/**
 * Creates the `assets.owned`, `assets.stock` and `assets.industry` services over `storeReady` and hands them to the host (when the host offers services).
 * Synchronous. `assets.stock` reads the item-data packs through `packs`, the loader the page uses too, so they are fetched and decoded once;
 * `assets.industry` reads only the blueprint type ids (category 9) from them, for the asset fallback of blueprints, listed once per decoded pack.
 */
function registerServices(env: Pick<PageEnv, 'host' | 'owned'>, storeReady: Promise<Store | null>, packs: () => Promise<Packs>): void {
  const { host } = env;
  if (!host.services) return;
  const deps = { storeReady, characters: host.characters, settings: host.settings, clock: host.clock, ...(host.permissions ? { permissions: host.permissions } : {}), ...env.owned };
  createOwnedService(deps).register(host.services);
  createStockService({ ...deps, packs }).register(host.services);
  let listed: { types: Packs['types']; ids: number[] } | null = null;
  const blueprintTypes = (): Promise<number[] | null> => Promise.resolve().then(() => packs()).then((p) => {
    if (listed?.types !== p.types) listed = { types: p.types, ids: p.types.typeIds().filter((t) => p.types.type(t)?.category === BLUEPRINT_CATEGORY) };
    return listed.ids;
  }, () => null);
  createIndustryService({ ...deps, blueprintTypes }).register(host.services);
}

/** The SDE category of blueprints (the blueprint fallback of `assets.industry` reads asset rows of these types). */
const BLUEPRINT_CATEGORY = 9;

/** The "cannot open" page: the database does not open, so the page is the banner alone and nothing syncs. */
function cannotOpen(env: PageEnv): App {
  clear(env.mount);
  const page = el(env.doc, 'div', { class: 'as' }, [cannotOpenBanner(env.doc)]);
  markRoot(env.doc, page);
  env.mount.appendChild(withLegal(env.doc, page));
  return { screen: () => 'missing', engine: null, stop() {} };
}

/** The page entry: the `assets.owned`, `assets.stock` and `assets.industry` services first (unless `env.store` says they are), then the missing-features screen for the first missing host feature (nothing else starts), else `boot`. */
export async function startPage(env: PageEnv): Promise<App> {
  const feature = env.missing[0];
  // assets.owned: registered before anything else and before any await; the handlers wait for this store (null on the missing-features path).
  const store = env.store ?? (feature === undefined ? openStore(env.host.db) : Promise.resolve(null));
  const packs = env.packs ?? packsLoader(env.host.data);
  if (env.store === undefined) registerServices(env, store, packs);
  if (feature === undefined) {
    let opened: Store | null;
    try { opened = await store; } catch { return cannotOpen(env); }
    if (opened === null) return cannotOpen(env);
    return boot(env.host, env.doc, env.mount, { store: Promise.resolve(opened), packs });
  }
  clear(env.mount);
  const missing = createMissing(env.doc, feature).root;
  markRoot(env.doc, missing);
  env.mount.appendChild(withLegal(env.doc, missing));
  return { screen: () => 'missing', engine: null, stop() {} };
}

/** What the page script needs: `startPage`'s host, document and mount, plus the feature probes (host.ts `probeFeatures`) and the theme start (theme.ts). */
export interface ScriptEnv extends Omit<PageEnv, 'missing' | 'store' | 'packs'> {
  probe(): Promise<readonly HostFeature[]>;
  theme(): Promise<void>;
}

/**
 * The page script: the service is registered first, synchronously, on one store promise that opens when the probes find
 * nothing missing (null on the missing-features path); then the probes start, the theme is applied before the first screen, and `startPage` runs on that same store.
 */
export async function runPage(env: ScriptEnv): Promise<App> {
  const missing = Promise.resolve().then(() => env.probe());
  const store = missing.then((m) => (m.length > 0 ? null : openStore(env.host.db)));
  const packs = packsLoader(env.host.data);
  registerServices(env, store, packs);
  await env.theme(); // the host injects no CSS: the tokens are set before the first screen is built
  return startPage({ host: env.host, missing: await missing, doc: env.doc, mount: env.mount, store, packs, ...(env.owned ? { owned: env.owned } : {}) });
}

// Runs as the page script of the host (static/main.html loads pages/main.js). Tests have no `document`, so importing this module starts nothing.
if (typeof document !== 'undefined' && hasHost()) {
  const mount = document.getElementById('app');
  if (mount) {
    // Item pictures: the host's `images.typeIcon` (API 1.34). A host without it gives a disabled loader: the tables draw no slot.
    const icons = createIconLoader(typeIconPort(api()));
    setIcons(icons);
    addEventListener('pagehide', () => icons.dispose());
    void runPage({ host: realHost(), probe: () => probeFeatures(), theme: () => startTheme(api(), document), doc: document as unknown as DocLike, mount })
      .then((app) => { addEventListener('pagehide', () => app.stop()); });
  }
}
