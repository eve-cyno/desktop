// App wiring: builds the engine client, store, adapters, importer, tree, editor and search session
// and offers the later pages one plain view-model: state() snapshots, subscribe(), and action methods. No DOM here. Pages read, call, re-read.
import type {
  CharactersNamespace, ClipboardNamespace, CommandsNamespace, DataApiNamespace, EsiNamespace, FilesNamespace, FitDamagePatternId, FitDamageWeights, SettingsNamespace, StorageNamespace,
} from '@eve-cyno/plugin-api';
import { api, createPermissionGate, optionalSeam, servicesPort, windowPort, type PermissionGate, type ServicesPort } from '../host.js';
import { buildflags } from '../buildflags.js';
import { createEngineClient, limitEngine } from '../engine/client.js';
import type { EngineClient, EngineFit, EngineMeta, EngineState, EsiFitting, ItemInfo, SkillInput } from '../engine/types.js';
import { createDataApiAdapter, type CopyOutcome as CommunityCopy, type DataApiAdapter, type ErrorOutcome, type RecheckOutcome } from '../adapters/dataapi.js';
import { createEsiAdapter, type CharState, type EsiAdapter, type OwnersResult, type RefreshProgress } from '../adapters/esi.js';
import { createFileAdapter } from '../adapters/file.js';
import { createPasteAdapter, type ChipResult } from '../adapters/paste.js';
import { backupDue } from '../logic/backup.js';
import { createHostBudget, meterHost, STARTUP_KEEP, type HostBudget } from '../logic/budget.js';
import { batchesOf, createIdleQueue } from '../logic/idle.js';
import { alsoInPlace, type AlsoInPlace } from '../logic/alsoin.js';
import { alsoInBadge, editAsDraft, findEsiSource, findFileSource, needsBaseChanged, needsRehash, originState, rehash, resolveBaseChanged } from '../logic/identity.js';
import { copyAttribution, copyEft, copyEfts, exportFits, type CopyOutcome, type ExportItem, type ExportSession } from '../logic/export.js';
import { createImporter, type DiffCounts, type ImportPlan, type Progress, type RunResult, type Target } from '../logic/importer.js';
import type { Badge, Draft, Folder, FitBody, LibraryRow, Origin, ParsedQuery, Run, SearchHit } from '../logic/model.js';
import { createSearchSession, type SearchSession, type SearchView } from '../logic/search.js';
import { plural } from '../logic/format.js';
import { t } from '../logic/strings.js';
import { createSelection, createTreeModel, type TreeModel } from '../logic/tree.js';
import { createEditor, type Editor } from '../logic/editor.js';
import { createSkillsAdapter, type OptionalSeam } from '../adapters/skills.js';
import { createSkillSource, type SkillSource } from '../logic/skillsource.js';
import { createClonesAdapter, type ClonesAdapter } from '../adapters/clones.js';
import { createImplantChoice, type ImplantChoiceService } from '../logic/implantchoice.js';
import { createImplantSets, type ImplantSetsApi } from '../logic/implantsets.js';
import { createImplantBonuses, type ImplantBonuses, type ImplantDetails } from '../logic/implantbonus.js';
import { loadHulls, type BatchFit, type HullRef } from '../logic/batch.js';
import { createRunner, type Runner } from '../logic/batchrun.js';
import { batchFitOf, createLibOps, type LibOps } from './libops.js';
import { createPrices, type Prices } from '../logic/prices.js';
import { createFlyAs, type FlyAs, type FlyColumn, type FlyStrip } from '../logic/flyas.js';
import { selectStore } from '../store/select.js';
import type { BackupSession, LibraryStore } from '../store/types.js';
import { DAMAGE_PATTERNS, defaultPrefs, dropAbsentCharacters, loadPrefs, savePrefs, validShares, type DamagePick, type Shares } from './prefs.js';
import { weightsOf } from '../logic/damagepick.js';
import { readSettings, type AppSettings } from './settings.js';
import { createAssist, type Assist } from './assist.js';
import { createAskClient, type AskClient } from './askclient.js';
import { createDock, type Dock } from './dock.js';

export interface AppDeps {
  engine: EngineClient;
  openStore(): Promise<LibraryStore | null>;
  characters?: Pick<CharactersNamespace, 'list'> & Partial<Pick<CharactersNamespace, 'open'>>;
  esi?: Pick<EsiNamespace, 'get'>;
  dataapi?: Pick<DataApiNamespace, 'tools' | 'call' | 'status'>;
  files?: Pick<FilesNamespace, 'openText' | 'saveText'>;
  clipboard?: Pick<ClipboardNamespace, 'subscribe' | 'onChanged'>;
  storage?: Pick<StorageNamespace, 'get' | 'set'>;
  settings: Pick<SettingsNamespace, 'get' | 'onChanged'>;
  commands?: Pick<CommandsNamespace, 'onCommand'>;
  visibility: { state(): 'visible' | 'hidden'; onChange(fn: (s: 'visible' | 'hidden') => void): void; onFocus?(fn: () => void): void };
  clock: { now(): number; setTimeout(fn: () => void, ms: number): number; clearTimeout(h: number | undefined): void };
  online(): boolean;
  copy(text: string): boolean;                               // the page copy (execCommand inside a click)
  now?: () => Date;
  newId?: () => string;
  formatTime?: (ms: number) => string;
  /** The plugin's view of the host's all-methods bucket: bulk loops (rehash, the badge pass, the fits: filter) wait for room in it before each body read. Absent: no wait. */
  budget?: HostBudget;
  /** The optional permissions (skills and implants scopes); absent: granted. host.ts optionalSeam(gate) in the page. */
  optional?: OptionalSeam;
  /** The host services port. Absent or inert (no AI Chat): the page never calls it and no handler runs. bootApp passes the real one; the handlers are registered by the page boot. */
  services?: Pick<ServicesPort, 'available' | 'call'>;
  /** The 1.22.0 window port: the listener is registered once, when the app is created (before the page serves or makes any service call). Absent (an older host): nothing. */
  window?: { onClosed(fn: () => void): void };
}

export interface StatusLine { n: number; esi: string; community: string; engine: string; text: string; demo: string | null }
export interface ImportState {
  kind: 'closed' | 'edit' | 'reading' | 'preview' | 'importing' | 'done' | 'cancelled' | 'diff';
  plan?: ImportPlan; summary?: string; linkedNote?: string | null; error?: string; invalid?: 'required' | 'too_long';
  progress?: Progress; result?: RunResult; diff?: DiffCounts & { message: string }; collectionId?: string;
}
/** Compare all: the fit's name and one column per character (from the Fly as cache). */
export interface CrossCompare { fitName: string; columns: FlyColumn[] }
export interface AppState {
  library: { kind: 'opening' | 'ready' | 'empty' | 'failed'; text: string };
  full: { text: string; action: string } | null;
  offline: boolean; fits: number; backend: 'host' | 'standin' | null;
  /** An ESI refresh runs (the Refresh button is disabled while it does; the spinner and text of the refresh follow). */
  refreshing: boolean;
  characters: { kind: 'notGranted' | 'none' | 'list'; text: string | null; list: Array<{ id: number; name: string; state: CharState }> };
  status: StatusLine;
  reminder: { text: string; backup: string; later: string } | null;
  picks: string[]; notice: string | null;
  /** Compare all: one fit across the characters that have results; page memory only, never stored. Absent/null: the normal compare. */
  cross?: CrossCompare | null;
  focus: 'tree' | 'editor' | 'search' | 'compare';
  importDialog: ImportState;
  chip: Extract<ChipResult, { kind: 'chip' }> | null;
  lastCharacter: number | null;
  search: { view: SearchView; community: ErrorOutcome | null };
}

