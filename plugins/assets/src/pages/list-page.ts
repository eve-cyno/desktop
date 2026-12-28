// The list screens behind the shell: the Items grid with its count line, search, details and column chooser, and the Tree tab. They mount into
// the shell's tab panel once a character has a completed assets snapshot, and the page then keeps them current from the engine's events.
//
//   start()    mounts at once when a snapshot exists, else on the first `swap` of an assets run
//   mount      packs -> client (init, holders, places, prices) -> first query -> ListLoader.loadAll; the grid shows rows when the Worker answers `result`
//   result     count line, selection cleared (a new result is a new list), window asked by the grid; the empty state when it has no rows
//   events     swap: holders refreshed (a new holder loads whole, a known one the loader reloads); asset_names ok: that holder reloads; prices, structures: resent
//   reset      the Worker was lost after it was ready (ListClient.onReset): the loader forgets what it sent, the query and the rows go again
// Markup of the screens is in src/view; this file only connects them. Copy is in list-copy.ts, the place-name dialog in list-places.ts, the texts in strings.ts.
//
// The details panel is kept by (holder, itemId), not by row index: a swap moves the rows, so after a reload the panel asks for its item again and closes, with an
// announcement, when the item is gone. An error from the Worker turns the list into the error block only when a load or the query failed (gen 0 `bad_message` is a
// state message that was refused: the lists stay as they are).
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { EventBus } from '../sync/events.js';
import { clear, el, type DocLike } from '../view/dom.js';
import { COLUMNS, MAX_COPY_ROWS, ROW_H, ROW_H_COMPACT, clip, createGrid, createTooMany, type Grid, type GridStatus } from '../view/grid.js';
import { createSearch, type Search } from '../view/search.js';
import { NARROW_PX } from '../view/layout.js';
import {
  FILTER_KEY, activeCount, addSavedFilter, copyEntry, createFilterBar, dropEntry, dropGroup, entryAt, entryKey, flipEntry, hasEntries, keepOwners, parseStored, putEntry, type EntryRef,
  type FilterBar, type StoredFilter,
} from '../view/filterbar.js';
import { openConfirm, openSaveFilter, openSavedMenu, type Dialog, type SavedMenu } from '../view/savedfilters.js';
import { openRowMenu } from '../view/stockpile-editor.js';
import { serializeFilter, type OwnerRefRow } from '../logic/ownerref.js';
import {
  deleteFilterStatements, listSavedFilters, liveFilterRef, liveFilterStatements, nextSavedFilterId, refsOf, renameFilterStatements, saveFilterStatements,
  savedFilterRef, savedFilterRefs, type SavedFilter,
} from '../store/ownerref.js';
import { ITEM_FIELDS, openFilterEntry, type EntryDialog } from '../view/filterentry.js';
import { compilePattern, type FilterEntry, type FilterSpec } from '../logic/filter.js';
import { createNoMatch, emptyBlock, emptyNothing } from '../view/empty.js';
import { createDetails, type DetailData, type Details, type DetailsClient, type ShipData } from '../view/details.js';
import { createPricePrefs } from '../view/prefs.js';
import type { PriceBasisCtl } from './price-basis.js';
import { shipSections } from '../logic/shipview.js';
import { shipChildOfRow, shipChildrenQuery } from '../store/queries-ship.js';
import { dbColumnsStore, defaultPrefs, openColumns, visibleColumns, type ColumnPrefs, type ColumnsDialog, type ColumnsStore } from '../view/columns.js';
import { createTree, type TreeView } from '../view/tree.js';
import type { Shell, TabId } from '../view/shell.js';
import { fmtInt, fmtTime, inSentence, type TimeBasis, type TimeOpts } from '../logic/format.js';
import { ListClient, type ClientOptions } from './worker-client.js';
import { ListLoader, MAX_ROWS } from './list-loader.js';
import { Requests } from './list-requests.js';
import { bufferOf, packsLoader, priceCtxOf, readHolders, readPlaces, readPrices, type HolderInfo, type PriceFeed } from './list-feed.js';
import { createCopier, type Copier } from './list-copy.js';
import { createPlaceNamer, type PlaceNamer } from './list-places.js';
import { createCustomPricer, type CustomPricer } from './customprice-page.js';
import { createScopeController, maskOf, LOADED_VIEWS, type ScopeController, type ScopeTab } from './scope-state.js';
import { BAD_MESSAGE, type PlaceRootMsg, type QueryMsg, type ResultMsg, type ScopeView, type SortKey } from '../worker/protocol.js';
import { ERR_INTERNAL } from '../worker/engine.js';
import { ITEMS_CSV_HEADER } from '../logic/csv.js';
import { windowedSource, type ExportView, type RowsWindow } from './export.js';
import { createReprocessPage, readInputs, selectionSubtitle, type ReprocessPage } from './reprocess-page.js';
import { LIST_TEXT, S06, S08, S10, S11, S53, SHELL } from '../strings.js';

/** The view whose filter this page keeps (`ui_state` `filter:items`, `owner_ref` `filter:live:items`, `saved_filter.view`). */
const VIEW = 'items';

/** Height the Tree tab spends above its rows (the view bar and the panel's padding), in px. */
const TREE_CHROME_PX = 70;
/** Below `NARROW_PX` (the width of the plugin root) a tree folder row is three lines of 78 px (name, totals that may wrap to a second line, buttons) and a leaf row two lines of 40 px (style.css, under `@container (width < 480px)`), compact or not; the page sizes the window for the taller row, so the last rows stay reachable. */
const TREE_ROW_H_NARROW = 78, TREE_LEAF_H_NARROW = 40;

/**
 * The block for a scope over the cap. There is no tree yet that can load over the cap (nothing is loaded), so "Open tree" would switch to an empty tree: the button
 * is left out of this build (a board element removed on purpose, see docs/open_design_sync/divergence.md; the board stays until it is backported).
 */
export function tooManyBlock<D extends DocLike>(doc: D, p: { count: number; cap: number; onChoose?(): void }): ReturnType<D['createElement']> {
  const block = createTooMany(doc, p);
  block.treeBtn.remove();
  return block.root;
}

/** The first sort of the list: the most valuable stacks on top. */
export const DEFAULT_SORT: readonly SortKey[] = [{ col: 'value', dir: 'desc' }];
const MAX_SORT_KEYS = 8;

export interface ListPageDeps {
  host: HostPort;
  store: Store;
  doc: DocLike;
  shell: Shell;
  events: EventBus;
  /** The page's shared loader of the item packs (main.ts makes one for the list and the business tabs); a test may leave it out. */
  packs?: ReturnType<typeof packsLoader>;
  /** Test seams of the list client (the Worker, the fallback engine, the timeouts). */
  client?: Partial<ClientOptions>;
  /** The line the page adds under the status line (the fallback note), or null. */
  setNote(text: string | null): void;
  /** Try again on a place (engine.tryAgainPlace): the structure lookup of this root id runs again. */
  tryAgainPlace?(structureId: number): Promise<void>;
  /** A tab was shown (after the panel was cleared): the Worth tab mounts itself here. */
  tabShown?(tab: TabId): void;
  /** Ctrl+C in the grid: the count (or the too-many text) as a visible result line, like Export > Copy selected rows. Absent: the polite region says it. */
  copyLine?(line: { kind: 'copied'; rows: number } | { kind: 'too-many' }): void;
  /** The price book, the holders or a setting changed and the lists were asked again: the Worth tab asks for its figures again. */
  dataChanged?(): void;
  /** `Add to stockpile…` from item details and the Items row menu; the Stockpiles page opens the dialog. */
  addToStockpile?(type: { id: number; name: string }, returnFocus?: unknown): void;
  /** The line of a scope that fell back to All (shown under the first status line), or null when it goes. */
  scopeNote?(text: string | null): void;
  /** the shared price basis; its controls sit in the Items toolbar. Absent: no controls (the ESI average only). */
  basis?: PriceBasisCtl;
  /** For `Clear its data`: resolves when no engine run that could write a corporation's rows is in flight (Engine.idle). */
  settle?(): Promise<void>;
}