export interface App {
  start(): Promise<void>; stop(): void; settled(): Promise<void>;
  state(): AppState; subscribe(fn: () => void): () => void;
  tree(): TreeModel | null; editor(): Editor | null;
  /** Pass-throughs for the editor pages: the engine (item names, module search, deltas, the Fly as line) and the row the editor shows (for its provenance). */
  engine(): EngineClient; editorRow(): LibraryRow | null;
  /** The session refs, the share gate, the scratch drafts, the proposals inbox and the evecyno.fit service of this page. Inert without AI Chat; views come later. */
  assist(): Assist;
  /** The ask client. Built with the app, calls nothing until a view calls its focus(); without AI Chat the field stays hidden and no service call is ever made. */
  ask(): AskClient;
  /** The proposals dock model (view only). Built with the app; idle (no engine call, no store read) until a proposal is stored or AI Chat answered askInfo ready. */
  dock(): Dock;
  /** The skill source: the chosen pilot of the numbers, its reading states and its engine input. Page memory only. */
  skills(): SkillSource;
  /** The implant choice: which implants every Fly as pilot is computed with. Page memory only. */
  implants(): ImplantChoiceService;
  /** The jump clones of a character, read on demand and held in page memory; a read looks at the clone choice afterwards. */
  clones(): ClonesAdapter;
  /** Re-authorise: opens Characters for that character. Without the host namespace nothing happens. */
  reauthorise(characterId: number): void;
  /** Open Characters: opens the host's Characters page for that character, without a re-sign-in. Without the host namespace nothing happens. */
  openCharacters(characterId: number): void;
  /** What implants give (API 1.21.0): the answers are cached in page memory only (never stored), cleared at start and stop and when the SDE changes. */
  implantBonuses(): ImplantBonuses;
  /** The rail's Details popover: the implants of the shown pilot, their bonuses, and the evaluation of the open fit without implants (idle priority, only while the popover is open). */
  implantDetails(): ImplantDetails;
  /** The custom implant sets (host store table `implant_sets`: type ids and a name). Null while the store is not open. A write that fails for space raises the library-full notice like a fit write. */
  implantSets(): ImplantSetsApi | null;
  /** The Implants menu of the strip: a control registers while it can be shown; `open()` opens the first one that is on the page (the Skills popover's Change…). False when none is. */
  implantsMenu(): { /** `open(true)` only asks whether the control is on the page. */ register(open: (probe?: boolean) => boolean): () => void; open(): boolean; canOpen(): boolean };
  /** The damage pattern of the EHP (ui:v1, one value for every window and restart); setDamagePattern stores it and computes the editor and Fly as again. */
  damagePattern(): DamagePick; setDamagePattern(id: DamagePick): void;
  /** The four shares of the custom split (kept when a preset is picked); setDamageCustom takes a valid split, picks Custom and computes again; an invalid one is ignored. */
  damageCustom(): Shares; setDamageCustom(shares: Shares): void;
  /** Compare: the found fit becomes a new Local draft (as Open draft makes it) and Compare opens with the open fit first and the draft second. False when no stored fit is open. */
  compareFound(fit: EngineFit): Promise<boolean>;
  /** The price of the open fit (the rail, Compare columns, the pairs for solve). Everything is off while `showPrices` is. Page memory only. */
  prices(): Prices;
  /** Fly as: the pilot strips of the editor and the library, the chosen pilot and the per-pilot results. Page memory only. */
  flyas(): FlyAs;
  /** The draft was made from an in-game fitting and its origins row is gone (two keyed reads). */
  originGone(draftId: string): Promise<boolean>;
  /**
   * "Replace '{old}'": the in-game fitting this row is, or the one a draft was made from. Only an exact match: the row's own ESI ref, or the draft's origins row whose
   * fitting id is still in that character's list (ids change on every in-game edit, and a Replace deletes the old fitting, so nothing is guessed). Null otherwise.
   */
  gameSource(rowId: string): Promise<{ characterId: number; fittingId: number; name: string } | null>;
  runCommand(id: string): void;
  expand(key: string): Promise<void>; collapse(key: string): void;
  togglePick(id: string): { picks: string[]; message: string | null }; clearPicks(): void;
  /** Picks all these fits at once (a Shift-click range): one emit, one write. */
  pickMany(ids: readonly string[]): void;
  /** Fly as, Compare all: compares the strip's fit across the characters that have results, from its cache. Ignored below two characters. */
  compareAcross(strip: FlyStrip, fitName: string): void;
  closeCross(): void;
  openRow(row: LibraryRow): Promise<void>;
  /** The save memory of the page (app/save.ts overlay), applied to every fittings read. Set once by the shell; absent until then. */
  setEsiOverlay(fn: (characterId: number, body: EsiFitting[]) => EsiFitting[]): void;
  refreshCharacter(id: number): Promise<void>; refreshAll(): Promise<void>; refreshKeyed(): Promise<void>;
  alsoIn(row: LibraryRow): Promise<Badge | null>;
  /** The other places that hold the same design, `limit` at a time; `total` is the count without this row, `cursor` asks for the next page. */
  alsoInList(row: LibraryRow, o: { limit: number; cursor?: string }): Promise<{ places: AlsoInPlace[]; total: number; cursor?: string }>;
  /** Start fit: a new empty draft of the hull opens in the editor and is saved to Drafts. */
  startFit(hull: { typeId: number; name: string }): void;
  /** Enter: opens the places above a stored row in the tree and gives its tree key (null when it is not shown). */
  revealRow(row: LibraryRow): Promise<string | null>;
  searchType(text: string): Promise<void>; searchSubmit(): Promise<void>;
  saveCommunity(fitId: string, target: 'community' | 'local'): Promise<{ kind: 'saved' | 'empty' | 'failed' }>;
  /** Open as draft: saves the community copy to Local and opens it (nothing opens when the copy was linked to a fit already stored). */
  openCommunityCopy(fitId: string): Promise<{ kind: 'saved' | 'empty' | 'failed' }>;
  /** The copy of a community fit (its preview). */
  fetchCopy(fitId: string): Promise<CommunityCopy>;
  /** A stored fit, row and body (Compare columns); null when it is gone. */
  loadFit(id: string): Promise<{ row: LibraryRow; body: FitBody | Draft } | null>;
  /** Delete from the tree (the delete was confirmed): the rows leave the store and the tree reloads. */
  deleteRows(ids: string[]): Promise<void>;
  importOpen(): Promise<void>; importRead(text: string): Promise<void>; importFile(): Promise<void>; importRun(target: Target): Promise<void>;
  importCancel(): void; importClose(): void; importChip(): Promise<void>; importDiff(collectionId: string): Promise<void>; importApply(): Promise<void>;
  copyEft(item: ExportItem): Promise<CopyOutcome>; copyEfts(items: readonly ExportItem[]): Promise<CopyOutcome>; copyAttribution(item: ExportItem): ReturnType<typeof copyAttribution>;
  exportFits(items: ExportItem[], suggestedName: string): Promise<ExportSession>;
  recheckCommunity(rowId: string): Promise<RecheckOutcome | { kind: 'missing' }>;                 // recheck a community fit at its source
  useTheirs(draftId: string): Promise<BaseChangedResult>; keepMine(draftId: string): Promise<BaseChangedResult>; keepBoth(draftId: string): Promise<BaseChangedResult>;   // resolve "Base changed"
  backup(): Promise<BackupSession>; restore(): Promise<'done' | 'cancelled'>; reminderLater(): void;
  /** Library operations: folders, Move to folder, Rename, the sources of Convert. */
  ops(): LibOps;
  /** The batch runner over the store, and what a page that comes back needs to find the runs of an earlier page. */
  batchRunner(): Runner;
  batchRecoverable(): { runs(): Promise<Run[]>; attach(run: Run): Promise<{ folder: Folder; fits: BatchFit[]; hulls: HullRef[] } | null> };
  /** Every hull of the engine's list (the hull picker and Convert targets); empty when the engine cannot answer. Read once, kept while the page lives. */
  hulls(): Promise<HullRef[]>;
}

/** 'missing': the draft, its base or its origin is gone, so nothing was changed. `ids`: the draft ids written (keepBoth: the draft, then the copy). */
export type BaseChangedResult = { kind: 'done'; ids: string[] } | { kind: 'missing' } | { kind: 'failed' };

const IDLE_VIEW: SearchView = { state: 'idle', query: { words: [] }, notApplied: [], groups: [], communityPrompt: null, notice: null, unchecked: 0, uncheckedText: null };
const PAGE = 500;
const MB = 1048576;
const codeOf = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;
/** Engine errors that mean the engine is not there, stopped or too slow: an import then says so instead of reporting that nothing could be read. */
const ENGINE_DOWN = new Set(['absent', 'unavailable', 'timeout']);

const OWNERS_START_WAIT_MS = 1_500;

/**
 * The damage pattern (ui:v1, plugin-owned) rides on every evaluate, solve and jobStart (one value everywhere: the "as flown" EHP of a result and the baseline of the table
 * must agree); uniform is the engine's default and is not sent; a caller's own pattern wins.
 */
function withDamagePattern(base: EngineClient, pick: () => { pattern: DamagePick; custom: Shares }): EngineClient {
  /** The pick as engine options: a preset id, or the weights of the custom split (never both); uniform is the default and is not sent; a caller's own pattern or weights win. */
  const withPattern = <O extends { damagePattern?: FitDamagePatternId; damageWeights?: FitDamageWeights }>(options: O | undefined): O | undefined => {
    const { pattern, custom } = pick();
    if (pattern === 'uniform' || options?.damagePattern !== undefined || options?.damageWeights !== undefined) return options;
    return (pattern === 'custom' ? { ...options, damageWeights: weightsOf(custom) } : { ...options, damagePattern: pattern }) as O;
  };
  const evaluate: EngineClient['evaluate'] = (fit, skills, options, p) => base.evaluate(fit, skills, withPattern(options), p);
  const solve: EngineClient['solve'] = (p, pr) => base.solve({ ...p, ...optionsOf(withPattern(p.options)) }, pr);
  const jobStart: EngineClient['jobStart'] = (spec) => base.jobStart({ ...spec, ...optionsOf(withPattern(spec.options)) });
  return new Proxy(base, { get: (t, k) => (k === 'evaluate' ? evaluate : k === 'solve' ? solve : k === 'jobStart' ? jobStart : Reflect.get(t, k)) });          // everything else is the engine itself (state, listeners, test controls)
}
/** `{ options }` when there are some, else nothing: a request without options stays without the key. */
const optionsOf = <O>(options: O | undefined): { options?: O } => (options === undefined ? {} : { options });

export function createApp(deps: AppDeps): App {
  const { clock } = deps;
  const engine = withDamagePattern(deps.engine, () => ({ pattern: prefs.damagePattern, custom: prefs.damageCustom }));
  const now = deps.now ?? ((): Date => new Date(clock.now()));
  const newId = deps.newId ?? ((): string => globalThis.crypto.randomUUID());
  const formatTime = deps.formatTime ?? ((ms: number): string => new Date(ms).toISOString().slice(11, 16));
  const listeners = new Set<() => void>();
  let esiOverlay: ((characterId: number, body: EsiFitting[]) => EsiFitting[]) | null = null;
  const pending = new Set<Promise<unknown>>();
  const afterRead = new Set<Promise<unknown>>();            // work that follows an ESI read: the list swap's reload and Base changed
  const settingsHandlers: Array<(c: { key: string }) => void> = [];

  let store: LibraryStore | null = null;
  let shownRow: LibraryRow | null = null;                   // the row the editor was opened with, replaced by each saved row (the first edit of a read-only fit makes a draft row)
  let tree: TreeModel | null = null; let editor: Editor | null = null; let session: SearchSession | null = null;
  let esi: EsiAdapter | null = null;
  let setsApi: ImplantSetsApi | null = null;                // the custom sets over the open store (one queue per store object; the library-full notice on a write that is refused for space)
  const menuOpeners = new Set<(probe?: boolean) => boolean>();
  const characterRefs = (): Array<{ id: number; name: string }> => (owners.kind === 'list' ? owners.characters.map((c) => ({ id: c.id, name: c.name })) : []);
  const clonesRaw = createClonesAdapter({ ...(deps.esi ? { esi: deps.esi } : {}), ...(deps.optional ? { optional: deps.optional } : {}) });
  const implantChoice = createImplantChoice({ engine, clones: clonesRaw, characters: characterRefs });
  const clones: ClonesAdapter = { ...clonesRaw, read: async (id) => { const r = await clonesRaw.read(id); implantChoice.check(); return r; } };   // look at the clone choice after every read
  const implantBonuses = createImplantBonuses(engine);
  /** One body for every button that opens Characters: a host that is gone or a rejected open is swallowed. */
  const openReauthorise = (characterId: number): void => { try { void deps.characters?.open?.({ characterId, reauth: true })?.catch(() => undefined); } catch { /* the host is gone: nothing to open */ } };
  const skillSource = createSkillSource({
    implants: implantChoice,
    adapter: createSkillsAdapter({ ...(deps.esi ? { esi: deps.esi } : {}), ...(deps.optional ? { optional: deps.optional } : {}), engine }),
    characters: () => (owners.kind === 'list' ? owners.characters.map((c) => ({ id: c.id, name: c.name })) : []), formatTime, engine,
    reauthorise: (id) => { openReauthorise(id); },
    onPick: (id) => { if (!startPick) { setLast(id); persist(); } },        // the Skills menu names the last character too, not only a tree expand or refresh
  });
  const assist = createAssist({
    services: deps.services ?? { available: async () => ({}) }, engine, skills: skillSource, characters: characterRefs, now, newId, reload: () => reload(),
  });
  deps.window?.onClosed(() => { assist.windowClosed(); });      // windows close => every share ends; AI Chat learns through its next call
  const askClient = createAskClient({
    services: { call: (p) => (deps.services?.call ? deps.services.call(p) : Promise.reject(Object.assign(new Error('Services are not available.'), { code: 'unavailable' }))) },
    assist, ...(deps.storage ? { storage: deps.storage } : {}), now: () => clock.now(),
  });
  let startPick = false;                                    // the start applies the last character itself: that is not a pick
  const flyAs = createFlyAs({ engine, source: skillSource, formatTime, characters: () => (owners.kind === 'list' ? owners.characters.map((c) => ({ id: c.id, name: c.name })) : []),
    /** The plugin API (^1.18) has no characters event, so the Fly as strip asks again when it opens. A failed read keeps the list (esi.owners answers notGranted then). */
    refreshCharacters: async () => {
      if (!esi || (owners.kind !== 'list' && owners.kind !== 'none')) return;
      const r = await esi.owners({ maxWaitMs: 0 });
      if (r.kind !== 'list' && r.kind !== 'none') return;
      const was = owners.kind === 'list' ? owners.characters : [];
      const now = r.kind === 'list' ? r.characters : [];
      if (now.length === was.length && now.every((c, k) => c.id === was[k]!.id && c.name === was[k]!.name)) return;
      owners = r; tree?.setCharacters(now); emit();
    } });
  let library: AppState['library'] = { kind: 'opening', text: t('fm.lb.2.sr') };
  let full: AppState['full'] = null; let fits = 0;
  let owners: OwnersResult = { kind: 'none', id: 'fm.lb.4', text: t('fm.lb.4') };
  let cfg: AppSettings = { communitySearch: true, autoRefreshEsi: 30, backupReminderDays: null, defaultSkills: 'allV', showPrices: false };
  let keyed = false; let reminder: AppState['reminder'] = null; let later = false;
  let notice: string | null = null; let focus: AppState['focus'] = 'tree';
  let dlg: ImportState = { kind: 'closed' }; let abort: AbortController | null = null;
  let chip: AppState['chip'] = null;
  let communityOutcome: ErrorOutcome | null = null; let lastDataApi: string | null = null;
  const prefs = defaultPrefs();
  const dock = createDock({
    assist, ask: askClient, engine, skills: skillSource, store: () => store, characters: characterRefs, formatTime, now: () => clock.now(),
    pinned: () => prefs.dockPinned === true, setPinned: (on) => { if (on) prefs.dockPinned = true; else delete prefs.dockPinned; persist(false, true); },
    newId: () => newId(), hulls: () => app.hulls(), reload: () => reload(),
    openDraft: async (rowId) => { const got = await app.loadFit(rowId); if (got !== null) await app.openRow(got.row); },
  });
  const selection = createSelection();
  const checked = new Set<string>();
  let cross: CrossCompare | null = null;                       // Compare all: page memory only
  const idle = createIdleQueue();
  /** Bulk work asks before each body read: a read is a host call that the engine's idle wait (limitEngine) does not see. */
  const bulk = (): Promise<void> => deps.budget?.room(1) ?? Promise.resolve();
  const unsubs: Array<() => void> = [];

  // The adapters read the settings themselves: a read that fails gives them the manifest defaults, never a rejection.
  const settingsGet = (): Promise<Record<string, unknown>> => deps.settings.get().catch(() => ({ communitySearch: true, autoRefreshEsi: 30 }));
  const prices: Prices = createPrices({
    clock, enabled: () => cfg.showPrices, appraise: (lines) => dataApi.appraise(lines),
    itemInfo: async (ids) => engine.itemInfo(ids),
  });
  const dataApi: DataApiAdapter = createDataApiAdapter({ ...(deps.dataapi ? { dataapi: deps.dataapi } : {}), settings: { get: settingsGet }, clock, online: deps.online, pace: bulk });
  const files = createFileAdapter({ ...(deps.files ? { files: deps.files } : {}) });
  const paste = createPasteAdapter({ ...(deps.clipboard ? { clipboard: deps.clipboard } : {}) });

  const emit = (): void => { flyAs.check(); for (const fn of [...listeners]) fn(); };
  function track<T>(p: Promise<T>): Promise<T> {
    pending.add(p);
    void p.then(() => pending.delete(p), () => pending.delete(p));
    return p;
  }
  async function settled(): Promise<void> { while (pending.size > 0) await Promise.allSettled([...pending]); }
  let patternWrites = 0;                                    // picks whose write has not landed; a sync from storage waits for them
  const persist = (pattern = false, pin = false): void => {
    if (pattern) patternWrites++;
    void track(savePrefs(deps.storage, { ...prefs, picks: selection.picks() }, { pattern, pin }).finally(() => { if (pattern) patternWrites--; }));
  };

  // ---- the store as every module sees it: item names and hull data on the way in, library-full on the way out -------------------------------------------

  const infoCache = new Map<number, ItemInfo>();
  async function infoFor(ids: number[]): Promise<Map<number, ItemInfo>> {
    const missing = [...new Set(ids)].filter((id) => !infoCache.has(id));
    if (missing.length > 0) {
      try { for (const [id, info] of await engine.itemInfo(missing)) infoCache.set(id, info); } catch { /* no engine: rows keep what they have */ }
    }
    return infoCache;
  }
  async function enrich<E extends { row: LibraryRow; body: FitBody; names?: string[] }>(entries: E[]): Promise<E[]> {
    const ids = entries.flatMap((e) => [e.body.fit.hullTypeId, ...e.body.fit.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])),
      ...e.body.fit.drones.map((d) => d.typeId), ...e.body.fit.cargo.map((c) => c.typeId)]);
    const info = await infoFor(ids);
    return entries.map((e) => {
      const hull = info.get(e.body.fit.hullTypeId);
      const row = e.row.hullName === '' && hull ? { ...e.row, hullName: hull.name, hullClass: hull.group } : e.row;
      if (e.names) return { ...e, row };
      const f = e.body.fit;
      const names = [...new Set([...f.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId])), ...f.drones.map((d) => d.typeId), ...f.cargo.map((c) => c.typeId)]
        .flatMap((id) => { const n = info.get(id)?.name; return n === undefined ? [] : [n]; }))];
      return { ...e, row, names };
    });
  }
  function setFull(e: unknown): void {
    const x = e as { used?: number; quota?: number };
    const used = Math.round((x.used ?? 0) / MB);
    const text = store?.backend === 'standin' || x.quota === undefined ? t('fm.lb.19.standin', { used }) : t('fm.lb.19', { used, quota: Math.round(x.quota / MB) });
    full = { text, action: t('fm.lb.19.act.backup') };
  }
  const write = async <R>(fn: () => Promise<R>): Promise<R> => {
    try { const r = await fn(); if (full) { full = null; emit(); } return r; }
    catch (e) { if (codeOf(e) === 'full') { setFull(e); emit(); } throw e; }
  };
  function guard(raw: LibraryStore): LibraryStore {
    const w = Object.create(raw) as LibraryStore;
    w.put = (entries) => write(async () => raw.put(await enrich(entries as Array<{ row: LibraryRow; body: FitBody; owner: null; names?: string[] }>)));
    w.replaceCharacterList = (id, entries, asOf) => write(async () => raw.replaceCharacterList(id, await enrich(entries), asOf));
    return w;
  }

  async function allRows(q: { root?: LibraryRow['root']; ownerKey?: string; collectionId?: string; folderId?: string | null }): Promise<LibraryRow[]> {
    const out: LibraryRow[] = []; let cursor: string | undefined;
    do {
      const page = await store!.rows({ ...q, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
      out.push(...page.rows); cursor = page.cursor;
    } while (cursor !== undefined);
    return out;
  }

  // ---- library state, reload ----------------------------------------------------------------------------------------------------------------------

  /** The stored mark of the open draft ("the fit it came from changed at its source", set by a re-import) reaches the open document, so its banner shows. */
  async function syncOpenDraft(): Promise<void> {
    const open = editor?.doc();
    if (!editor || !store || !open || shownRow === null || shownRow.id !== open.rowId || shownRow.kind !== 'draft' || shownRow.badges.some((b) => b.kind === 'baseChanged')) return;
    const body = await store.body(open.rowId);
    if (body !== null && 'baseChanged' in body && body.baseChanged === true) { const row = editor.markBaseChanged(open.rowId); if (row !== null) shownRow = row; }
  }

  let chain: Promise<void> = Promise.resolve();
  function reload(): Promise<void> {
    chain = chain.then(async () => {
      if (!store) return;
      const c = await store.counts();
      fits = Object.values(c.root).reduce((a, b) => a + b, 0);
      if (library.kind !== 'failed') library = fits === 0 ? { kind: 'empty', text: t('fm.lb.empty.title') } : { kind: 'ready', text: '' };
      await tree?.init(c);
      await syncOpenDraft();
      await refreshReminder();
      await session?.refresh().catch(() => undefined);   // the search results follow the library
    }).catch(() => undefined).then(() => { dock.recheck(); emit(); });
    return track(chain);
  }
  async function refreshReminder(): Promise<void> {
    reminder = null;
    const days = cfg.backupReminderDays;
    if (store?.backend === 'standin' && days !== null && days > 0 && fits > 0 && !later) {
      const due = backupDue((await store.stats()).lastBackup, now(), days);
      if (due.due) reminder = { text: due.days === null ? t('fm.lb.21.never') : t('fm.lb.21', { days: due.days }), backup: t('fm.lb.21.act.backup'), later: t('fm.lb.21.act.later') };
    }
  }

  // ---- Base changed after an ESI refresh --------------------------------------------------------------------------------------------------

  async function markBaseChanged(characterId: number): Promise<void> {
    const origins = (await store!.origins.list()).filter((o) => o.characterId === characterId);
    if (origins.length === 0) return;
    const [list, local] = await Promise.all([allRows({ root: 'characters', ownerKey: `char:${characterId}` }), allRows({ root: 'local' })]);
    const marked: Array<{ row: LibraryRow; body: Draft; owner: null }> = [];
    for (const origin of origins) {
      const row = local.find((r) => r.id === origin.id && r.kind === 'draft');
      const body = row ? (await store!.body(row.id)) as Draft | null : null;
      if (!row || !body || body.baseChanged) continue;
      const current = findEsiSource(list, origin, row);          // ESI ids change on every in-game edit: id, then content, then name
      if (!needsBaseChanged(body, origin, current)) continue;
      marked.push({ row: { ...row, badges: [...row.badges, { kind: 'baseChanged', text: t('fm.bd.baseChanged') }] }, body: { ...body, baseChanged: true }, owner: null });
    }
    if (marked.length > 0) await store!.put(marked);
  }
  // The figure of the status line changes at most about once a second (a live region announces each change); the end is shown at once.
  const PROGRESS_MS = 1000;
  let shownProgress: RefreshProgress | null = null; let progressAt = 0; let progressTimer: number | undefined;
  function onProgress(p: RefreshProgress | null): void {
    if (p === null) { clock.clearTimeout(progressTimer); progressTimer = undefined; shownProgress = null; progressAt = 0; emit(); return; }
    const wait = progressAt + PROGRESS_MS - clock.now();
    if (shownProgress === null || wait <= 0) { shownProgress = p; progressAt = clock.now(); emit(); return; }
    if (progressTimer === undefined) {
      progressTimer = clock.setTimeout(() => {
        progressTimer = undefined;
        const now = esi?.progress() ?? null;
        if (now === null) return;
        shownProgress = now; progressAt = clock.now(); emit();
      }, wait);
    }
  }

  function onEsiState(id: number, s: CharState): void {
    if (s.kind === 'live' || s.kind === 'zero') {
      const p = track((async () => { if (s.kind === 'live') await markBaseChanged(id); await reload(); })().catch(() => undefined));
      afterRead.add(p); void p.then(() => afterRead.delete(p));
    } else emit();
  }

  /** An editor save: a row the open tree holds is swapped in place (no node is read again); a new row, or one that moved, reloads the tree. */
  async function afterSave(row: LibraryRow, body: FitBody): Promise<void> {
    try {
      const [{ row: stored }] = await enrich([{ row, body }]);              // the row as the guarded put wrote it (hull name and class filled)
      if (tree && await tree.updateRows([stored!])) { emit(); return; }
    } catch { /* fall back to the reload */ }
    await reload();
  }

  // ---- engine version change: drop badges, redo hashes ---------------------------------------------------------------

  const ownerOf = (r: LibraryRow): number | null => { const m = /^char:(\d+)$/.exec(r.ownerKey); return m ? Number(m[1]) : null; };
  const ROOTS: Array<LibraryRow['root']> = ['characters', 'corporation', 'alliance', 'community', 'local'];
  const everyRow = async (): Promise<LibraryRow[]> => (await Promise.all(ROOTS.map((root) => allRows({ root })))).flat();
  /** The hashVersion for which a pass found no stale row. A ready transition then reads nothing; a row saved without a hash (editor persist) or a version change clears it. */
  let verifiedAt: number | null = null;
  /**
   * Rehash what is not at `hashVersion` (a new rule, or rows saved while the engine could not hash); resolves with the number of rows written.
   * The write checks each row again: only a row still equal to the snapshot is written. The check and the write are two store calls, not one transaction: a row that
   * changes between them can still be overwritten by its rehashed copy, but the editor's own save runs through the same store and bumps updatedAt, and the next pass hashes again.
   */
  async function rehashPass(hashVersion: number): Promise<number> {
    if (verifiedAt === hashVersion) return 0;
    let written = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = (await everyRow()).filter((r) => needsRehash(r, hashVersion));
      if (rows.length === 0) { verifiedAt = hashVersion; return written; }
      const snap = new Map(rows.map((r) => [r.id, r]));
      const entries: Array<{ row: LibraryRow; body: FitBody }> = [];
      for (const row of rows) { await bulk(); const body = await store!.body(row.id); if (body) entries.push({ row, body }); }
      const origins0 = await store!.origins.list();
      const done = await idle.run(async () => rehash(entries, engine, origins0), 'idle');
      const now0 = new Map((await everyRow()).map((r) => [r.id, r]));
      const same = (id: string): boolean => { const a = snap.get(id)!; const c = now0.get(id); return !!c && c.hash === a.hash && c.updatedAt === a.updatedAt && c.hashVersion === a.hashVersion; };
      const fresh = done.entries.filter((e) => same(e.row.id));
      for (const o of done.origins) {
        const was = origins0.find((x) => x.id === o.id); const cur = await store!.origins.get(o.id);
        if (was && cur && cur.baseHash === was.baseHash) await store!.origins.put(o, o.characterId);
      }
      await store!.put(fresh.map((e) => ({ row: e.row, body: e.body, owner: ownerOf(e.row) })));
      written += fresh.length;
      if (fresh.length === done.entries.length) return written;       // a row that changed meanwhile is read and hashed again from its new content
    }
    return written;
  }
  let rehashChain: Promise<number> = Promise.resolve(0);
  const rehashStored = (hashVersion: number): Promise<number> => { rehashChain = rehashChain.then(() => rehashPass(hashVersion)); return rehashChain; };
  /**
   * Start and engine ready: rows saved while the engine could not hash (PENDING_HASH_VERSION) and rows of an older rule get their hash now. The real client knows its meta
   * only after info() or a first validate/evaluate result, so it is asked once when it has none. The tree reloads only when a row was written.
   */
  function rehashNow(): void {
    if (!store || (engine.state() !== 'ready' && engine.state() !== 'starting')) return;
    void track((async () => {
      let m = engine.meta();
      if (!m) { try { await engine.info(); } catch { return; } m = engine.meta(); }
      if (!m || engine.state() !== 'ready') return;
      const n = await rehashStored(m.hashVersion).catch(() => 0);
      if (n > 0) await reload();
      scheduleBadges();
    })().catch(() => undefined));
  }
  function onMetaChange(meta: EngineMeta): void {
    checked.clear(); badgeRetried.clear();
    for (const f of tree?.flatten() ?? []) if (f.node?.row) tree!.setDoesNotFit(f.node.row.id, false);
    void track(rehashStored(meta.hashVersion).catch(() => undefined).then(() => reload()).then(() => { scheduleBadges(); }));
    emit();
  }

  // ---- community recheck, Base changed resolution --------------------------------------------------------------------------------------------------

  async function findRow(id: string): Promise<LibraryRow | null> {
    for (const root of ['community', 'local'] as const) { const r = (await allRows({ root })).find((x) => x.id === id); if (r) return r; }
    return null;
  }
  async function recheckCommunity(rowId: string): Promise<RecheckOutcome | { kind: 'missing' }> {
    const row = await findRow(rowId);
    const ref = row?.provenance.ref;
    const body = row ? await store!.body(row.id) : null;
    if (!row || !body || ref?.kind !== 'dataapi') return { kind: 'missing' };
    const out = await dataApi.recheck(ref.fitId, row.provenance.sourceName ?? '');
    lastDataApi = out.kind;
    if (out.kind === 'gone') {
      if (!row.badges.some((b) => b.kind === 'noLongerListed')) {
        await store!.put([{ row: { ...row, badges: [...row.badges, { kind: 'noLongerListed', text: out.badge }] }, body, owner: null }]);
        await reload();
      }
      notice = out.text;
    } else if (out.kind === 'listed') {
      await store!.put([{ row: { ...row, badges: row.badges.filter((b) => b.kind !== 'noLongerListed'), provenance: out.provenance }, body, owner: null }]);
      await reload();
    }
    emit();
    return out;
  }
  /** The current row and body the draft came from, or null when that is gone (ESI: by character, then id, content, name; file: inside its collection; else the exact ref in any root). */
  async function sourceFor(row: LibraryRow, body: Draft, origin: Origin | null): Promise<{ row: LibraryRow; body: FitBody } | null> {
    let r: LibraryRow | null = null;
    if (origin) r = findEsiSource(await allRows({ root: 'characters', ownerKey: `char:${origin.characterId}` }), origin, row);
    else if (body.derivedFrom) {
      const from = body.derivedFrom;
      if (from.ref.kind === 'file') r = findFileSource(await allRows({ collectionId: from.ref.collectionId }), { ref: from.ref, baseHash: from.baseHash }, row.name);
      else {
        const want = JSON.stringify(from.ref);
        for (const root of ['community', 'local', 'corporation', 'alliance'] as const) {
          r = (await allRows({ root })).find((x) => x.id !== row.id && JSON.stringify(x.provenance.ref) === want) ?? null;
          if (r) break;
        }
      }
    }
    const b = r ? await store!.body(r.id) : null;
    return r && b ? { row: r, body: b } : null;
  }
  async function resolveDraft(choice: 'useTheirs' | 'keepMine' | 'keepBoth', draftId: string): Promise<BaseChangedResult> {
    const row = (await allRows({ root: 'local' })).find((r) => r.id === draftId && r.kind === 'draft');
    const body = row ? (await store!.body(draftId)) as Draft | null : null;
    if (!row || !body) return { kind: 'missing' };
    const origin: Origin | null = await store!.origins.get(draftId);
    const source = await sourceFor(row, body, origin);
    if (!source && choice !== 'keepMine') return { kind: 'missing' };          // Keep mine needs no source content
    try {
      const res = resolveBaseChanged(choice, { draft: { row, body }, origin, source, now: now().toISOString(), newId });
      await store!.put(res.entries.map((e) => ({ row: e.row, body: e.body, owner: null })));
      for (const o of res.origins) await store!.origins.put(o, o.characterId);
      if (!source && origin) await store!.origins.remove(draftId);               // the in-game fit is gone: no link left to flag again
      await reload();
      return { kind: 'done', ids: res.entries.map((e) => e.row.id) };
    } catch { emit(); return { kind: 'failed' }; }
  }

  // ---- row badges at idle priority -------------------------------------------------------------------------------------------------------------

  /** What the tree's badges were last checked under (they follow the Skills choice, never the Fly as pilot): a changed input checks every row again. */
  let badgeInput = '';
  /** Rows whose check failed once: the next pass retries them once (no loop inside a pass); a second failure leaves the row unbadged. */
  const badgeRetried = new Set<string>();
  function scheduleBadges(): void {
    if (!tree || engine.state() !== 'ready') return;
    const skills = skillSource.choiceInput();
    const sig = JSON.stringify(skills);
    if (sig !== badgeInput) {                                          // another Skills choice (or its snapshot): the old answers are not valid
      badgeInput = sig; checked.clear(); badgeRetried.clear();
      for (const f of tree.flatten()) if (f.node?.row) { tree.setDoesNotFit(f.node.row.id, false); tree.setCannotFly(f.node.row.id, false); }
    }
    const rows = tree.flatten().flatMap((f) => (f.node?.row && f.node.row.kind === 'fit' ? [f.node.row] : [])).filter((r) => !checked.has(`${r.id}:${r.hash}`));
    for (const r of rows) checked.add(`${r.id}:${r.hash}`);
    void track((async () => {
      for (const batch of batchesOf(rows, 5)) {
        await Promise.all(batch.map(async (row) => {
          const key = `${row.id}:${row.hash}`;
          try {
            await idle.run(async () => {
              await bulk();
              const body = await store!.body(row.id);
              if (!body) return;                                               // no stored body: nothing to check, not a failure
              const v = await engine.validate(body.fit, skills, 'idle');
              if (JSON.stringify(skillSource.choiceInput()) !== sig) return;      // the choice changed while this was running: its answer is not shown
              const hard = v.violations.filter((x) => x.severity === 'hard');
              tree!.setCannotFly(row.id, hard.some((x) => x.code === 'skill'));
              tree!.setDoesNotFit(row.id, hard.length > 0);
            }, 'idle');
          } catch {                                                            // refused (rate_limited) or unavailable: the row has no answer
            if (!badgeRetried.has(key)) { badgeRetried.add(key); checked.delete(key); }   // the next pass tries it once more; a second failure leaves it without a badge (never a wrong one)
          }
        }));
      }
      emit();
    })());
  }

  // ---- tree actions ---------------------------------------------------------------------------------------------------------------------------------

  const setLast = (id: number): void => { prefs.lastCharacter = id; };
  async function expandKey(key: string): Promise<void> {
    if (!tree || !tree.node(key)) return;
    const m = /^owner:char:(\d+)$/.exec(key);
    if (m && esi) {
      const id = Number(m[1]); setLast(id);
      if (esi.state(id).kind === 'notRead') { await esi.read(id, 'expand'); await Promise.allSettled([...afterRead]); }
    }
    await tree.expand(key);
    if (!prefs.expanded.includes(key)) prefs.expanded.push(key);
    persist(); scheduleBadges(); emit();
  }

  // ---- search ---------------------------------------------------------------------------------------------------------------------------------------

  /**
   * `fits:<character>`: the rows that character can fly, from the Fly as cache (one canUse and one evaluate per fit, idle priority). A name that is not exactly one granted
   * character (exact, else a unique part of it) or a character whose skills are not held gives null. A row without a stored body (a community hit not saved here) cannot be
   * checked and does not pass; a row whose check answers null does not pass either. Both are counted in `unchecked` (the count line of the search), each row once; a row that cannot fly (false) is not. Nothing is stored; the name stays in the page.
   */
  async function fitsFilter(name: string, rows: LibraryRow[]): Promise<{ pass: ReadonlySet<string>; unchecked: number; uncheckedIds: ReadonlySet<string> } | null> {
    const chars = owners.kind === 'list' ? owners.characters : [];
    const exact = chars.filter((c) => c.name.toLowerCase() === name);
    const hit = exact.length === 1 ? exact : exact.length > 1 ? [] : chars.filter((c) => c.name.toLowerCase().includes(name));
    if (hit.length !== 1 || skillSource.access() !== 'granted') return null;
    const id = hit[0]!.id;
    if (skillSource.snapshot(id) === null) return null;
    const pass = new Set<string>();
    let tried = 0; let answered = 0; const uncheckedIds = new Set<string>();
    for (const row of rows) {
      if (row.kind === 'fit' || row.kind === 'draft') await bulk();
      const body = row.kind === 'fit' || row.kind === 'draft' ? await store!.body(row.id).catch(() => null) : null;
      if (!body) { uncheckedIds.add(row.id); continue; }
      tried++;
      const ok = await flyAs.canFly(body.fit, id);
      if (ok === null) { uncheckedIds.add(row.id); continue; }
      answered++;
      if (ok) pass.add(row.id);
    }
    return tried > 0 && answered === 0 ? null : { pass, unchecked: uncheckedIds.size, uncheckedIds };       // every check failed (engine down): it cannot tell
  }

  function communityRow(h: { fitId: string; ship: string; name: string; tags: string[]; provenance: LibraryRow['provenance'] }): SearchHit {
    const stamp = now().toISOString();
    return {
      id: `dataapi/${h.fitId}`, score: 1,
      row: {
        id: `dataapi/${h.fitId}`, root: 'community', ownerKey: `src:${h.provenance.sourceName ?? 'Community'}`, folderId: null, name: h.name, hullTypeId: 0, hullName: h.ship, hullClass: '',
        tags: h.tags, hash: '', hashVersion: 0, designKey: `dataapi:${h.fitId}`, kind: 'fit', badges: [], provenance: h.provenance, createdAt: stamp, updatedAt: stamp,
      },
    };
  }
  async function community(q: ParsedQuery): Promise<SearchHit[]> {
    const out = await dataApi.search(q);
    lastDataApi = out.kind;
    communityOutcome = out.kind === 'results' ? null : out;
    return out.kind === 'results' ? out.hits.map(communityRow) : [];
  }

  // ---- import dialog --------------------------------------------------------------------------------------------------------------------------------

  let imp: ReturnType<typeof createImporter> | null = null;
  const setDlg = (d: ImportState): void => { dlg = d; emit(); };
  const stopRead = (): void => { readAbort?.abort(); readAbort = null; };
  /** The read that is running (dialog on `reading`): Cancel aborts it. */
  let readAbort: AbortController | null = null;
  async function readText(text: string): Promise<void> {
    readAbort?.abort();
    const ac = new AbortController(); readAbort = ac;
    setDlg({ kind: 'reading' });
    let r: Awaited<ReturnType<NonNullable<typeof imp>['read']>>;
    // An engine that is absent, stopped or slow says so; any other failure keeps the nothing-could-be-read text. Either way the dialog is not left on 'reading'.
    try { r = await imp!.read(text, { signal: ac.signal }); } catch (e) {
      if (ac.signal.aborted) return;                         // Cancel (or a newer read) took over the dialog
      readAbort = null;
      setDlg({ kind: 'edit', error: ENGINE_DOWN.has((e as { code?: string } | null)?.code ?? '') ? t('fm.ed.5.lists') : t('fm.im.7') }); return;
    }
    if (ac.signal.aborted) return;
    readAbort = null;
    if (!r.ok) { setDlg({ kind: 'edit', error: r.message }); return; }
    setDlg({ kind: 'preview', plan: r.plan, summary: r.plan.summary, linkedNote: r.plan.linkedNote });
  }

  /** Why a run failed: the library is full (set by the write guard), the store is not open, or the fits could not be saved. */
  function failedText(code: string): string {
    if (code === 'full' && full) return full.text;
    return code === 'unavailable' ? t('fm.lb.20') : t('fm.im.14');
  }

  // ---- commands -------------------------------------------------------------------------------------------------------------------------------------

  function runCommand(id: string): void {
    switch (id) {
      case 'fm.open': focus = 'tree'; break;
      case 'fm.import': void track(app.importOpen()); return;
      case 'fm.search': focus = 'search'; break;
      case 'fm.compare':
        if (selection.canCompare()) { focus = 'compare'; notice = null; } else notice = selection.hint() ?? t('fm.cp.1');
        break;
      default: return;
    }
    emit();
  }

  // ---- state ----------------------------------------------------------------------------------------------------------------------------------------

  function status(): StatusLine {
    const states = owners.kind === 'list' && esi ? owners.characters.map((c) => esi!.state(c.id).kind) : [];
    const ok = states.filter((k) => k === 'live' || k === 'zero').length; const r = states.filter((k) => k === 'reauth').length;
    const prog = esi?.progress() ?? null;                                                    // the count shown is the coalesced one (shownProgress), the first one is always shown
    const shown = prog === null ? null : (shownProgress ?? prog);
    const esiText = shown !== null
      ? (r > 0 ? t(plural(r, { one: 'fm.st.1.esi.reading.reauth.one', other: 'fm.st.1.esi.reading.reauth' }) as 'fm.st.1.esi.reading.reauth', { done: shown.done, total: shown.total, r }) : t('fm.st.1.esi.reading', { done: shown.done, total: shown.total }))
      : r > 0 ? t(plural(r, { one: 'fm.st.1.esi.reauth.one', other: 'fm.st.1.esi.reauth' }) as 'fm.st.1.esi.reauth', { ok, r }) : t('fm.st.1.esi', { ok });
    const paused = dataApi.pausedFor();
    const communityText = !cfg.communitySearch || !deps.dataapi ? t('fm.st.1.community.off') : paused > 0 ? t('fm.st.1.community.paused', { s: paused })
      : keyed ? t('fm.st.1.community.key') : t('fm.st.1.community.trial');
    const es: EngineState = engine.state();
    const engineText = es === 'ready' ? t('fm.st.1.engine.ready') : es === 'starting' ? t('fm.st.1.engine.starting') : t('fm.st.1.engine.stopped');   // absent shows as stopped
    return {
      n: fits, esi: esiText, community: communityText, engine: engineText, demo: engine.meta()?.demo ? t('fm.st.demo') : null,
      text: t('fm.st.1', { n: library.kind === 'opening' ? '…' : fits,   // N: the count is not known before the library is read: never "0 fits"
        esi: esiText, community: communityText, engine: engineText }),
    };
  }

  function state(): AppState {
    const list = owners.kind === 'list' && esi ? owners.characters.map((c) => ({ id: c.id, name: c.name, state: esi!.state(c.id) })) : [];
    return {
      library, full, fits, backend: store?.backend ?? null, refreshing: (esi?.progress() ?? null) !== null,
      offline: !!esi && esi.offline() && !deps.online() && (lastDataApi === null || lastDataApi === 'offline'),
      characters: { kind: owners.kind, text: owners.kind === 'list' ? null : owners.text, list },
      status: status(), reminder, picks: selection.picks(), notice, cross, focus, importDialog: dlg, chip, lastCharacter: prefs.lastCharacter,
      search: { view: session?.view() ?? IDLE_VIEW, community: communityOutcome },
    };
  }

  // ---- start ----------------------------------------------------------------------------------------------------------------------------------------

  /** `ids`: what characters.list() returned, null when it failed (then nothing is dropped, and the stored keys stay even when their nodes cannot open now). */
  async function restore(ids: number[] | null): Promise<void> {
    const loaded = await loadPrefs(deps.storage);
    const saved = ids === null ? loaded : dropAbsentCharacters(loaded, ids);
    if (ids === null) prefs.expanded = [...saved.expanded];
    prefs.lastCharacter = saved.lastCharacter; prefs.damagePattern = saved.damagePattern; prefs.damageCustom = saved.damageCustom; if (saved.dockPinned === true) prefs.dockPinned = true; else delete prefs.dockPinned;
    dock.refresh();                                                              // the pin came from storage: the dock model changed without an event
    for (const key of saved.expanded) await expandKey(key);
    for (const id of saved.picks) if (await store!.body(id)) selection.toggle(id);
    const node = saved.lastFit === null ? undefined : tree!.node(`fit:${saved.lastFit}`);
    if (node?.row) { shownRow = node.row; await editor!.openRow(node.row); prefs.lastFit = node.row.id; }
    persist();
  }

  /** The character list failed at the start (busy host): it is asked again, with the full backoff, after these waits; the tree gets the characters when it arrives. */
  const LATE_OWNERS_MS = [3_000, 15_000, 60_000];
  let lateTimer: number | undefined;
  function lateOwners(k: number): void {
    const ms = LATE_OWNERS_MS[k];
    if (ms === undefined || !esi) return;
    clock.clearTimeout(lateTimer);
    lateTimer = clock.setTimeout(() => {
      lateTimer = undefined;
      void track((async () => {
        const r = await esi!.owners();
        if (r.kind === 'notGranted' && r.id === 'fm.lb.3.fail') { lateOwners(k + 1); return; }
        owners = r;
        tree?.setCharacters(r.kind === 'list' ? r.characters : r.kind === 'none' ? [] : null);
        await reload(); emit();
      })().catch(() => undefined));
    }, ms);
  }

  /** DP: one value for every window. Re-reads ui:v1 and takes its damagePattern; reads only, it never writes (no loop between windows). */
  async function syncDamagePattern(): Promise<void> {
    if (!deps.storage || patternWrites > 0) return;                                          // a pick of this window is on its way to storage: the old stored value must not come back over it
    const kept = await loadPrefs(deps.storage);
    if (patternWrites > 0 || (kept.damagePattern === prefs.damagePattern && kept.damageCustom.every((x, i) => x === prefs.damageCustom[i]))) return;   // (a pick made while the read ran)
    prefs.damagePattern = kept.damagePattern; prefs.damageCustom = kept.damageCustom;
    editor?.refresh(); flyAs.invalidate(); emit();
  }

  async function start(): Promise<void> {
    flyAs.start(); skillSource.start(); clones.start(); implantBonuses.start();          // every character's skills are read again at the page start
    unsubs.push(engine.onState((s) => { if (s === 'ready') rehashNow(); emit(); }));
    deps.settings.onChanged((c) => {
      void track((async () => {
        cfg = await readSettings(deps.settings);
        if (c.key === 'backupReminderDays') later = false;
        if (c.key === 'showPrices') prices.notify();                                           // the rail and Compare ask again
        for (const h of settingsHandlers) h(c);
        await refreshReminder(); emit();
      })());
    });
    deps.commands?.onCommand((c) => runCommand(c.id));
    cfg = await readSettings(deps.settings);
    let ids: number[] | null = [];
    if (deps.characters) { try { ids = (await deps.characters.list()).map((c) => c.id); } catch { ids = null; } }          // never purge or clean on a failed read
    let opened: LibraryStore | null = null;
    try { opened = await deps.openStore(); } catch { opened = null; }
    if (!opened) {
      library = { kind: 'failed', text: t('fm.lb.20') };
      if (ids && deps.storage) {                                 // with or without a store, the remembered character ids follow characters.list()
        const kept = await loadPrefs(deps.storage); prefs.damagePattern = kept.damagePattern; prefs.damageCustom = kept.damageCustom; const clean = dropAbsentCharacters(kept, ids);
        if (JSON.stringify(clean) !== JSON.stringify(kept)) await savePrefs(deps.storage, clean);
      }
      emit(); return;
    }
    store = guard(opened); setsApi = null;
    try { if (ids) await store.purgeAbsentOwners(ids); } catch { /* a purge that fails leaves the rows for the next start */ }
    const assistStart = assist.start(store);                     // loads and prunes the proposals inbox beside the owners read below; registers and calls nothing

    esi = createEsiAdapter({
      ...(deps.esi ? { esi: deps.esi } : {}), ...(deps.characters ? { characters: deps.characters } : {}),
      engine, store, settings: { get: settingsGet, onChanged: (h) => { settingsHandlers.push(h); } }, visibility: deps.visibility, clock, formatTime,
      overlay: (id, body) => esiOverlay === null ? body : esiOverlay(id, body),
    });
    owners = await esi.owners({ maxWaitMs: OWNERS_START_WAIT_MS });                 // the app start does not hold on a busy host: a failed list is asked again in the background (lateOwners)
    await assistStart;
    assist.markReady();                                          // the service answers from here on (labels and names are known); the reload and restore below need not finish first
    unsubs.push(esi.onState(onEsiState));
    unsubs.push(esi.onProgress(onProgress));
    unsubs.push(prices.onChange(() => emit()));
    unsubs.push(engine.onMetaChange(onMetaChange));
    tree = createTreeModel({ store, characters: owners.kind === 'list' ? owners.characters : owners.kind === 'none' ? [] : null, runs: () => store!.runs.list(), now });
    imp = createImporter({ engine, store, now: () => now().toISOString(), newId });
    editor = createEditor({
      engine, clock, newId, loadBody: (id) => store!.body(id), skills: () => skillSource.input(), stamp: () => (prefs.damagePattern === 'custom' ? `custom:${prefs.damageCustom.join('/')}` : prefs.damagePattern),
      async persist(e) {
        await store!.put([{ row: e.row, body: e.body, owner: null }]); if (e.origin) await store!.origins.put(e.origin, e.origin.characterId);
        if (e.row.hashVersion !== engine.meta()?.hashVersion) verifiedAt = null;                    // saved without a real hash: the next ready transition rehashes it
        if (editor?.doc()?.rowId === e.row.id) shownRow = e.row;                                      // only the open document: a flush on switching or a re-save names a document that is no longer shown
        void track(afterSave(e.row, e.body));
      },
    });
    unsubs.push(skillSource.onChange(() => { editor?.refresh(); scheduleBadges(); }));
    deps.visibility.onChange((v) => { if (v === 'visible') void track(syncDamagePattern()); });   // plugin pages never turn hidden (backgroundThrottling:false), so only the return to visible acts
    deps.visibility.onFocus?.(() => { void track(syncDamagePattern()); });                      // the host has no storage event: another window's pick is read when this one is shown or focused again
    // `owner:<character name>` becomes the row's owner key (the logic lower-cases the value); a name the list does not know stays as typed. No collection label list exists at this seam.
    session = createSearchSession({
      store, community, communityEnabled: () => cfg.communitySearch,
      resolveOwner: (v) => { const c = (owners.kind === 'list' ? owners.characters : []).find((x) => x.name.toLowerCase() === v); return c ? `char:${c.id}` : null; },
      fits: fitsFilter,
    });
    library = { kind: 'ready', text: '' };
    if (owners.kind === 'notGranted' && owners.id === 'fm.lb.3.fail') lateOwners(0);
    await reload();
    await restore(ids);
    // a new editor opens with the last character's skills when the setting says so. Only the id is kept (ui:v1); the levels are read again, never stored.
    const last = prefs.lastCharacter;
    if (cfg.defaultSkills === 'lastCharacter' && last !== null && owners.kind === 'list' && owners.characters.some((c) => c.id === last)) { startPick = true; try { skillSource.select({ kind: 'character', characterId: last }); } finally { startPick = false; } }
    rehashNow();
    paste.onChip((c) => { chip = c; emit(); });
    void paste.start().catch(() => undefined);
    void track(esi.start().catch(() => undefined));              // settled() also waits for the stored read times to be loaded
    void app.refreshKeyed();
    emit();
  }

  type Saved = { kind: 'saved' | 'empty' | 'failed'; row?: LibraryRow };
  /** Saves the community copy of a fit to `target`; the row comes back when it was stored. `asDraft`: a Local Draft derived from the copy (Open as draft). Never rejects. */
  async function saveCopy(fitId: string, target: 'community' | 'local', asDraft = false): Promise<Saved> {
    try { return await saveCopyInner(fitId, target, asDraft); } catch { emit(); return { kind: 'failed' }; }
  }
  async function saveCopyInner(fitId: string, target: 'community' | 'local', asDraft: boolean): Promise<Saved> {
    const out = await dataApi.fetchCopy(fitId);
    lastDataApi = out.kind;
    if (out.kind !== 'copy') { communityOutcome = out.kind === 'gone' ? null : out; emit(); return { kind: 'failed' }; }
    const parsed = (await engine.parse(out.eft)).fits[0];
    if (!parsed) return { kind: 'empty' };
    const id = newId(); const stamp = now().toISOString(); const h = await engine.hash(parsed.fit);
    const provenance: LibraryRow['provenance'] = target === 'community' || asDraft ? out.provenance : { ...out.provenance, source: 'local', ref: { kind: 'local', id } };
    const row: LibraryRow = {
      id, root: target === 'community' || asDraft ? 'community' : 'local', ownerKey: target === 'community' || asDraft ? `src:${out.provenance.sourceName ?? 'Community'}` : 'local', folderId: null, name: out.name || parsed.name,
      hullTypeId: parsed.fit.hullTypeId, hullName: '', hullClass: '', tags: out.tags, hash: h.hash, hashVersion: h.hashVersion, designKey: h.designKey,
      kind: 'fit', badges: [], provenance, createdAt: stamp, updatedAt: stamp,
    };
    const body: FitBody = { id, name: row.name, description: '', fit: parsed.fit, unresolved: parsed.unresolved.map((u) => ({ line: u.text })), comments: parsed.comments };
    const entry = asDraft ? editAsDraft({ row, body }, stamp, id) : { row, body };      // a draft keeps author, source and licence; derivedFrom holds the community ref and hash
    try {
      await store!.put([{ row: entry.row, body: entry.body, owner: null }]);
    } catch { emit(); return { kind: 'failed' }; }
    await reload();
    return { kind: 'saved', row: entry.row };
  }

  let hullsMemo: Promise<HullRef[]> | null = null;
  let runner: Runner | null = null;
  /** The runner is made on first use: the store opens after the shell mounts. */
  /** The runner writes drafts, the run and its folder straight to the store; each write reloads the tree and the counts, so a page of results shows when it lands, not after a page reload. */
  const runnerOf = (): Runner => (runner ??= createRunner({
    engine, now, newId,
    store: {
      runs: { ...store!.runs, put: async (v, o) => { await store!.runs.put(v, o); await reload(); } },
      folders: { ...store!.folders, put: async (v, o) => { await store!.folders.put(v, o); await reload(); }, remove: async (id) => { await store!.folders.remove(id); await reload(); } },
      put: async (e) => { const r = await store!.put(e); await reload(); return r; },
      rows: (q) => store!.rows(q),
    },
  }));
  const ops = createLibOps({
    store: () => store!, newId, rows: (q) => allRows(q), reload: () => reload(), loadFit: (id) => app.loadFit(id),
    rowChanged: (id, patch) => { editor?.rowChanged(id, patch); }, ownerOf, now: () => now(),
  });
  const app: App = {
    start: () => track(start()), settled, state,
    assist: () => assist,
    ask: () => askClient,
    dock: () => dock,
    skills: () => skillSource,
    implants: () => implantChoice, clones: () => clones,
    implantBonuses: () => implantBonuses,
    implantDetails: () => ({
      ids: () => skillSource.input().implants ?? [],
      bonuses: implantBonuses,
      // the input of the rail (skillSource.input(), as the editor evaluates) minus its implants: one evaluation, idle, for the open popover
      evaluateWithout: (fit) => { const { implants: _drop, ...rest } = skillSource.input(); return engine.evaluate(fit, rest as SkillInput, undefined, 'idle'); },
    }),
    implantSets() {
      if (store === null) return null;
      const raw = store.implantSets;
      setsApi ??= createImplantSets({ store: { ...raw, put: (v, o) => write(() => raw.put(v, o)) } });
      return setsApi;
    },
    implantsMenu: () => ({
      register(open) { menuOpeners.add(open); return () => { menuOpeners.delete(open); }; },
      open() { for (const f of [...menuOpeners]) if (f()) return true; return false; },
      canOpen() { for (const f of [...menuOpeners]) if (f(true)) return true; return false; },
    }),
    openCharacters(characterId) { try { void deps.characters?.open?.({ characterId })?.catch(() => undefined); } catch { /* the host is gone: nothing to open */ } },
    reauthorise(characterId) { openReauthorise(characterId); },
    damagePattern: () => prefs.damagePattern,
    setDamagePattern(id) {
      if ((id !== 'custom' && !DAMAGE_PATTERNS.includes(id)) || id === prefs.damagePattern) return;
      prefs.damagePattern = id; persist(true);
      editor?.refresh(); flyAs.invalidate();                                                   // the EHP on screen belongs to the old pattern
      emit();
    },
    damageCustom: () => prefs.damageCustom,
    setDamageCustom(shares) {
      if (!validShares(shares) || (prefs.damagePattern === 'custom' && shares.every((x, i) => x === prefs.damageCustom[i]))) return;
      prefs.damageCustom = [shares[0], shares[1], shares[2], shares[3]]; prefs.damagePattern = 'custom'; persist(true);
      editor?.refresh(); flyAs.invalidate(); emit();
    },
    async compareFound(found) {
      const from = shownRow; const ed = editor;
      if (from === null || ed === null || ed.state() !== 'open') return false;
      if (ed.doc()?.rowId !== from.id) return false;                                           // the open document is not the shown row (a new fit before its first save, or pasted text with no row): nothing is adopted over it
      if (!(await ed.adoptFit(found)).ok) return false;
      await ed.settled();
      const draft = shownRow;                                                                  // the save of the draft names it (the editor's onSaved)
      if (draft === null || draft.id === from.id) return false;
      for (const id of selection.picks()) selection.toggle(id);
      selection.toggle(from.id); selection.toggle(draft.id);
      cross = null; notice = null; focus = 'compare'; persist(); emit();                       // the compare of two fits replaces a Compare all view that was up
      return true;
    },
    prices: () => prices,
    flyas: () => flyAs,
    stop() { cross = null; dock.stop(); askClient.stop(); assist.stop(); prices.stop(); clock.clearTimeout(progressTimer); progressTimer = undefined; clock.clearTimeout(lateTimer); lateTimer = undefined; flyAs.stop(); skillSource.stop(); implantChoice.stop(); implantBonuses.stop(); clones.stop(); esi?.stop(); editor?.dispose(); for (const u of unsubs.splice(0)) u(); },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    async originGone(draftId) {
      const b = await store!.body(draftId);
      return b !== null && 'reason' in b && originState(b, await store!.origins.get(draftId)) === 'gone';
    },
    async gameSource(rowId) {
      if (!store || rowId === '') return null;
      try {
        const row = (await store.rowsByIds([rowId]))[0];
        if (row === undefined) return null;
        const own = row.provenance.ref;
        if (own.kind === 'esi') return { characterId: own.characterId, fittingId: own.fittingId, name: row.name };
        if (row.kind !== 'draft') return null;
        const origin = await store.origins.get(rowId);
        if (origin === null) return null;
        const found = (await allRows({ root: 'characters', ownerKey: `char:${origin.characterId}` }))
          .find((r) => r.provenance.ref.kind === 'esi' && r.provenance.ref.characterId === origin.characterId && r.provenance.ref.fittingId === origin.fittingId);
        return found === undefined ? null : { characterId: origin.characterId, fittingId: origin.fittingId, name: found.name };
      } catch {
        return null;
      }
    },
    tree: () => tree, editor: () => editor, engine: () => engine, editorRow: () => shownRow,
    runCommand,
    expand: (key) => track(expandKey(key)),
    collapse(key) { tree?.collapse(key); prefs.expanded = prefs.expanded.filter((k) => k !== key); persist(); emit(); },
    compareAcross(strip, fitName) {
      const columns = strip.comparison();
      if (columns.length < 2) return;
      cross = { fitName, columns }; focus = 'compare'; notice = null; emit();
    },
    closeCross() { if (cross === null) return; cross = null; focus = 'tree'; emit(); },
    togglePick(id) { const r = selection.toggle(id); notice = r.message; persist(); emit(); return { picks: r.picks, message: r.message }; },
    clearPicks() { selection.clear(); notice = null; persist(); emit(); },
    pickMany(ids) { const r = selection.addMany(ids); notice = r.message; persist(); emit(); },
    async openRow(row) { shownRow = row; await editor?.openRow(row); prefs.lastFit = row.id; focus = 'editor'; persist(); emit(); },
    setEsiOverlay(fn) { esiOverlay = fn; },
    async refreshCharacter(id) { setLast(id); persist(); await esi?.read(id, 'refresh'); await settled(); },
    async refreshAll() { await esi?.readAll('refresh'); await settled(); },
    async refreshKeyed() { try { keyed = (await deps.dataapi?.status())?.keyed ?? false; } catch { keyed = false; } emit(); },
    async alsoIn(row) { return alsoInBadge(row, await store!.designCounts([row.designKey])); },
    async alsoInList(row, o) {
      const mine: LibraryRow[] = []; let cursor = o.cursor; let total = 0;
      while (mine.length < o.limit) {                                   // this row is on one page at most: a short page asks again
        const page = await store!.rows({ designKey: row.designKey, limit: o.limit - mine.length, ...(cursor === undefined ? {} : { cursor }) });
        total = page.total; cursor = page.cursor;
        mine.push(...page.rows.filter((r) => r.id !== row.id));
        if (cursor === undefined) break;
      }
      const known = { folders: await store!.folders.list(), collections: await store!.collections.list(), characters: owners.kind === 'list' ? owners.characters.map((c) => ({ id: c.id, name: c.name })) : [] };
      return { places: mine.map((r) => alsoInPlace(r, known)), total: Math.max(0, total - 1), ...(cursor === undefined ? {} : { cursor }) };
    },
    startFit(hull) { editor?.newFit(hull.typeId, hull.name, { save: true }); emit(); },
    async revealRow(row) { if (tree === null) return null; const key = await tree.reveal(row); emit(); return key; },

    async searchType(text) { await session?.type(text); emit(); },
    async searchSubmit() {
      if (!session) return;
      communityOutcome = null;
      const p = session.submit(); emit();
      await p; emit();
    },
    async saveCommunity(fitId, target) { const r = await saveCopy(fitId, target); return { kind: r.kind }; },
    async openCommunityCopy(fitId) {
      const r = await saveCopy(fitId, 'local', true);
      if (r.kind === 'saved' && r.row && await store!.body(r.row.id)) await app.openRow(r.row);
      return { kind: r.kind };
    },
    fetchCopy: (fitId) => dataApi.fetchCopy(fitId),
    async loadFit(id) {
      const body = await store!.body(id);
      if (!body) return null;
      let row = tree?.node(`fit:${id}`)?.row ?? null;
      if (!row) for (const root of ['local', 'community', 'corporation', 'alliance', 'characters'] as const) { row = (await allRows({ root })).find((r) => r.id === id) ?? null; if (row) break; }
      return row ? { row, body } : null;
    },
    ops: () => ops,
    batchRunner: () => ({ begin: (i) => runnerOf().begin(i), attach: (...a) => runnerOf().attach(...a), closeRun: (r) => runnerOf().closeRun(r) }),
    batchRecoverable: () => ({
      runs: () => store!.runs.list(),
      async attach(run) {
        const folder = await store!.folders.get(run.folderId);
        if (folder === null) return null;
        const fits: BatchFit[] = [];
        const rows = new Map((await store!.rowsByIds(run.refs)).map((r) => [r.id, r]));                       // one read for all rows, then one body each: never a scan of the library per fit
        for (const ref of run.refs) { const row = rows.get(ref); const body = row === undefined ? null : await store!.body(ref); if (row !== undefined && body !== null) fits.push(batchFitOf(row, body)); }
        const want = new Set(run.hulls);
        return { folder, fits, hulls: (await app.hulls()).filter((h) => want.has(h.typeId)) };
      },
    }),
    hulls() {
      hullsMemo ??= loadHulls(engine).then((list) => { if (list.length === 0) hullsMemo = null; return list; }, () => { hullsMemo = null; return []; });
      return hullsMemo;
    },
    async deleteRows(ids) {
      const ended = editor?.discard(ids);                           // before the remove: an open deleted fit must not be saved back
      if (shownRow !== null && ids.includes(shownRow.id)) shownRow = null;
      if (prefs.lastFit !== null && ids.includes(prefs.lastFit)) { prefs.lastFit = null; persist(); }
      try {
        if (ended !== undefined) await track(ended);                // a save that already runs (it waits on the hash) ended: its write cannot come after the remove
        await track(store!.remove(ids));
      } catch (e) { editor?.undiscard(ids); throw e; }              // the rows are still in the library: a reopened one must save its edits
      const picked = ids.filter((id) => selection.has(id));
      for (const id of picked) selection.toggle(id);                // a deleted fit must not stay a Compare pick
      if (picked.length > 0) { notice = null; persist(); }
      await reload();
    },

    async importOpen() { setDlg({ kind: 'edit' }); },
    importRead: (text) => track(readText(text)),
    async importFile() {
      const r = await files.open();
      if (r.kind === 'text') await readText(r.text);
      else if (r.kind === 'error') setDlg({ kind: 'edit', error: r.message ?? t(r.code === 'not_permitted' ? 'fm.im.file.notPermitted' : 'fm.im.6') });
    },
    async importRun(target) {
      const plan = dlg.plan;
      if (!plan) return;
      abort = new AbortController();
      setDlg({ ...dlg, kind: 'importing' });
      const res = await track(imp!.run(plan, target, { signal: abort.signal, onProgress: (p) => setDlg({ ...dlg, kind: 'importing', progress: p }) }));
      abort = null;
      const reloaded = res.status === 'invalid' ? null : track(reload());      // started (and tracked) before the dialog state is emitted, so a listener's settled() waits for it
      if (res.status === 'invalid') setDlg({ kind: 'preview', plan, summary: plan.summary, linkedNote: plan.linkedNote, invalid: res.reason });
      else if (res.status === 'failed') setDlg({ kind: 'preview', plan, summary: plan.summary, linkedNote: plan.linkedNote, error: failedText(res.error.code) });
      else setDlg({ kind: res.status === 'done' ? 'done' : 'cancelled', result: res });
      if (reloaded !== null) await reloaded;
    },
    importCancel() {
      if (abort) abort.abort();
      else { stopRead(); if (dlg.kind !== 'closed') setDlg({ kind: 'closed' }); }
    },
    importClose() { stopRead(); setDlg({ kind: 'closed' }); },
    async importChip() { const c = chip; chip = null; if (!c) return; setDlg({ kind: 'edit' }); await readText(c.text); },
    async importDiff(collectionId) {
      if (!dlg.plan) return;
      const d = await imp!.diff(collectionId, dlg.plan);
      setDlg({ ...dlg, kind: 'diff', diff: d, collectionId });
    },
    async importApply() {
      if (!dlg.plan || !dlg.collectionId) return;
      const collectionId = dlg.collectionId;
      let counts;
      try { counts = await track(imp!.apply(collectionId, dlg.plan)); } catch (e) {
        // The apply stopped half way (the rows are rolled back or converge on a second Apply): say why, stay on the diff and show what the library holds now.
        const code = typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : 'unknown';   // no code is not "unavailable" (that says the store is closed): failedText answers the could-not-save text
        setDlg({ ...dlg, kind: 'diff', error: failedText(code) });
        await reload();
        return;
      }
      setDlg({ kind: 'done', collectionId, diff: { ...counts, message: '' } });
      await reload();
    },

    copyEft: (item) => copyEft({ engine, page: { copy: deps.copy } }, item),
    copyEfts: (items) => copyEfts({ engine, page: { copy: deps.copy } }, items),
    copyAttribution: (item) => copyAttribution({ page: { copy: deps.copy } }, item),
    exportFits(items, suggestedName) {
      if (!deps.files) return Promise.reject(Object.assign(new Error('no files namespace'), { code: 'unavailable' }));
      return exportFits({ engine, files: deps.files }, items, { suggestedName });
    },
    async backup() {
      const s = await store!.backup();
      return {
        get kind() { return s.kind; }, get total() { return s.total; }, get done() { return s.done; },
        async next() { const r = await s.next(); if (r === 'done') { later = false; void track(refreshReminder().then(emit)); } return r; },
      };
    },
    recheckCommunity: (rowId) => track(recheckCommunity(rowId)),
    useTheirs: (id) => track(resolveDraft('useTheirs', id)), keepMine: (id) => track(resolveDraft('keepMine', id)), keepBoth: (id) => track(resolveDraft('keepBoth', id)),
    async restore() { const r = await store!.restore(); await reload(); return r; },
    reminderLater() { later = true; reminder = null; emit(); },
  };
  return app;
}