export interface ListPage {
  /** True once the screens are in the shell. */
  readonly mounted: boolean;
  start(): Promise<void>;
  /** Re-reads the holders from the store and the host's character list; a holder that is gone leaves the loader and the Worker. */
  refreshHolders(): Promise<void>;
  /** The shell changed its tab. */
  showTab(tab: TabId): void;
  /** The Worker's client and the holder table, for the tabs that ask the Worker for their own figures (Worth), with the Worth tab's scope when it is not All;
   *  null until the lists are mounted. */
  worthFeed(): { client: ListClient; holders: readonly HolderInfo[]; scope?: { mask: number[]; characters: number } } | null;
  /** The scope button: the menu of the tab's scope, or nothing on a tab without one. */
  openScope(): void;
  /** The scope controller (the History tab reads its members; they are loaded before the first tab shows). */
  scope: ScopeController;
  /** The shell's search input changed (its Esc clear). */
  searchChanged(): void;
  openColumns(): void;
  /** What the shell needs to answer Esc: the column chooser is a dialog, the details panel is the detail. */
  state(): { dialogOpen: boolean; detailOpen: boolean };
  closeDialog(): void;
  closeDetail(): void;
  focusGrid(): void;
  /** The Worth tab's `Custom prices (n)`: opens the list of custom prices. */
  openCustomPrices(): void;
  /** reads the price book, the custom prices and the basis again and sends `prices` to the Worker (after a basis or hub change or a new table). */
  refreshPrices(): Promise<void>;
  /**
   * Export on the Items and Tree tabs: the Items list of the last query, its rows asked from the Worker in windows of raw cells (`export-rows`); the
   * selection is the Items grid's (none on the Tree tab). Null before the lists are mounted.
   */
  exportView(): ExportView | null;
  stop(): void;
}

/** Most an export waits for one window of rows from the Worker. */
const EXPORT_WAIT_MS = 30_000;

const flip = (d: SortKey['dir']): SortKey['dir'] => (d === 'asc' ? 'desc' : 'asc');
/** The first element with the roving tab stop below `n`. */
function tabStop(n: any): any {
  for (const c of n.childNodes ?? []) {
    if (c.nodeType !== 1) continue;
    if (c.getAttribute?.('tabindex') === '0') return c;
    const r = tabStop(c);
    if (r) return r;
  }
  return null;
}

export function createListPage(d: ListPageDeps): ListPage {
  const { host, store, doc, shell, events } = d;
  const main: any = shell.main;
  const disposers: Array<() => void> = [];
  let dead = false, mounting = false, mounted = false;
  /** The places reads started (sendPlaces sends only the latest); the removed-holder drops running (dropRemovedHolders: no export, no copy). */
  let placesGen = 0, dropping = 0;

  // state of the screens
  let settings: Record<string, unknown> = {};
  let holders: HolderInfo[] = [];
  const roots = new Map<number, PlaceRootMsg>();
  let prices: PriceFeed | null = null;
  let packs: Awaited<ReturnType<ReturnType<typeof packsLoader>>> | null = null;
  const loadPacks = d.packs ?? packsLoader(host.data);
  let prefs: ColumnPrefs = defaultPrefs();
  const prefsStore: ColumnsStore = dbColumnsStore(host.db);
  let sort: SortKey[] = [...DEFAULT_SORT];
  let searchText = '';
  let queryGen = 0, announceNext = false, busyWhat: 'filtering' | 'sorting' = 'filtering';
  let lastResult: { count: number; total: number } | null = null;
  let fatal: string | null = null;
  /** The export windows asked from the Worker (`gen:start`), settled by its `export-rows` answer; an `error` of their gen, a reset or stop fails them. */
  const exportWaits = new Map<string, { gen: number; ok(r: RowsWindow): void; fail(e: Error): void }>();
  /**
   * The list on screen, for export: the gen of the last `result` (queryGen runs ahead of it while a query is in flight) and the number of results so far
   * (a load-end runs the query again under the same gen: a new list all the same).
   */
  let resultGen = 0, results = 0;
  // the filter bar: `spec` is the filter being asked for, `goodSpec` the last one the Worker answered. The owner ids live here and in owner_ref only:
  // `ui_state` and `saved_filter` hold refs. `lastSaved`: the filter as last kept, so an unchanged one is not written again.
  let spec: FilterSpec = { all: [] }, goodSpec: FilterSpec = { all: [] }, lastSaved = '';
  /** The character ids the host lists (at mount and at each holder refresh): an owner_ref row is written for these only, never for a removed one. A corporation id is never among them: its entry keeps its count `n` in the stored filter, so a reload counts it as lost, as a removed character is, and the filter is not silently widened. */
  let listed = new Set<number>();
  /** the corporation ids of the corporation holders (`HolderInfo.ownerId`): an `Owner is one of Corp: <name>` condition holds them, but they are never written to the store. */
  let corpIds = new Set<number>();
  const ownable = (): ReadonlySet<number> => (corpIds.size === 0 ? listed : new Set([...listed, ...corpIds]));
  const setHolders = (next: HolderInfo[]): void => { holders = next; corpIds = new Set(next.filter((h) => h.corpRank !== undefined).map((h) => h.ownerId)); };
  /** The saved filters of the view as last read or written (the save dialog's name check); the Load menu reads them again. */
  let saved: Pick<SavedFilter, 'id' | 'name'>[] = [];
  /** Writes of the live filter and of the saved filters, one after the other. */
  let writes: Promise<unknown> = Promise.resolve();
  let menu: SavedMenu | null = null, saveDlg: Dialog | null = null, confirmDlg: Dialog | null = null;
  let pending: { gen: number; done(error: string | null): void } | null = null;
  let filterNote = false;
  /** The mount's words for an owner the kept filter lost (said with the first answer). */
  let lostNote: string | null = null;
  /** The saved filter on the bar: its name and the filter as loaded (polish 9); null after Clear or when no entry is left. */
  let loaded: { name: string; key: string } | null = null;
  const rowAt = new Map<number, { row: number; itemId: number }>();

  // pieces made at mount
  let requests!: Requests, client!: ListClient, loader!: ListLoader;
  let grid!: Grid, search!: Search, details!: Details, tree!: TreeView;
  let viewbar: any, body: any, bodyKey = 'grid';
  let columnsDlg: ColumnsDialog | null = null;
  let entryDlg: EntryDialog | null = null;
  let bar!: FilterBar;
  let namer!: PlaceNamer, copier!: Copier, pricer!: CustomPricer, reprocess!: ReprocessPage;
  let reprocessBtn: any = null;
  let compact = false;
  /** Rows the Tree tab was last sized to (0: not sized yet). */
  let treeRows = 0, treeCover = 0;

  const timeOpts = (): TimeOpts => ({
    basis: (settings.timeBasis === 'utc' ? 'utc' : 'local') as TimeBasis, now: host.clock.now(),
    timeZone: host.clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const staleHours = (): number => Number(settings.priceStaleHours ?? 6);
  const holdersMsg = () => ({ type: 'holders' as const, holders: holders.map((h) => ({ idx: h.idx, ownerId: h.ownerId, name: h.name, attention: h.attention, dataAsOf: h.dataAsOf, ...(h.corpRank === undefined ? {} : { corpRank: h.corpRank }) })) });

  // ---- the query
  /** the next `sendQuery` follows an assets swap (the page asks again for the data the swap changed); any other query ends the grid's comparison window. */
  let afterSwap = false;
  function sendQuery(): void {
    const swap = afterSwap;
    afterSwap = false;
    const old = pending; // a newer query stands in for the one that waits: its answer will not come
    pending = null;
    old?.done(null);
    queryGen = requests.nextGen();
    const m: QueryMsg = { type: 'query', gen: queryGen, sort: sort.map((k) => ({ ...k })) };
    if (searchText !== '') m.search = searchText;
    const asked = keepOwners(spec, ownable()); // under an open entry dialog `spec` keeps a removed owner (its target is an index): the Worker never gets the id
    if (asked.all.length > 0 || (asked.anyOf?.length ?? 0) > 0) m.conds = [{ k: 'filter', spec: asked }];
    if (swap) grid?.expectChanges(); else grid?.endChanges();
    client.send(m);
  }

  // ---- the filter
  /** Asks for this filter; the answer is null once the Worker has listed with it, or the sentence of the error after the old filter is back. */
  function trySpec(next: FilterSpec): Promise<string | null> {
    spec = keepOwners(next, ownable()); // Apply, Load and the prune after a hide hold only the characters the host lists
    announceNext = true;
    busyWhat = 'filtering';
    sendQuery();
    return new Promise<string | null>((resolve) => { pending = { gen: queryGen, done: resolve }; });
  }
  /** Runs the store writes of the filters in order; a failed one leaves the others (the filter on screen holds for this session). */
  const queue = (f: () => Promise<unknown>): Promise<void> => { const p = writes.then(f).then(() => undefined, () => undefined); writes = p; return p; };
  /** The owner_ref rows of the characters the host still lists: a character removed while its id is in the filter is not written back. */
  const listedRefs = (refs: readonly OwnerRefRow[]): OwnerRefRow[] => refs.filter((r) => listed.has(r.ownerCharId));
  /** `ui_state` `filter:items` without an owner id or a container condition, and the owners as `owner_ref` `filter:live:items`. */
  function persistFilter(): void {
    const key = JSON.stringify(spec);
    if (key === lastSaved) return;
    lastSaved = key;
    const s = serializeFilter(spec, liveFilterRef(VIEW));
    void queue(() => store.write('filter.live', liveFilterStatements(FILTER_KEY, VIEW, s.json, listedRefs(s.refs))));
  }
  /** The filter without the owners the host no longer lists, except under an open entry dialog: its target is an index into `spec` (its close prunes). */
  const pruned = (s: FilterSpec): FilterSpec => (entryDlg?.isOpen ? s : keepOwners(s, ownable()));
  /** The kept filter with its owners resolved; an entry the Worker refuses, a container condition or an owner id leaves no filter (filterbar parseStored). */
  async function loadFilter(): Promise<{ spec: FilterSpec; lost: number }> {
    try {
      const r = await store.all({ name: 'filter.live.load', sql: 'SELECT value FROM ui_state WHERE key = ?1', params: [FILTER_KEY] });
      if (r.rows.length === 0) return { spec: { all: [] }, lost: 0 };
      return parseStored(r.rows[0]![0], liveFilterRef(VIEW), await refsOf(store, liveFilterRef(VIEW)));
    } catch { return { spec: { all: [] }, lost: 0 }; }
  }

  // ---- saved filters
  const savedRefOk = (f: SavedFilter, rows: readonly OwnerRefRow[]) => parseStored(f.spec, savedFilterRef(f.id), rows);
  async function readSaved(): Promise<SavedFilter[]> {
    const list = await listSavedFilters(store, VIEW);
    if (!dead) saved = list.map((f) => ({ id: f.id, name: f.name }));
    return list;
  }
  /** Load: opens the menu under the button, or closes it when it is open. */
  async function toggleLoadMenu(): Promise<void> {
    if (!mounted) return;
    if (menu?.isOpen) { menu.close(); return; }
    let list: SavedFilter[], rows: OwnerRefRow[];
    try { [list, rows] = await Promise.all([readSaved(), savedFilterRefs(store)]); } catch { return; }
    if (dead || menu?.isOpen || anyDialogOpen()) return;
    menu = openSavedMenu(doc, {
      host: shell.root, before: shell.announcer.region, anchor: bar.loadButton,
      entries: list.map((f) => ({ id: f.id, name: f.name, lost: savedRefOk(f, rows).lost })),
      onLoad: (id, add) => { const f = list.find((x) => x.id === id); if (f) void loadSaved(f, add); },
      onRename: (id) => { const f = list.find((x) => x.id === id); if (f) openRename(f); },
      onDelete: (id) => { const f = list.find((x) => x.id === id); if (f) askDelete(f); },
      onClose: () => { menu = null; bar.setLoadOpen(false); },
    });
    bar.setLoadOpen(true);
  }
  /** Puts the saved filter in place of the current one, or (`add`) after its entries (filterbar addSavedFilter); a refused saved filter or one too many entries changes nothing. */
  async function loadSaved(f: SavedFilter, add: boolean): Promise<void> {
    let got: StoredFilter;
    try { got = savedRefOk(f, await refsOf(store, savedFilterRef(f.id))); } catch { return; }
    if (dead || got.refused) return;
    const next = add ? addSavedFilter(spec, got.spec) : got.spec;
    if (next === null) return;
    const before = loaded;
    loaded = { name: f.name, key: JSON.stringify(keepOwners(next, ownable())) };
    const err = await trySpec(next);
    if (err !== null && !dead) { loaded = before; paintBar(); shell.announcer.polite(err); } // the old filter is back, with its own name
  }
  /** Save…: the filter on screen under a name; a name that exists asks before it is replaced (the old filter's id and row are reused). */
  function openSave(): void {
    if (!mounted || anyDialogOpen() || !hasEntries(goodSpec)) return;
    const what = keepOwners(goodSpec, ownable());
    let savedNow = false;
    saveDlg = openSaveFilter(doc, {
      host: shell.root, before: shell.announcer.region, tab: SHELL.tabs.items, returnFocus: bar.saveButton,
      taken: (name) => saved.some((f) => f.name === name),
      onSave: (name) => {
        saved = [...saved.filter((f) => f.name !== name), { id: -1, name }];
        loaded = { name, key: JSON.stringify(what) }; // the bar names it once the dialog is gone
        savedNow = true;
        void queue(async () => {
          const old = (await listSavedFilters(store, VIEW)).find((f) => f.name === name);
          const id = old?.id ?? await nextSavedFilterId(store);
          const s = serializeFilter(what, savedFilterRef(id));
          await store.write('filter.save', saveFilterStatements(VIEW, id, name, s.json, listedRefs(s.refs), host.clock.now()));
        }).then(() => readSaved()).catch(() => undefined);
      },
      onClose: () => { saveDlg = null; if (savedNow && !dead) { paintBar(); bar.saveButton?.focus(); } }, // the bar is drawn again with the name: the focus goes to its new Save…
    });
  }
  /** Rename: the save dialog with the old name; a name another filter has asks first, and that filter goes. */
  function openRename(f: SavedFilter): void {
    if (dead || anyDialogOpen()) return;
    saveDlg = openSaveFilter(doc, {
      host: shell.root, before: shell.announcer.region, tab: SHELL.tabs.items, name: f.name, returnFocus: bar.loadButton,
      taken: (name) => saved.some((x) => x.name === name && x.id !== f.id),
      onSave: (name) => {
        if (name === f.name) return;
        saved = [...saved.filter((x) => x.name !== name && x.id !== f.id), { id: f.id, name }];
        if (loaded?.name === f.name) { loaded = { ...loaded, name }; paintBar(); }
        else if (loaded?.name === name) { loaded = null; paintBar(); } // another filter took the loaded one's name and replaced it: the bar claims none
        void queue(async () => {
          const other = (await listSavedFilters(store, VIEW)).find((x) => x.name === name && x.id !== f.id);
          await store.write('filter.rename', renameFilterStatements(f.id, name, host.clock.now(), other?.id));
        }).then(() => readSaved()).catch(() => undefined);
      },
      onClose: () => { saveDlg = null; },
    });
  }
  /** Delete: asks first; the filter and its owner refs go. */
  function askDelete(f: SavedFilter): void {
    if (dead || anyDialogOpen()) return;
    confirmDlg = openConfirm(doc, {
      host: shell.root, before: shell.announcer.region, text: S11.confirmDelete(f.name), ok: S11.delete, returnFocus: bar.loadButton,
      onOk: () => {
        saved = saved.filter((x) => x.id !== f.id);
        if (loaded?.name === f.name) { loaded = null; paintBar(); }
        void queue(() => store.write('filter.delete', deleteFilterStatements(f.id))).then(() => readSaved()).catch(() => undefined);
      },
      onClose: () => { confirmDlg = null; },
    });
  }
  /** the menu of an Items row (`Add to stockpile…`). */
  let rowMenu: Dialog | null = null;
  function openItemMenu(index: number, at: { x: number; y: number } | null): void {
    const r = rowAt.get(index);
    if (!r || dead || !d.addToStockpile) return;
    if (anyDialogOpen()) return;
    rowMenu?.close();
    const rect = (shell.root as { getBoundingClientRect?(): { left: number; top: number } }).getBoundingClientRect?.();
    rowMenu = openRowMenu(doc, {
      host: shell.root, before: shell.announcer.region, at: at && rect ? { x: at.x - rect.left, y: at.y - rect.top } : null,
      onPick: (back) => {
        const lost = (): void => { if (!dead) (back as { focus?(): void } | null)?.focus?.(); }; // no row to add: the focus goes back to where the menu was opened
        void requests.details().detail(r.row).then((f) => { if (f && !dead) d.addToStockpile?.({ id: f.typeId, name: packs?.types.typeName(f.typeId) ?? f.cells.name ?? '' }, back); else lost(); }).catch(lost);
      },
      onClose: () => { rowMenu = null; },
    });
  }
  const anyDialogOpen = (): boolean => rowMenu?.isOpen === true || columnsDlg?.isOpen === true || entryDlg?.isOpen === true || namer?.isOpen === true || pricer?.isOpen === true
    || menu?.isOpen === true || saveDlg?.isOpen === true || confirmDlg?.isOpen === true || scope.isOpen() || reprocess?.dialogOpen === true;

  // ---- scopes: each of Items, Tree and Worth shows the characters of its scope. The Worker gets the holders of the Items and the Tree
  // scope (ScopeMsg), the Worth tab its mask with the feed; the loader loads the holders some tab shows.
  const scope = createScopeController({
    doc, store, characters: host.characters, clock: host.clock, shell, holders: () => holders, queue, isDead: () => dead,
    busy: () => columnsDlg?.isOpen === true || entryDlg?.isOpen === true || namer?.isOpen === true || pricer?.isOpen === true
      || menu?.isOpen === true || saveDlg?.isOpen === true || confirmDlg?.isOpen === true,
    changed: (views) => syncScopes(views),
    note: (t) => d.scopeNote?.(t),
    ...(host.permissions ? { permissions: host.permissions } : {}), timeOpts: () => timeOpts(), ...(d.settle ? { settle: d.settle } : {}),
    // a corporation's rows were cleared or its reader was chosen: the holders (and with them the places) are read again
    dataChanged: async () => { await refreshHolders(); await refreshPlaces(); },
  });
  /** The masks last sent per Worker view (JSON), so an unchanged one is not sent again. */
  const sentMasks = new Map<ScopeView, string>();
  function sendScopes(): void {
    for (const v of ['items', 'tree'] as const) {
      const mask = maskOf(scope.members(v), holders, scope.corp(v));
      const key = JSON.stringify(mask);
      if (sentMasks.get(v) === key) continue;
      sentMasks.set(v, key);
      client.send({ type: 'scope', view: v, mask });
    }
  }
  /** The holders some tab shows: every holder while a tab shows All, else the union of the scopes. */
  function loadSet(): HolderInfo[] {
    // History reads the store, not the loaded holders: its scope does not widen the load
    const masks = LOADED_VIEWS.map((v) => maskOf(scope.members(v), holders, scope.corp(v)));
    if (masks.some((m) => m === null)) return holders;
    const want = new Set(masks.flat());
    return holders.filter((h) => want.has(h.idx));
  }
  /** The holder indexes the loader was last asked for. */
  let loadedSet = new Set<number>();
  /**
   * Loads what the tabs show: all of it again on `force` (a reset, Try again), when a holder joins or after a too-large scope (it may now fit); a holder that left is
   * dropped. True when holders are dropped: the Worker forgets its order at each drop (the rows move), and the drops reach it after the loads queued before
   * them, so the lists ask again once they landed (afterData), never before.
   */
  function syncLoader(force = false): boolean {
    const set = loadSet();
    const next = new Set(set.map((h) => h.idx));
    const grows = set.some((h) => !loadedSet.has(h.idx));
    const prev = loadedSet;
    loadedSet = next;
    if (force || grows || (loader.state.state === 'too_many' && next.size !== prev.size)) { void loader.loadAll(set); return false; } // no holder joined: a change is a shrink
    const gone = [...prev].filter((idx) => !next.has(idx));
    for (const idx of gone) loader.dropHolder(idx);
    if (gone.length === 0) return false;
    void loader.whenIdle().then(() => { if (!dead) afterData(); }).catch(() => undefined);
    return true;
  }
  /** The scopes of `views` changed: the Worker, the loader and the button follow, and the tabs that show them ask again. */
  function syncScopes(views: readonly ScopeTab[]): void {
    if (!mounted) return;
    sendScopes();
    const dropping = syncLoader();
    scope.paint(shell.activeTab);
    if (views.includes('items')) { announceNext = true; if (!dropping) sendQuery(); } // after drops the query goes once they landed
    if (views.includes('tree') && shell.activeTab === 'tree') void tree.load();
    if (views.some((v) => v !== 'items' && v !== 'tree')) d.dataChanged?.(); // Worth, History and the business tabs read the store again
  }
  /** The chips follow the filter the Worker answered; the row of chips is in the panel only when there are entries. */
  function paintBar(): void {
    if (!hasEntries(spec)) loaded = null;
    bar.setSaved(loaded?.name ?? null, loaded !== null && JSON.stringify(spec) !== loaded.key);
    bar.set(spec);
    if (!mounted || shell.activeTab !== 'items') return;
    const here = bar.filters.parentNode === main;
    if (bar.hasFilters && !here) { if (body.parentNode === main) main.insertBefore(bar.filters, body); else main.appendChild(bar.filters); grid.resize(); }
    else if (!bar.hasFilters && here) { main.removeChild(bar.filters); grid.resize(); }
  }
  const activePatterns = (s: FilterSpec): FilterEntry[] => [...s.all, ...(s.anyOf ?? [])].filter((e) => e.cond.type === 'text' && e.cond.op === 'matches' && e.off !== true);
  /** True when every active `matches` entry of `s` is, by its content, an active entry of `of`. */
  const activePatternsIn = (s: FilterSpec, of: FilterSpec): boolean => {
    const good = new Set(activePatterns(of).map(entryKey));
    return activePatterns(s).every((e) => good.has(entryKey(e)));
  };
  /** `s` with its active `matches` entries off; with `which`, only those whose pattern it names. */
  const patternsOff = (s: FilterSpec, which: (src: string) => boolean = () => true): FilterSpec => {
    const off = (es: FilterEntry[]): FilterEntry[] => es.map((e) => (e.cond.type === 'text' && e.cond.op === 'matches' && e.off !== true && which(e.cond.value) ? { ...e, off: true } : e));
    return { ...s, all: off(s.all), ...(s.anyOf ? { anyOf: off(s.anyOf) } : {}) };
  };
  /**
   * `s` with only the active patterns this page refuses too (compilePattern, as the entry dialog checks one) turned off; all of them when it
   * refuses none, so a filter the Worker refused is never sent again unchanged.
   */
  const refusedOff = (s: FilterSpec): FilterSpec => {
    const refused = new Set(activePatterns(s).map((e) => (e.cond as { value: string }).value).filter((src) => !compilePattern(src).ok));
    return refused.size > 0 ? patternsOff(s, (src) => refused.has(src)) : patternsOff(s);
  };
  /** The Worker refused a pattern of the filter or stopped it (`text` is the sentence): the last good filter comes back. */
  function onFilterError(m: { gen: number; text?: string; code?: string }): void {
    const text = m.text ?? '';
    const wait = pending && pending.gen === m.gen ? pending : null;
    pending = null;
    // The Worker was stopped in a pattern. The last good filter may hold one that hangs only on rows that arrived since, so it comes back with its
    // patterns off (chips the user sees off and can edit); else the watchdog would stop the next Worker in the same query, for ever.
    // Only when every active pattern of the stuck filter is also one of the good filter (the good filter itself hung) are they turned off; if the
    // hang came from a new pattern, the good filter returns unchanged and the new one goes with the dropped spec.
    // A refused pattern (`pattern_invalid`) is treated alike: the filter kept at start is the good filter before any answer, and one whose pattern
    // is refused now (over PATTERN_MAX_CHARS) would else be sent again for ever. Unlike a hang, a refusal names its pattern by what it
    // is, so only the patterns refused are turned off and the valid ones of that filter stay on.
    const back = !activePatternsIn(spec, goodSpec) ? goodSpec : m.code === 'pattern_invalid' ? refusedOff(goodSpec) : patternsOff(goodSpec);
    spec = pruned(back); // the last good filter may still name a character removed since
    announceNext = false; // the sentence is the announcement: the count of the filter that comes back would replace it (a refused saved filter on Load)
    sendQuery();
    if (wait) wait.done(text);
    else { filterNote = true; d.setNote(text); shell.announcer.polite(text); }
  }
  const ownerChoices = (): { id: number; name: string }[] => {
    const seen = new Map<number, string>();
    for (const h of holders) seen.set(h.ownerId, h.name);
    return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  };
  const placeLabel = (ids: readonly number[]): string => roots.get(ids[0]!)?.label ?? packs?.universe?.system(ids[0]!)?.name ?? String(ids[0]);
  function resolvePlace(text: string): number[] | null {
    const t = text.toLowerCase();
    for (const r of roots.values()) if (r.label.toLowerCase() === t) return [r.id];
    const s = packs?.universe?.systemByName(text);
    return s ? [s.id] : null;
  }
  /** Opens the entry dialog on the chip `ref`, or on a new entry (`ref` null; `toAny`: in the any-of group). */
  function openEntry(ref: EntryRef | null, toAny = false): void {
    if (!mounted || entryDlg?.isOpen) return;
    const entry = ref ? entryAt(spec, ref) : null;
    if (ref && entry === null) return;
    if (entry?.cond.type === 'container') { void trySpec(dropEntry(spec, ref!)); return; } // the Container chip of Show in list is memory only: it has no dialog, a click takes it off
    const target: EntryRef = ref ?? { group: toAny ? 'any' : 'all', index: -1 };
    const settled = (next: FilterSpec, focus: EntryRef): Promise<string | null> => trySpec(next).then((err) => { if (err === null && !dead) bar.focusChip(focus); return err; });
    const say = (err: string | null): void => { if (err !== null && !dead) shell.announcer.polite(err); };
    entryDlg = openFilterEntry(doc, {
      host: shell.root, before: shell.announcer.region, fields: ITEM_FIELDS, owners: ownerChoices(), resolvePlace, placeText: placeLabel, entry, anyOf: target.group === 'any',
      onApply: (e) => {
        const next = putEntry(spec, target, e);
        return settled(next, target.index < 0 ? { group: target.group, index: (target.group === 'all' ? spec.all : spec.anyOf ?? []).length } : target);
      },
      // Remove, Duplicate and Turn on/off close the dialog first, so a refusal (a pattern over the cap turned on, a timeout) is announced
      onRemove: () => { void settled(dropEntry(spec, target), { group: target.group, index: Math.max(0, target.index - 1) }).then(say); },
      onDuplicate: () => { void settled(copyEntry(spec, target), { group: target.group, index: target.index + 1 }).then(say); },
      onToggle: () => { void settled(flipEntry(spec, target), target).then(say); },
      // Remove, Duplicate and Turn off close the dialog before they call back: the prune waits for them, so they act on the entry the dialog was opened on
      onClose: () => {
        entryDlg = null;
        queueMicrotask(() => { if (!dead && !entryDlg?.isOpen && keepOwners(spec, ownable()) !== spec) void trySpec(spec); });
      },
    });
  }
  /** A chip goes off at once, without the dialog. Focus stays on the chip before it, else on + Filter. */
  let removingChip = false;
  function removeChip(ref: EntryRef): void {
    // One removal at a time: the chips are redrawn when the Worker answers, so a second click or a repeating key before that would name a stale position.
    if (!mounted || entryDlg?.isOpen || removingChip) return;
    const next = ref.group === 'any' ? dropGroup(spec, 'any') : dropEntry(spec, ref);
    removingChip = true;
    void trySpec(next).then((err) => {
      removingChip = false;
      if (dead) return;
      if (err !== null) shell.announcer.polite(err); else bar.focusChip({ group: ref.group, index: Math.max(0, ref.index - 1) });
    });
  }
  function clearFilters(): void { loaded = null; void trySpec({ all: [] }).then(() => { if (!dead) focusGrid(); }); }
  function setSort(next: SortKey[]): void {
    sort = next;
    busyWhat = 'sorting';
    grid.setSort(sort);
    sendQuery();
  }
  function onSort(col: string, additive: boolean): void {
    const at = sort.findIndex((k) => k.col === col);
    const first: SortKey = { col, dir: COLUMNS[col]?.num ? 'desc' : 'asc' };
    if (additive) setSort(at >= 0 ? sort.map((k, i) => (i === at ? { col, dir: flip(k.dir) } : k)) : [...sort, first].slice(0, MAX_SORT_KEYS));
    else setSort(at === 0 ? [{ col, dir: flip(sort[0]!.dir) }] : [first]);
  }
  function runSearch(text: string): void {
    if (text === searchText) return;
    searchText = text;
    announceNext = true;
    busyWhat = 'filtering';
    sendQuery();
    // The Tree tab answers the same box. The Worker keeps the matches and the containers above them; a shown tree asks for its window again.
    client.send({ type: 'tree-search', text });
    if (shell.activeTab === 'tree') void tree.load().then(() => { if (!dead && searchText !== '' && tree.total === 0) shell.announcer.polite(S10.title); }).catch(() => undefined);
  }

  // ---- answers
  function onResult(m: ResultMsg): void {
    if (m.gen !== queryGen) return;
    copier.listChanged(); // the list changed under a copy
    lastResult = { count: m.count, total: m.total };
    resultGen = m.gen; results++;
    rowAt.clear();
    grid.clearSelection();
    const narrowed = searchText !== '' || activeCount(spec) > 0;
    goodSpec = spec;
    persistFilter();
    paintBar();
    if (filterNote) { filterNote = false; d.setNote(client.statusText()); }
    if (lostNote !== null) { d.setNote(lostNote); lostNote = null; } // after the first answer: the Worker's mode change would else wipe it
    if (pending && pending.gen === m.gen) { const p = pending; pending = null; p.done(null); }
    grid.setCount(m.count, narrowed ? m.total : null);
    tree.setCount(m.count, narrowed ? m.total : null);
    if (m.anchor !== undefined) { loader.setAnchor(null); if (m.anchor >= 0) grid.scrollToRow(m.anchor); }
    if (announceNext) { announceNext = false; search.setCount(m.count, narrowed ? m.total : null); }
    paintBody();
  }

  // ---- what fills the tab panel
  const statusOf = (): GridStatus => {
    const s = loader?.state;
    if (s?.state === 'loading') return { kind: 'loading', loaded: s.loaded, total: s.total };
    return client?.isBusy() ? { kind: 'busy', what: busyWhat } : { kind: 'ready' };
  };
  function bodyFor(): { key: string; make(): any } {
    const s = loader.state;
    if (fatal !== null || s.state === 'error') {
      const code = fatal ?? (s as { code: string }).code;
      return { key: `error:${code}`, make: () => {
        const b = emptyBlock(doc, 'alert', LIST_TEXT.errorTitle, LIST_TEXT.errorBody(code));
        b.appendChild(el(doc, 'div', { class: 'as-btns' }, [el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => { fatal = null; syncLoader(true); } }, [LIST_TEXT.tryAgain])]));
        return b;
      } };
    }
    if (s.state === 'too_many') {
      return { key: `too_many:${s.total}`, make: () => tooManyBlock(doc, { count: s.total, cap: MAX_ROWS, onChoose: () => { void scope.openChoose(shell.activeTab, true); } }) };
    }
    if (s.state === 'ready' && lastResult && lastResult.count === 0) {
      if (lastResult.total === 0) {
        const mask = maskOf(scope.members('items'), holders, scope.corp('items'));
        const shown = mask === null ? holders : holders.filter((h) => mask.includes(h.idx));
        const one = shown.length === 1 ? shown[0]! : null;
        return { key: 'nothing', make: () => emptyNothing(doc, one ? { who: one.name, due: fmtTime(one.nextDueAt, timeOpts()) } : { group: true }) };
      }
      const filters = activeCount(spec), searching = searchText !== '';
      return { key: `nomatch:${filters}:${searching}`, make: () => {
        const nm = createNoMatch(doc, { filters, search: searching, onClearFilters: clearFilters, onClearSearch: () => { search.clear(); focusGrid(); } });
        return nm.root;
      } };
    }
    return { key: 'grid', make: () => grid.root };
  }
  function paintBody(): void {
    grid.setStatus(statusOf());
    const want = bodyFor();
    if (want.key === bodyKey) return;
    const node = want.key === 'grid' ? grid.root : want.make();
    const old = body;
    body = node; bodyKey = want.key;
    if (shell.activeTab === 'items' && old.parentNode === main) { main.insertBefore(node, old); main.removeChild(old); if (node === grid.root) grid.resize(); }
  }
  function showTab(tab: TabId): void {
    scope.paint(tab);
    if (!mounted) return;
    clear(main);
    if (tab === 'items') { main.appendChild(viewbar); if (bar.hasFilters) main.appendChild(bar.filters); main.appendChild(body); grid.resize(); }
    else if (tab === 'tree') {
      tree.mount(main);
      fitTree(true);
      void tree.load();
    }
    d.tabShown?.(tab);
  }
  /** Sizes the tree to the rows that fit the panel at the density's row height; `force`: even when the count did not change. */
  function fitTree(force = false): void {
    if (!(main.clientHeight > 0)) return;
    const w = Number((shell.root as { clientWidth?: number }).clientWidth);
    const narrow = w > 0 && w < NARROW_PX;
    const rowH = narrow ? TREE_ROW_H_NARROW : compact ? ROW_H_COMPACT : ROW_H;
    // below 480 px the view bar wraps to a second line: the rows start that much lower. At wide width the one-line bar (37 px) is inside TREE_CHROME_PX already.
    const bar = Number((tree.bar as { offsetHeight?: number }).offsetHeight);
    const chrome = TREE_CHROME_PX + (narrow && bar > 34 ? bar - 34 : 0);
    const avail = main.clientHeight - chrome;
    const rows = Math.max(1, Math.floor(avail / rowH));
    // rows of mixed height (narrow: 40 px leaves, 78 px folders): the window is drawn for the SHORTEST row, so a tall panel full of leaves has no blank band below the last row
    const cover = narrow ? Math.max(rows, Math.ceil(avail / TREE_LEAF_H_NARROW)) : rows;
    if (rows === treeRows && cover === treeCover && !force) return;
    treeRows = rows; treeCover = cover;
    tree.resize(rows, cover);
  }
  /** The focus goes to the tab stop of what the tab shows (the tree's, or the Items body's); the search box when there is none: an element that is not in the page cannot take it. */
  function focusGrid(): void { (tabStop(shell.activeTab === 'tree' ? tree.grid : body) ?? shell.searchInput).focus?.(); }

  // ---- columns
  function applyPrefs(p: ColumnPrefs): void {
    prefs = p;
    void prefsStore.save(p).catch(() => { /* the choice holds for this session */ });
    grid.setColumns(visibleColumns(p));
    if (sort.some((k) => p.hidden.includes(k.col))) setSort([...DEFAULT_SORT]);
  }
  function openColumnsDialog(): void {
    if (!mounted || columnsDlg?.isOpen) return;
    columnsDlg = openColumns(doc, { host: shell.root, before: shell.announcer.region, prefs, onChange: applyPrefs, onClose: () => { columnsDlg = null; } });
  }

  // ---- data that changes under the lists
  /** Prices, places or the time basis changed: the Worker has it, so ask again for the order and the visible rows. */
  function afterData(): void {
    if (!mounted) return;
    sendQuery();
    refreshDetails();
    void reprocess?.refresh().catch(() => undefined);
    if (shell.activeTab === 'tree') void tree.load();
    d.dataChanged?.();
  }
  /**
   * The fit of a ship for the details panel: its direct children from the store, priced like the Items rows. Only a character the host lists now;
   * a holder that is gone, no pack or no children is null (the panel shows no fit part).
   */
  async function fitOfShip(holderIdx: number, itemId: number): Promise<ShipData | null> {
    const h = holders.find((x) => x.idx === holderIdx);
    const types = packs?.types;
    if (!h || !types) return null;
    if (!(await host.characters.list()).some((c) => c.id === h.ownerCharId)) return null;
    const rows = (await store.all(shipChildrenQuery(h.ownerCharId, h.holderId, itemId))).rows;
    if (dead || rows.length === 0) return null;
    const children = rows.map(shipChildOfRow);
    const view = shipSections(children, types, priceCtxOf(prices, host.clock.now(), staleHours()));
    return { ...view, names: new Map(children.map((c) => [c.typeId, types.typeName(c.typeId)])) };
  }
  /** The open details panel asks for its item again once the loads that are queued or running are done (while a holder reloads its item is not in the Worker). */
  function refreshDetails(): void { void loader.whenIdle().then(() => (dead ? undefined : details.refresh())).catch(() => undefined); }
  function captureAnchor(): void { loader.setAnchor(rowAt.get(grid.topRow())?.itemId ?? null); }
  /** Re-reads the holders the host still lists; returns how many were dropped. */
  async function refreshHolders(): Promise<number> {
    const chars = await host.characters.list();
    listed = new Set(chars.map((c) => c.id));
    const changed = await scope.load(chars);
    const next = await readHolders(store, chars, holders);
    if (dead) return 0;
    const gone = holders.filter((p) => !next.some((n) => n.idx === p.idx));
    setHolders(next);
    client.send(holdersMsg());
    for (const g of gone) { loader.dropHolder(g.idx); loadedSet.delete(g.idx); }
    // a removed character leaves the filter on screen too: its id is not sent, counted or saved again; an open entry dialog's close prunes
    if (pruned(spec) !== spec) void trySpec(spec);
    syncScopes(changed);
    syncLoader(); // a holder that joins a shown scope loads
    return gone.length;
  }
  /**
   * A character was hidden or removed: its holders leave the list and the Worker, and the order, the count and the open details follow. The places are
   * read again too: a structure name from the hidden owner's lookup no longer labels a root (else the Worker keeps it until the next structures run).
   */
  async function dropRemovedHolders(): Promise<void> {
    if (!mounted) return;
    // From the hide until the list is asked again, the Worker and the rows on screen may still hold the hidden owner: no export view, no Ctrl+C
    dropping++;
    try {
      if ((await refreshHolders()) === 0) return;
      // the drops reach the Worker after the loads queued before them (a swap reload) and each clears its order: ask once they landed, never before
      await loader.whenIdle();
      if (dead) return;
      await sendPlaces().catch(() => undefined);
      if (!dead) afterData();
    } finally { dropping--; }
  }
  /**
   * The places as the characters the host lists word them, to the Worker. Only the latest read is sent: a read started before a hide (with the old
   * owner list) that ends after the hide's own send would label a root with the hidden owner's structure name again.
   */
  async function sendPlaces(): Promise<void> {
    const g = ++placesGen;
    const list = await readPlaces(store, packs!, listed);
    if (dead || g !== placesGen) return;
    for (const r of list) roots.set(r.id, r);
    client.send({ type: 'places', roots: list });
  }
  async function refreshPlaces(): Promise<void> {
    await sendPlaces();
    if (!dead) afterData();
  }
  /** adds the chosen hub's orders for the type to a `detail` answer while a hub table is held; a failed read leaves the answer as it is. */
  function marketClient(c: DetailsClient): DetailsClient {
    const add = async (f: DetailData | null): Promise<DetailData | null> => {
      if (!f?.hub) return f;
      try {
        const r = await store.all({ name: 'basis.market', sql: 'SELECT sell_volume, buy_volume FROM hub_price WHERE hub = ?1 AND type_id = ?2', params: [f.hub.key, f.typeId] });
        const x = r.rows[0];
        return { ...f, market: x ? { forSale: Number(x[0]), wanted: Number(x[1]) } : null };
      } catch { return f; }
    };
    return { ...c, detail: (row) => c.detail(row).then(add), find: (holder, itemId) => c.find(holder, itemId).then(add) };
  }
  async function refreshPrices(): Promise<void> {
    const p = await readPrices(store, staleHours());
    if (dead) return;
    prices = p;
    client.send(p.msg);
    afterData();
  }
  function onEngineEvent(e: Parameters<Parameters<EventBus['on']>[0]>[0]): void {
    if (e.type === 'swap' && (e.job.kind === 'assets' || e.job.kind === 'corp_assets')) {
      if (!mounted) { void mount(); return; }
      captureAnchor();
      afterSwap = true; // the query that follows is the swap's: its first answer is compared with what the grid saw, and a new or changed row carries the mark
      void refreshHolders().then(() => refreshPlaces()).catch(() => undefined);
    } else if (e.type === 'run-end' && e.result === 'ok' && e.job.kind === 'prices' && !mounted) {
      pricesMissed = true; // A book that lands while mount() is still reading has no one to tell the Worker; mount() reads it again once it is up
    } else if (e.type === 'run-end' && e.result === 'ok' && mounted) {
      if (e.job.kind === 'asset_names' || e.job.kind === 'corp_asset_names') { captureAnchor(); void loader.reloadHolder(e.job.ownerCharId, e.job.subjectId).then(() => refreshDetails()); }
      else if (e.job.kind === 'corp_divisions') { // the division names arrive after the assets: the corporation's rows load again with them
        captureAnchor();
        void refreshHolders().then(() => {
          const h = holders.find((x) => x.corpRank !== undefined && x.holderId === e.job.subjectId);
          return h ? loader.reloadHolder(h.ownerCharId, h.holderId, { idx: h.idx, ownerCharId: h.ownerCharId, holderId: h.holderId, ...(h.corp ? { corp: h.corp } : {}) }).then(() => refreshDetails()) : undefined;
        }).catch(() => undefined);
      }
      else if (e.job.kind === 'char_public' || e.job.kind === 'roles') void dropRemovedHolders().catch(() => undefined); // the orphan sweep and a change of reader delete a corporation's rows with no swap: the open list drops them
      else if (e.job.kind === 'prices') void refreshPrices().catch(() => undefined);
      else if (e.job.kind === 'structures') void refreshPlaces().catch(() => undefined);
    }
  }

  // ---- mount
  let pricesMissed = false;
  async function mount(): Promise<void> {
    if (mounted || mounting || dead) return;
    mounting = true;
    pricesMissed = false;
    try {
      const chars = await host.characters.list();
      // one round of reads (the corporation holders made the holder read longer: the end of a sync cycle must not outrun the mount, whose last step clears the live region)
      const ids = new Set(chars.map((c) => c.id));
      const packsP = loadPacks(), settingsP = host.settings.get();
      const pricesP = settingsP.then((st) => readPrices(store, Number(st.priceStaleHours ?? 6)));
      const foundP = readHolders(store, chars);
      const [found, loadedPacks, loadedSettings, loadedPrefs, kept, , , loadedPrices, list] = await Promise.all([
        foundP, packsP, settingsP, prefsStore.load().catch(() => defaultPrefs()),
        loadFilter(), readSaved().catch(() => undefined), scope.load(chars), pricesP,
        Promise.all([packsP, pricesP, foundP]).then(([pk, , f]) => (f.length === 0 ? [] : readPlaces(store, pk, ids))), // after the price book; a mount with no holder yet reads nothing more and leaves the swap that makes one to mount again
      ]);
      if (found.length === 0 || dead) return;
      listed = ids;
      packs = loadedPacks; settings = loadedSettings; prefs = loadedPrefs; prices = loadedPrices;
      if (dead) return;
      setHolders(found);
      for (const r of list) roots.set(r.id, r);
      spec = goodSpec = keepOwners(kept.spec, ownable()); // owner refs of a character the host no longer lists may stay until its rows are deleted
      lastSaved = JSON.stringify(kept.spec); // read back as it was kept: nothing to write until it changes (a lost owner stays counted in its n)
      build();
      if (kept.lost > 0) { lostNote = S11.removed(kept.lost).trim(); shell.announcer.polite(lostNote); } // an owner the kept filter lost (a removed character, or a corporation: never stored) is said, not dropped silently
      mounted = true;
      client.send({ type: 'init', types: bufferOf(packs.typesBytes), universe: bufferOf(packs.universeBytes), timeZone: timeOpts().timeZone, timeBasis: timeOpts().basis, now: host.clock.now() });
      client.send(holdersMsg());
      client.send({ type: 'places', roots: list });
      client.send(prices.msg);
      sendScopes();
      sendQuery();
      showTab(shell.activeTab);
      syncLoader(true);
      void refreshHolders().catch(() => undefined); // a swap that came while this was reading
      if (pricesMissed) { pricesMissed = false; void refreshPrices().catch(() => undefined); } // Worth stayed on "Waiting for prices" for the session
    } catch { /* the panel stays empty; the next swap tries again */ } finally { mounting = false; }
  }

  function build(): void {
    compact = (doc as any).documentElement?.getAttribute?.('data-density') === 'compact';
    if (compact) shell.root.setAttribute('data-density', 'compact');
    client = new ListClient({ clock: host.clock, ...d.client });
    requests = new Requests(client);
    copier = createCopier({
      clock: host.clock, requestWindow: (gen, start, count, cols) => client.send({ type: 'window', gen, start, count, cols }),
      gen: () => queryGen, resultCount: () => lastResult?.count ?? 0, selectedCount: () => grid.selectedCount(), columns: () => visibleColumns(prefs),
      say: (t) => shell.announcer.polite(t), isDead: () => dead,
    });
    namer = createPlaceNamer({
      doc, host, store, root: shell.root, before: shell.announcer.region, roots, universe: () => packs?.universe ?? null, isDead: () => dead, refresh: () => refreshPlaces(),
    });
    pricer = createCustomPricer({
      doc, host, store, root: shell.root, before: shell.announcer.region, types: () => packs?.types ?? null, prices: () => prices, time: timeOpts, isDead: () => dead,
      refresh: () => refreshPrices(),
    });
    grid = createGrid(doc, {
      requestWindow: (start, count, cols) => client.send({ type: 'window', gen: queryGen, start, count, cols }),
      onSort,
      onCopy: (ranges) => { if (dropping === 0) void copier.copyRanges(ranges, d.copyLine); },
      onOpen: (index) => { const r = rowAt.get(index); if (r) { reprocess.close(false); syncNarrow(); void details.open(r.row); } },
      ...(d.addToStockpile ? { onMenu: (index: number, at: { x: number; y: number } | null) => openItemMenu(index, at) } : {}),
      onSetPrice: (index) => { const r = rowAt.get(index); if (r) void requests.details().detail(r.row).then((f) => { if (f && !dead) pricer.edit({ typeId: f.typeId, copy: f.copy }); }).catch(() => undefined); },
      onSelection: (n) => bar?.setReprocess(n > 0 ? reprocessBtn : null),
      announce: (t) => shell.announcer.polite(t),
    }, { columns: visibleColumns(prefs), compact, sort, clock: host.clock });
    bar = createFilterBar(doc, {
      count: grid.count,
      labels: { col: (c) => (c === null ? S08.anyColumn : (S06.columns[c as keyof typeof S06.columns] ?? c)), place: placeLabel },
      onAdd: () => openEntry(null), onAddAny: () => openEntry(null, true), onClear: clearFilters, onEdit: (ref) => openEntry(ref), onRemove: removeChip,
      onSave: openSave, onLoad: () => { void toggleLoadMenu(); },
    });
    reprocess = createReprocessPage({
      doc, store, body: main.parentNode, root: shell.root, before: shell.announcer.region, types: () => packs?.types ?? null,
      price: () => (prices ? priceCtxOf(prices, host.clock.now(), staleHours()) : null), time: timeOpts, isDead: () => dead,
    });
    // `Reprocess…` while rows are selected; the selection is read as the Export of the selection reads it
    // the button exists only after the mount, which holds the item pack and the price book: the panel never waits for either (no loading state is drawn)
    reprocessBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { void openReprocess().catch(() => undefined); } }, [S53.button]);
    bar.set(spec);
    viewbar = bar.viewbar;
    body = grid.root;
    search = createSearch(doc, { box: shell.searchBox, input: shell.searchInput }, {
      client: { search: runSearch }, announcer: shell.announcer, timers: host.clock, enterMode: settings.searchOnEnter === true, onToGrid: focusGrid,
    });
    // the basis controls in the toolbar, painted from the shared state
    if (d.basis) {
      const ctl = d.basis;
      const pv = createPricePrefs(doc, { onChoose: (b, h) => { void ctl.choose(b, h).catch(() => undefined); }, now: () => host.clock.now() });
      bar.setPrefs(pv.root);
      pv.render(ctl.state());
      disposers.push(ctl.subscribe(() => pv.render(ctl.state())));
      disposers.push(() => pv.close());
    }
    details = createDetails(doc, {
      body: main.parentNode, client: { ...marketClient(requests.details()), ship: fitOfShip },
      env: {
        staleHours, time: timeOpts, priceFetchedAt: () => prices?.msg.fetchedAt ?? null,
        customSetAt: (typeId, copy) => prices?.customSetAt.get(`${typeId}:${copy ? 'copy' : 'item'}`) ?? null,
      },
      // Show in tree and Only this item stay unwired: they need the filters
      host: {
        ...(d.addToStockpile ? { onAddToStockpile: (id: number, name: string, back?: () => unknown) => d.addToStockpile?.({ id, name }, back ?? ((doc as { activeElement?: unknown }).activeElement ?? null)) } : {}),
        onSetCustomPrice: (f) => pricer.edit({ typeId: f.typeId, copy: f.copy }), onCopy: (text) => { void copier.copyText(text); }, onGone: () => shell.announcer.polite(LIST_TEXT.detailGone),
      },
    });
    tree = createTree(doc, {
      client: requests.tree(),
      placeKind: (id) => roots.get(id)?.kind,
      // onShowInList stays unwired: Show in list sets a "Container is ..." condition and the filters are not built yet
      onTryAgain: (id) => { void d.tryAgainPlace?.(id).catch(() => undefined); },
      onNamePlace: (id) => { void namer.open(id).catch(() => undefined); },
      onReprocess: (key, label) => { void openReprocessNode(key, label).catch(() => undefined); },
      attention: (key) => {
        const m = /^o:(\d+)$/.exec(key);
        const h = m ? holders.find((x) => x.ownerId === Number(m[1]) && x.attention && x.dataAsOf !== null) : undefined;
        return h ? inSentence(h.dataAsOf!, timeOpts()) : null;
      },
    });
    loader = new ListLoader({ store, send: (m) => client.send(m), nextGen: requests.nextGen, onState: () => paintBody(), events });
    grid.setSort(sort);

    client.onMessage((m) => {
      if (m.type === 'result') onResult(m);
      else if (m.type === 'rows') {
        copier.rows(m);
        if (m.gen !== queryGen) return;
        m.rows.forEach((r, i) => rowAt.set(m.start + i, r));
        grid.setRows({ start: m.start, rows: m.rows });
      } else if (m.type === 'export-rows') exportWaits.get(`${m.gen}:${m.start}`)?.ok(m);
      else if (m.type === 'loaded') { if (shell.activeTab === 'tree') void tree.load(); }
      else if (m.type === 'error') {
        if (m.of === 'worth') return; // the Worth request was refused: the Worth page shows it, and its gen is not this page's
        if (m.gen === 0 && m.code === BAD_MESSAGE) return; // a state message (places, holders, prices, settings) was refused: the lists stay as they are
        if (m.text !== undefined && m.gen === queryGen && (m.code === 'pattern_invalid' || m.code === 'pattern_timeout')) { onFilterError(m); return; }
        // an export window of this gen fails its export; `internal` is how an export-rows fails, and the list stays as it is. Any other code is the
        // list's (a window, a re-run under the same gen): it still reaches the check below.
        if (failExports(m.gen) && m.code === ERR_INTERNAL) return;
        if (m.gen === 0 || m.gen === queryGen) { fatal = m.code; paintBody(); } // the Worker cannot list (its packs), or the query failed
      }
    });
    client.onBusy(() => grid.setStatus(statusOf()));
    client.onMode(() => d.setNote(client.statusText()));
    client.onReset(() => {
      requests.abortAll();
      failExports();
      loader.engineReset();
      lastResult = null;
      sendQuery();
      syncLoader(true);
    });
    host.settings.onChanged((c) => {
      if (dead || (c.key !== 'timeBasis' && c.key !== 'priceStaleHours')) return;
      void host.settings.get().then((s) => {
        settings = s;
        client.send({ type: 'settings', timeBasis: timeOpts().basis, staleHours: staleHours(), now: host.clock.now() });
        afterData();
      }).catch(() => undefined);
    });
    const RO = (globalThis as { ResizeObserver?: new (f: () => void) => { observe(n: unknown): void; disconnect(): void } }).ResizeObserver;
    if (RO) {
      // the grid's viewport is in the page on the Items tab only; the panel is there on every tab, so the Tree tab follows it
      const ro = new RO(() => { syncNarrow(); if (shell.activeTab === 'tree') fitTree(); else grid.resize(); });
      ro.observe(grid.vp);
      ro.observe(main);
      disposers.push(() => ro.disconnect());
    }
  }

  /** Below 480 px (the CSS container query of the full-width sheets) the focus of an opened details or reprocess panel starts on Back, not on the hidden Close. */
  function syncNarrow(): void {
    const w = Number((shell.root as { clientWidth?: number }).clientWidth);
    const on = w > 0 && w < NARROW_PX;
    details?.setNarrow(on);
    reprocess?.setNarrow(on);
  }

  /** The selected rows of the Items grid, read in windows, go to the reprocess panel. A read that fails (the list changed under it) opens nothing: the press is simply asked again (no board text exists for it). */
  async function openReprocess(): Promise<void> {
    const view = exportView();
    if (!view || view.selected === 0) return;
    const inputs = await readInputs(view.source(true));
    if (dead) return;
    details?.close();
    syncNarrow();
    await reprocess.open(inputs, selectionSubtitle(view.selected));
  }

  /** `Reprocess…` in the Tree toolbar: everything inside the selected node goes to the panel, which takes the place of the details panel as from Items. A node that is gone opens nothing. */
  async function openReprocessNode(key: string, label: string): Promise<void> {
    const inside = await requests.treeContents(key);
    if (dead || inside === null) return;
    details?.close();
    syncNarrow();
    await reprocess.open(inside.stacks.map(([typeId, quantity]) => ({ typeId, quantity })), S53.subtitleNode(label, fmtInt(inside.items), inside.items === 1));
  }

  /** Fails the export windows that wait (of `gen` only, when given); true when one did. */
  function failExports(gen?: number): boolean {
    const hit = [...exportWaits.values()].filter((w) => gen === undefined || w.gen === gen);
    for (const w of hit) w.fail(new Error(gen === undefined ? 'the list Worker was reset' : 'the list Worker could not read the rows'));
    return hit.length > 0;
  }
  /** One export window: rows `start .. start + count` of the query `gen`, answered by the Worker or failed after EXPORT_WAIT_MS. */
  function exportWindow(gen: number, start: number, count: number): Promise<RowsWindow> {
    return new Promise((resolve, reject) => {
      const key = `${gen}:${start}`;
      const timer = host.clock.setTimeout(() => done.fail(new Error('the list Worker did not answer')), EXPORT_WAIT_MS);
      const end = (): void => { host.clock.clearTimeout(timer); exportWaits.delete(key); };
      const done = { gen, ok(r: RowsWindow) { end(); resolve(r); }, fail(e: Error) { end(); reject(e); } };
      exportWaits.set(key, done);
      client.send({ type: 'export-rows', gen, start, count });
    });
  }
  /** The list on screen: the gen and length of the last result (not queryGen: a sort or filter in flight is not on screen yet), and the results so far. */
  const shownList = (): { gen: number; seen: number; count: number } => ({ gen: resultGen, seen: results, count: lastResult?.count ?? 0 });
  /**
   * The menu's view of the list on screen, read when the menu opens. At the pick, a newer result of the current query (a sort that landed, a load-end
   * run again under the same gen) is the list This view names: it is read again. Selected rows named a selection that result cleared: it fails with no
   * dialog. This view with a query in flight (a sort sent before the menu opened, no result yet at the pick) still names the list the menu opened on:
   * the save dialog opens, and the read then fails with `write` once a result has replaced that list. During the export, a window read after a newer result, or from a list of
   * another length or version, fails it (export.ts windowedSource): no file mixes lists.
   */
  function exportView(): ExportView | null {
    if (!mounted || dead || dropping > 0) return null;
    const items = shell.activeTab === 'items';
    const opened = shownList();
    return {
      canView: opened.count > 0,
      selected: items ? grid.selectedCount() : 0,
      source(selectedOnly) {
        const at = !selectedOnly && results !== opened.seen && resultGen === queryGen ? shownList() : opened;
        // a result before this window's answer (the Worker answers in order) is a new list: the window may be of it
        const rowsAt = async (s: number, n: number): Promise<RowsWindow> => {
          const w = await exportWindow(at.gen, s, n);
          if (results !== at.seen) throw new Error('the list changed');
          return w;
        };
        return windowedSource({
          tab: 'items', header: ITEMS_CSV_HEADER, listCount: at.count, rowsAt,
          ranges: results !== at.seen ? [] : selectedOnly ? (items ? grid.selectedRanges() : []) : (at.count > 0 ? [[0, at.count - 1]] : []),
        });
      },
      copy(onCopied) { if (items) void copier.copyRanges(clip(grid.selectedRanges(), MAX_COPY_ROWS), onCopied); },
    };
  }

  return {
    get mounted() { return mounted; },
    async start() {
      disposers.push(events.on(onEngineEvent));
      await mount();
    },
    refreshHolders: dropRemovedHolders,
    showTab,
    worthFeed: () => {
      if (!mounted) return null;
      const m = scope.members('worth');
      return m === null ? { client, holders } : { client, holders, scope: { mask: maskOf(m, holders, scope.corp('worth'))!, characters: scope.corp('worth') === null ? m.length : 0 } };
    },
    scope,
    openScope() { if (mounted) void scope.openMenu(shell.activeTab); },
    searchChanged() { if (mounted) search.changed(); },
    openColumns: openColumnsDialog,
    state: () => ({ dialogOpen: anyDialogOpen(), detailOpen: details?.isOpen === true || reprocess?.isOpen === true }),
    closeDialog() { reprocess?.closeDialog(); rowMenu?.close(); columnsDlg?.close(); entryDlg?.close(); namer?.close(); pricer?.close(); confirmDlg?.close(); saveDlg?.close(); menu?.close(); scope.close(); },
    openCustomPrices() { if (mounted) void pricer.openList().catch(() => undefined); },
    closeDetail() { if (reprocess?.isOpen) reprocess.close(); else details?.close(); },
    focusGrid() { if (mounted) focusGrid(); },
    exportView,
    refreshPrices,
    stop() {
      dead = true;
      failExports();
      for (const f of disposers.splice(0)) f();
      copier?.stop();
      grid?.stop();
      columnsDlg?.close();
      entryDlg?.close();
      namer?.close();
      pricer?.close();
      confirmDlg?.close();
      saveDlg?.close();
      menu?.close();
      scope.close();
      details?.close();
      reprocess?.close();
      loader?.close();
      client?.close();
    },
  };
}