/** The fake engine of a development build; null when the file is not in the folder (a shipped build), which leaves the real client (it reports the engine as absent without a namespace). */
async function loadFakeEngine(): Promise<EngineClient | null> {
  try { return (await import('../engine/fake.js')).createFakeEngine(); } catch { return null; }
}

/** The page copy: a hidden textarea and execCommand('copy'). The textarea takes the focus while it lives, so the element that had it gets it back (the opener stays the keyboard position). */
export function pageCopy(doc: Document | null): (text: string) => boolean {
  return (text) => {
    if (!doc) return false;
    const back = doc.activeElement as HTMLElement | null;
    const box = doc.createElement('textarea'); box.value = text; doc.body.appendChild(box); box.select();
    let ok = false;
    try { ok = doc.execCommand('copy'); } catch { ok = false; }
    box.remove();
    back?.focus();
    return ok;
  };
}

/** The page's entry: real host namespaces, the real engine (the fake only in development builds without one), the store the build allows. */
export async function bootApp(gate: PermissionGate = createPermissionGate()): Promise<App> {
  const budget = createHostBudget();                       // one per page: the host's bucket is per plugin and the page before this one may have emptied it
  const h = meterHost(api(), budget);                      // every namespace call of the page is counted; bulk work waits for room (logic/budget.ts)
  const hasEngine = !!(h as unknown as { fit?: unknown }).fit;
  const engine: EngineClient = limitEngine((buildflags.fakeEngine && !hasEngine ? await loadFakeEngine() : null) ?? createEngineClient({ namespace: () => (h as unknown as { fit?: unknown }).fit }), { budget });
  const doc = typeof document === 'undefined' ? null : document;
  const refuse = (): Promise<never> => Promise.reject(Object.assign(new Error('no files namespace'), { code: 'unavailable' }));
  const files = h.files ?? { openText: refuse, saveText: refuse };
  await gate.ready;                                        // the optional items are known before the first read
  return createApp({
    engine, budget, optional: optionalSeam(gate),
    openStore: () => selectStore({ hostDb: h.db, pace: () => budget.room(1, STARTUP_KEEP), standin: buildflags.standin, idb: (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB, files, engine }),
    ...(h.characters ? { characters: h.characters } : {}), ...(h.esi ? { esi: h.esi } : {}), ...(h.dataapi ? { dataapi: h.dataapi } : {}), files,
    ...(h.clipboard ? { clipboard: h.clipboard } : {}), ...(h.storage ? { storage: h.storage } : {}), settings: h.settings, ...(h.commands ? { commands: h.commands } : {}),
    visibility: {
      state: () => (doc?.visibilityState === 'hidden' ? 'hidden' : 'visible'),
      onChange: (fn) => { doc?.addEventListener('visibilitychange', () => fn(doc.visibilityState === 'hidden' ? 'hidden' : 'visible')); },
      onFocus: (fn) => { if (typeof window !== 'undefined') window.addEventListener('focus', fn); },
    },
    clock: { now: () => Date.now(), setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number, clearTimeout: (id) => { if (id !== undefined) globalThis.clearTimeout(id); } },
    online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    copy: pageCopy(doc),
    services: servicesPort(),
    window: windowPort(),
  });
}
