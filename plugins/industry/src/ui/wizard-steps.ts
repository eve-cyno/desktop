// The steps of the New project wizard, What (1), Where (2) and Blueprints (3), as the board plugin-industry-wizard.html draws them.
// Every step draws into the body the shell hands it and answers whether Next is blocked. Engine answers are `unknown` and read defensively; all text goes
// through textContent (a facility label and an item name are user and engine data, never markup).
import { el, icon } from './dom.js';
import { itemCell } from './item.js';
import type { FPlan } from './wizard-plan.js';
import type { Formula } from '../project/total.js';
import type { IconLoader } from './item.js';
import type { MarketDeps, Roster } from './market.js';
import type { M1Changes } from './m1.js';
import type { PriceCache, RequestOptions } from '../prices/cache.js';
import type { VolumeAnswer } from '../prices/volume.js';
import type { Basis, StoredBasisV2 } from '../prices/basis.js';
import type { Assume } from '../store/schema.js';
import { bonusCells } from '../facilities/format.js';
import { termsFor, termsForProduct } from '../facilities/terms.js';
import type { CatalogFilter, FacilityProfile, TermsBlock, TermsResult, TermsRow } from '../facilities/model.js';
import { STAGES, labelNodes } from '../plan/labels.js';
import type { Label, LabelClient, Stage } from '../plan/labels.js';
import { mergeIndices } from '../plan/fees.js';
import { ASSUMED_ME, ASSUMED_TE, levelSpan, safeLevels } from '../plan/flip-levels.js';
import type { Reserved } from '../track/reserve.js';
import { planOnce } from '../plan/run.js';
import { plainSize, plainText, planErrTitle, savedText } from '../plan/job-guard.js';
import type { GuardClient } from '../plan/job-guard.js';
import type { AssetsSource } from '../assets/client.js';
import type { Avail, BlueprintRow, BlueprintsResult } from '../assets/types.js';
import { uuid7 } from '../store/uuid7.js';
import type { MyMarket, Settings, WizardDraft } from '../store/schema.js';
import type { EsiSkills } from '../plan/skills.js';
import type { InventionTriple } from '../plan/invention-skills.js';
import type { Live } from '../plan/snapshots.js';
import { decidedAlone } from './group-buys.js';
import type { PriceCell } from '../prices/cache.js';
import type { Timer } from '../prices/gateway.js';
import type { HubKey } from '../prices/hubs.js';
import type { AdjustedPrices, CostIndices, FeeRead } from '../prices/fees.js';

const MISSING_CHIP = 'Not in your assets';
export const HOOKS = ['step-body', 'target-search', 'target-row', 'bp-hint', 'paste-format', 'paste-input', 'paste-row', 'qty', 'goal-toggle', 'rule-note', 'msg-error', 'msg-loading',
  'facility-pick', 'facility-edit', 'facility-form', 'facility-add', 'facility-cancel', 'facility-save', 'edit-facility', 'mat-bonus', 'time-bonus', 'can-build', 'index-clash',
  'bp-row', 'bp-source', 'bp-me', 'bp-te', 'assumed-chip', 'review-warning', 'where-warning', 'decision-toggle', 'scope-state', 'official-state', 'sign-in', 'bp-none', 'bp-owned', 'bp-missing-note', 'buy-all-missing'];

export const CLASSES = ['in-wiz', 'in-field', 'in-lab', 'in-input', 'in-pick', 'in-pick-row', 'in-name', 'in-dim', 'in-mono', 'in-paste', 'in-wchips', 'in-grid2', 'in-err', 'in-note',
  'in-toggle', 'in-rows', 'in-cols', 'in-w9', 'in-w7', 'in-w10', 'in-w12', 'in-head', 'in-row', 'in-num', 'in-chip', 'in-btn', 'in-ico', 'in-msg', 'in-sk', 'in-skel', 'in-fac-form', 'in-foot', 'in-grow'];
export const STATES = ['done', 'blocked', 'warn', 'owned', 'missing', 'unknown'];

// ---- types ---------------------------------------------------------------------------------------------------------------------------------
export type Goal = 'build' | 'keep';
export interface Target { typeId: number; quantity: number; goal: Goal }
export interface Hit { typeId: number; name: string; group: number | null }
export interface PasteRow { label: string; /** The type name alone, for the project name. */ name?: string; target?: Target; group?: number | null }
/** One node of the wizard's own Plan call; `stage` is the engine PlanNode.stage (2.2.0), absent when the engine gives none. */
export interface PlanNode { key: string; typeId: number; kind: string; activity: number; depth: number; stage?: string }
interface Recipe { blueprintFor: Map<number, { id: number; name: string }>; /** The input types of each activity (1 manufacturing, 11 reaction, 8 invention ...). */ inputs: Map<number, number[]> }

/** What the wizard needs of the engine: the calls are `unknown` on the wire and read where they are used. */
export interface WizardClient {
  search(p: { text: string; kind: string; limit: number }): Promise<unknown>;
  recipe(p: { typeId: number }): Promise<unknown>;
  plan(p: Record<string, unknown>): Promise<unknown>;
  catalog(p?: unknown): Promise<unknown>;
  facilityTerms(p: unknown): Promise<unknown>;
  /** The engine's Assist call; the Who step proposes only when the client has it. */
  assist?(p: Record<string, unknown>): Promise<unknown>;
}
export interface WizardDeps {
  /**
   * What the other active reserving projects hold (Runner.reservedAll), read at each plan: the wizard's plans and Create take only the
   * stock they leave free. Absent or undefined, the whole stock is offered.
   */
  reserved?: () => Reserved | undefined;
  /** The packaged volume (m3) of each type, null when unknown, VOLUME_FAILED when its read failed (both unknown here); read only while the project's basis has a usable haul. Absent: no hauling. */
  volumes?: (typeIds: readonly number[]) => Promise<ReadonlyMap<number, VolumeAnswer>>;
  /** How long the wizard waits for the volume read (ms); default REPRICE_READ_MS (30 s). An answer after the limit is still kept for the next plan. */
  volumeTimeoutMs?: number;
  store: { listFacilities(): FacilityProfile[]; putFacility(p: FacilityProfile): Promise<unknown>; getDraft(): unknown; putDraft(d: WizardDraft): Promise<unknown>; clearDraft(): Promise<unknown>; /** The defaults a new project copies; absent where the store has no settings (a test rig). */ getSettings?(): Settings; getMarket?(): MyMarket | null };
  client: WizardClient;
  assets: AssetsSource;
  /** The price cache as far as the wizard reads it; `{}` means no prices (every cost shows a dash). */
  prices: {
    request?(typeIds: readonly number[], o?: RequestOptions): unknown; cell?(typeId: number): PriceCell | undefined;
    /** Starts the depth reads and waits for the estimates only (the plan draws from what is there); absent, `request` is used. */
    requestQuick?(typeIds: readonly number[], o?: RequestOptions): unknown;
    /** How many of these types have settled their depth read (N of M); absent, every price counts as read. */
    settledCount?(typeIds: readonly number[]): { n: number; m: number };
    /** How many of these types have landed a depth read this round, expiry ignored (the progress line); absent, `settledCount` is used. */
    readCount?(typeIds: readonly number[], current?: boolean): { n: number; m: number };
    /** For Review's price trio: my market's reads and the price-change signal. */
    requestMarket?: PriceCache['requestMarket']; marketCell?: PriceCache['marketCell']; on?(fn: () => void): () => void;
  };
  structures?: MarketDeps['structures'];
  roster?: Roster;
  /** The ESI lane and the host permissions My market's "My facilities" pick needs (a station's region, a structure's access); the same objects the Prices page gets. */
  gateway?: MarketDeps['gateway'];
  permissions?: MarketDeps['permissions'];
  /** The live ESI skills of a character (null: the scope is not granted). Absent: skills are not readable, the plan uses none. */
  esi?: { skills(characterId: number): Promise<EsiSkills | null>;
    /** The wizard's own (skill-share.ts): tries the failed reads again, and tells when that brought skills. */ again?(): Promise<void>; onNew?(fn: () => void): () => void };
  /** The public ESI fee reads (adjusted prices and system cost indices); absent plans without fees. */
  fees?: { adjustedPrices(): Promise<FeeRead<AdjustedPrices>>; costIndices(): Promise<FeeRead<CostIndices>> };
  /** True when the Store is full and a new project cannot be created (STORE_FULL_TEXT). */
  storeFull?: () => boolean;
  /**
   * Creates the project from the wizard's request and resolves with its id. A rejection is shown on the Review step;
   * success clears the draft and leaves Create disabled. `news`: what the page it goes back to says after "Created" (newer prices moved the total).
   */
  create?: (request: CreateRequest, news?: string) => Promise<string | void>;
  /** The wait before a toggle recomputes its days; 0 in tests. */
  debounceMs?: number;
  /** Gives the page a turn after each engine answer of a plan and before its jobs are placed; absent, the plan runs on. */
  breathe?: () => Promise<void>;
  /** The wait for one Time view plan call (ms); default 30 s. */
  ganttTimeoutMs?: number;
  /** The wait before Build or buy re-plans after the prices changed (ms); default REPRICE_MS. */
  repriceMs?: number;
  /** The wait for the hub depth that expired since the plan was drawn, at Review and at Create (ms); default MARKET_READ_MS (30 s). */
  marketTimeoutMs?: number;
  /** The wait of Review's first drawing for that depth, and of each plan for a read of the Home market (ms); default REVIEW_FIRST_MS (3 s), never more than marketTimeoutMs. */
  reviewFirstMs?: number;
  /** How long Review calls its figures estimates while no more Home books land (ms); default MARKET_READ_MS (30 s). */
  lateHomeMs?: number;
  clock: { now(): number };
  /** Schedules the Try again hold that ends a failed read's lockout, and the words and spoken count of Build or buy's first load; default setTimeout. */
  timer?: Timer;
  /** The timer that keeps the "N min ago" texts current while the wizard is open; the browser's when absent. */
  ageTimer?: Timer;
  /** The Settings hub the price cache reads; absent means Jita. */
  hub?: HubKey;
  characters: ReadonlyArray<{ id: number; name: string }>;
  /**
   * Starts the sign-in flow: with a character id, that character's re-authorisation (a missing skills scope or an ended sign-in on
   * Who); without one, the host's Characters page (no character signed in, the Blueprints scope message). Called from a click only.
   */
  signIn?: (characterId?: number) => void;
  /** Leaves the wizard (the bar's Cancel). */
  onCancel?: () => void;
}

/**
 * What the Create button hands over: the stored input and picks (ids and user choices only), the facility profiles the input names, and
 * the live reads the plan needs. The live reads go to the engine and are never stored.
 */
export interface CreateRequest { name: string; input: WizardDraft['input']; picks: WizardDraft['picks']; profiles: FacilityProfile[]; live: Live; /** The project's assumptions; revision 1 keeps them . */ assume?: Assume;
  /** The reaction formulas no pilot owns, for the project total; never stored. */ formulas?: readonly Formula[] }

export interface BpModel { list: Array<{ id: number; name: string; formula: boolean }>; av: Avail<BlueprintsResult>;
  /** The reaction formulas a corporation holds, where the player shares corporation data with Industry in Assets: owned, so none is one to buy. Ownership only: levels, places and the engine's blueprints stay the characters'. */
  corp: ReadonlySet<number> }
export interface WState {
  query: string; hits: Hit[]; hints: Map<number, string>; selected: Hit | null; qty: string; goal: Goal;
  fmt: 'multibuy' | 'eft'; paste: string; rows: PasteRow[]; pasteError: string;
  profiles: FacilityProfile[]; pick: Record<string, string>;
  planKey: string; plan: Promise<PlanNode[]> | null; catalog: Promise<CatalogFilter[]> | null;
  terms: Map<string, TermsRow | null>;
  editor: { rowId: string | null; name: string; error: string } | null;
  assumed: Map<number, { me: string; te: string }>; assumedIds: number[];
  /** The user's Buy choices, node key to buy: the one place step 3 and step 4 write and the draft reads. */
  dec: Set<string>;
  /** The split of an item by quantity: node key to how many of it are bought, the rest built. Only a positive value is held; a Buy key carries none. */
  buyQty: Map<string, number>;
  bpNodes: Map<number, string[]>; touched: Set<string>;
  pi: 'bought' | 'planned'; places: number[]; countBuilt: boolean; reserve: boolean; out: Set<number>;
  /** Facility places already offered on the Stock step: each is pre-ticked once, so an unticked one stays unticked. */
  facSeen: Set<number>;
  /** Stage pins of the Who step: stage to character id. Sent as stage `assistPins`; the other nodes are spread over the pooled pilots by load, as an `assignmentUnit`. */
  pins: Map<Stage, number>;
  fulls: Map<string, Promise<unknown>>;
  /** `untilStep`: the running jobs could not be read; the rest is good for this step, and the next step change drops it so Assets is asked again.
   *  `reading`: the types whose prices the read asks for, known once their list is made; Build or buy counts them while its first plan is on the way. */
  live: { key: string; p: Promise<unknown>; untilStep?: boolean; reading?: readonly number[] } | null;
  /** The pilots' skills and running jobs read for one key (the characters and `priceEpoch`); a step change drops it, so each step reads them fresh once. */
  pilots: { key: string; p: Promise<unknown> } | null;
  /** Counts the price changes the plan has been re-run for; part of the `fulls` and `live` keys, so a bump drops both. */
  priceEpoch: number;
  /** The type ids (and hub) the price cache was last asked for; liveOf asks for all again only when they change, so a re-plan re-reads no more than the expired books. */
  asked: string | null;
  /** The basis a restored draft or project input was stored under when it was not hub sell; the plan is priced at hub sell, Review says so once. Null otherwise. */
  oldBasis: Basis | null;
  recipes: Map<number, Promise<Recipe | null>>; names: Map<string, Promise<Hit | null>>;
  bpKey: string; bps: Promise<BpModel> | null;
  /** What `bps` answered, for the plan input, which is made without waiting; good only while `bps` is `of`. */
  bpsRead?: { of: Promise<BpModel>; model: BpModel };
  /** The project's planning assumptions (the longest job). Part of the plan's cache key. */
  assume: Assume;
  /** The project's v2 price basis (side, Home, hauling); null until the Basis step sets it. Part of the plan's cache key. */
  basis: StoredBasisV2 | null;
  /** The packaged volume (m3 x 10^4) of each type the hauling read answered; part of the plan's cache key through `volumeVer`. */
  volumes: Map<number, bigint>;
  /** Counts the volume reads that added a type: the plan's cache key holds it, so a plan priced with other volumes is another plan. */
  volumeVer: number;
  /** The types the volume read was started for in the price epoch `volumeAskedAt`: each is asked at most once per epoch, answered or not. */
  volumeAsked: Set<number>; volumeAskedAt: number;
  /** The types whose volume read answered "none": never hauled, never waited for. Emptied with `volumeAsked` when the price epoch moves. */
  volumeNone: Set<number>;
  /** The volume read in flight, shared by every plan that needs volumes meanwhile; null when none runs. */
  volumeRead: Promise<void> | null;
  /** Counts the Home market reads that answered; the plan's cache key holds it, so a plan priced before the answer is another plan. */
  homeVer: number;
  /** The types the Home read was started for under the key `homeAskedFor` (the price epoch and the draft's Home): each is asked at most once per key, answered or not, so a new Home is read again within one epoch. */
  homeAsked: Set<number>; homeAskedFor: string;
  /** The newest Home read in flight, shared by every plan that needs it meanwhile; null when it has ended. */
  homeRead: Promise<void> | null;
  /** Every read in flight of the Home market `at` (homeAskOf), the older ones too: Create waits for all of them. */
  homeOut: { at: string; reads: Set<Promise<void>> };
  /** Ends with `homeRead`, or when a plan has waited for it long enough. */
  homeWait: Promise<void> | null;
  /** Set by the step on screen: called when a Home or item volume answer has landed, however late. */
  onRead: (() => void) | null;
  /** Whether the targets' plan needs invention (a Tech II blueprint the pilots do not own), asked of the engine once per target set; null = not known yet. `inv` is the cached call, `invents` its answer as soon as it lands, `blueprints` are the blueprints that plan invents. */
  inv: { key: string; p: Promise<boolean>; ids: Promise<readonly number[]>; blueprints: Promise<readonly number[]> } | null; invents: boolean | null;
  /** The lowest Science and Encryption levels among the ticked pilots, set when the live read resolves; null until then. */
  invDefault: InventionTriple | null;
  /** The changes Build or buy listed when it was left, for its change line on the way back; `key` names the project they were made on (`wizard-late.ts` changesKey). In memory only. */
  changes: (M1Changes & { readonly key: string }) | null;
  /** The plan Build or buy showed last: Review says how far newer prices moved its total. In memory only. */
  paid: FPlan | null;
}
/** The default assumptions: a 30-day longest job (no split), slot limits still the copied default. */
export const defaultAssume = (): Assume => ({ longestJobS: 2_592_000, fromSlots: true });
export function newState(): WState {
  return { query: '', hits: [], hints: new Map(), selected: null, qty: '1', goal: 'build', fmt: 'multibuy', paste: '', rows: [], pasteError: '',
    profiles: [], pick: {}, planKey: '', plan: null, catalog: null, terms: new Map(), editor: null,
    assumed: new Map(), assumedIds: [], dec: new Set(), buyQty: new Map(), bpNodes: new Map(), touched: new Set(), pi: 'bought', places: [], countBuilt: false, reserve: false, out: new Set(), facSeen: new Set(), pins: new Map(), fulls: new Map(), live: null, pilots: null, priceEpoch: 0, asked: null, oldBasis: null, recipes: new Map(), names: new Map(), bpKey: '', bps: null, assume: defaultAssume(), basis: null, volumes: new Map(), volumeVer: 0, volumeAsked: new Set(), volumeNone: new Set(), volumeAskedAt: 0, volumeRead: null, homeVer: 0, homeAsked: new Set(), homeAskedFor: '', homeRead: null, homeOut: { at: '', reads: new Set() }, homeWait: null, onRead: null, inv: null, invents: null, invDefault: null, changes: null, paid: null };
}
/** The stock places of the facilities the plan builds at (structure, else station), in pick order, with the profile's label. */
export function facilityPlaces(s: WState): Array<{ placeId: number; name: string }> {
  const out: Array<{ placeId: number; name: string }> = [];
  for (const id of Object.values(s.pick)) {
    const p = s.profiles.find((x) => x.id === id);
    const place = p?.structureId ?? p?.stationId;
    if (p === undefined || place === undefined || out.some((x) => x.placeId === place)) continue;
    out.push({ placeId: place, name: p.label });
  }
  return out;
}
export interface Ctx { deps: WizardDeps; s: WState; /** The wizard's one icon loader. */ icons: IconLoader; /** Re-reads whether Next is blocked and saves the draft. */ changed(): void; /** Stores the draft now (the pending wait is dropped) and resolves true only when the store took it; a refused write (the wizard's own notice says so), a closed wizard or a draft without targets resolves false. */ flush?(): Promise<boolean>; /** Moves the wizard to a step. */ go?(n: number): void }
export interface StepView { blocked(): boolean; /** Why the step is blocked, for the title of its disabled button; null when nothing names it. */ reason?(): string | null; /** True while the step is planning (the Create button says so). */ busy?(): boolean; /** The plan the step shows, for Create to store; null while another is being made. */ shown?(): FPlan | null; /** A dim line in the foot, before Create (hook `t`). */ note?(): { t: string; text: string } | null; /** Called when the shell leaves the step: late answers must not draw into the next step. */ dispose?(): void }

// ---- small parts ---------------------------------------------------------------------------------------------------------------------------
export const chip = (t: string, s: string, text: string): HTMLElement => { const c = el('span', { cls: 'in-chip', t, text }); c.setAttribute('data-s', s); return c; };
export const btn = (t: string, label: string, o: { pri?: boolean; bad?: boolean; off?: boolean; id?: string; ico?: string; on: () => void }): HTMLButtonElement => {
  const b = el('button', { cls: 'in-btn', t });
  b.type = 'button';
  if (o.pri) b.setAttribute('data-pri', '1');
  if (o.bad) b.setAttribute('data-bad', '1');
  if (o.off) b.setAttribute('disabled', '');
  if (o.id !== undefined) b.setAttribute('data-id', o.id);
  if (o.ico !== undefined) b.append(icon(o.ico, 'in-ico'));
  b.append(document.createTextNode(label));
  if (!o.off) b.addEventListener('click', o.on);
  return b;
};
export const msg = (kind: string, t: string, title: string, text: string, extra?: HTMLElement): HTMLElement => {
  const m = el('div', { cls: 'in-msg', t });
  m.setAttribute('data-k', kind);
  m.append(el('b', { text: title }), el('span', { text }));
  if (extra) m.append(extra);
  return m;
};
export const skeleton = (): HTMLElement => {
  const sk = el('div', { cls: 'in-sk', t: 'msg-loading' });
  sk.setAttribute('aria-busy', 'true');
  for (let i = 0; i < 4; i++) sk.append(el('div', { cls: 'in-skel' }));
  return sk;
};
const field = (label: string, ...kids: HTMLElement[]): HTMLElement => { const f = el('div', { cls: 'in-field' }); f.append(el('label', { cls: 'in-lab', text: label }), ...kids); return f; };
/** A segmented toggle: buttons with aria-pressed, one pressed; a click moves the press in place and reports the index. */
export function toggle(host: HTMLElement, labels: readonly string[], active: number, on: (i: number) => void): HTMLElement {
  const bs = labels.map((l, i) => {
    const b = el('button', { text: l });
    b.type = 'button';
    b.setAttribute('aria-pressed', i === active ? 'true' : 'false');
    b.addEventListener('click', () => { bs.forEach((x, j) => x.setAttribute('aria-pressed', j === i ? 'true' : 'false')); on(i); });
    return b;
  });
  host.append(...bs);
  return host;
}
export const lab = (head: string, node: HTMLElement): HTMLElement => { node.setAttribute('data-l', head); return node; };
export const asRecord = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
export const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const errText = (e: unknown): string => plainError(plainText(e, String(e)));
/** `errText` on the pages of a saved project. */
export const savedErrText = (e: unknown): string => plainError(savedText(e, String(e)));
/** A failure message as a sentence: a full stop is added unless it already ends in one, so the next sentence never runs on. */
export const sentence = (m: string): string => (/[.!?]$/.test(m) ? m : `${m}.`);

/** A path on the player's disk: /opt/app/x, C:\x, \\server\x or file://; not a web link and not "and/or". */
const FILE_PATH = /(?:^|[\s'"`([=:])(?:~?(?:\/[\w.@-][\w.@ -]*){2,})|\b[A-Za-z]:[\\/]|\\\\\w|\bfile:\/\//;

/** A failure text in plain words for a page: a code in parentheses is dropped, and a bare code or method name, or a text with a file path, reads as a plain sentence. */
export const plainError = (m: string): string => {
  const t = m.trim();
  if (/^Assets is not available to Industry(\s*\([\w.]*\))?\.?$/.test(t)) return 'Assets is not available to Industry.';
  if (/^[a-z][a-z0-9]*([._][a-z0-9]+)+$/.test(t) || FILE_PATH.test(t)) return 'The read failed. Try again.';
  return m.replace(/\s*\((?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|internal|unavailable|timeout|failed|cancelled)\)/g, '');
};

// ---- engine reads --------------------------------------------------------------------------------------------------------------------------
function readHits(v: unknown): Hit[] {
  const out: Hit[] = [];
  for (const x of asList(v)) { const r = asRecord(x); const typeId = num(r.typeId); if (typeId !== null && typeof r.name === 'string') out.push({ typeId, name: r.name, group: num(r.group) }); }
  return out;
}
export function recipeOf(c: Ctx, typeId: number): Promise<Recipe | null> {
  let p = c.s.recipes.get(typeId);
  if (p === undefined) {
    p = c.deps.client.recipe({ typeId }).then((v) => {
      const blueprintFor = new Map<number, { id: number; name: string }>();
      const inputs = new Map<number, number[]>();
      for (const a of asList(asRecord(v).activities)) {
        const r = asRecord(a); const activity = num(r.activity); const id = num(r.blueprintId);
        if (activity !== null && !inputs.has(activity)) inputs.set(activity, asList(r.inputs).map((i) => num(asRecord(i).typeId)).filter((t): t is number => t !== null));
        if ((activity === 1 || activity === 11) && id !== null && !blueprintFor.has(activity)) blueprintFor.set(activity, { id, name: typeof r.blueprintName === 'string' ? r.blueprintName : `Blueprint ${id}` });
      }
      return { blueprintFor, inputs };
    }, () => null);
    c.s.recipes.set(typeId, p);
  }
  return p;
}
/** The blueprint (activity 1) of each type, and one Assets answer for all of them. */
async function blueprintsOf(c: Ctx, typeIds: readonly number[]): Promise<{ bp: Map<number, number>; av: Avail<BlueprintsResult> }> {
  const bp = new Map<number, number>();
  for (const t of typeIds) { const r = await recipeOf(c, t); const b = r?.blueprintFor.get(1); if (b !== undefined) bp.set(t, b.id); }
  const ids = [...new Set(bp.values())];
  const av = await c.deps.assets.blueprints(ids, { characterIds: c.deps.characters.map((x) => x.id) });
  return { bp, av };
}
export const rowsFor = (av: Avail<BlueprintsResult>, id: number): readonly BlueprintRow[] => (av.ok ? av.value.rows.filter((r) => r.typeId === id) : []);
/** The best known levels of a blueprint's rows: highest ME, then TE. */
function bestLevels(rows: readonly BlueprintRow[]): { me: number; te: number } | null {
  let best: { me: number; te: number } | null = null;
  for (const r of rows) {
    if (r.me === null || r.te === null) continue;
    if (best === null || r.me > best.me || (r.me === best.me && r.te > best.te)) best = { me: r.me, te: r.te };
  }
  return best;
}

// ---- step 1: What ----------------------------------------------------------------------------------------------------------------------------
const QTY_MAX = 1_000_000_000_000;
function qtyProblem(text: string): string | null {
  const t = text.replaceAll(',', '').trim();
  if (t === '') return 'Quantity must be at least 1.';
  if (!/^\d+$/.test(t)) return 'Quantity must be a whole number.';
  const n = Number(t);
  if (n < 1) return 'Quantity must be at least 1.';
  if (n > QTY_MAX) return 'Quantity must be at most 1,000,000,000,000.';
  return null;
}
/** The plan targets: a pasted list when there is text, else the picked item with its quantity; undefined while either is not usable. */
export function targetsOf(s: WState): Target[] | undefined {
  if (s.paste.trim() !== '') return s.rows.length > 0 && s.rows.every((r) => r.target !== undefined) ? s.rows.map((r) => ({ ...(r.target as Target), goal: s.goal })) : undefined;
  if (s.selected === null || qtyProblem(s.qty) !== null) return undefined;
  return [{ typeId: s.selected.typeId, quantity: Number(s.qty.replaceAll(',', '').trim()), goal: s.goal }];
}
const SUPERCAP_GROUPS = new Set([30, 659]);
const RULE = 'Titans and other supercapitals need a Sotiyo with Standup Supercapital Shipyard I in a system with the Supercapital Construction Facilities upgrade.';

interface Line { line: number; raw: string; name?: string; qtyText?: string }
export function parseLines(text: string, fmt: 'multibuy' | 'eft'): Line[] {
  const out: Line[] = [];
  const all = text.split(/\r?\n/);
  if (fmt === 'eft') {
    const i = all.findIndex((l) => l.trim() !== '');
    if (i < 0) return out;
    const m = /^\[([^,\]]+),/.exec(all[i]!.trim());
    out.push(m ? { line: i + 1, raw: all[i]!.trim(), name: m[1]!.trim(), qtyText: '1' } : { line: i + 1, raw: all[i]!.trim() });
    return out;
  }
  all.forEach((l, i) => {
    const raw = l.trim();
    if (raw === '') return;
    const m = /^(.*?\S)(?:\s+[x×]\s*|\s+)([\d,.]+)$/i.exec(raw);
    out.push(m ? { line: i + 1, raw, name: m[1]!.trim(), qtyText: m[2]! } : { line: i + 1, raw });
  });
  return out;
}
const qtyWhy = (text: string): string | null => { const p = qtyProblem(text); return p === null ? null : p.replace(/^Quantity/, 'quantity').replace(/\.$/, ''); };

export function stepWhat(c: Ctx, body: HTMLElement): StepView {
  const { s, deps } = c;
  let searchSeq = 0, pasteSeq = 0;

  const search = el('input', { cls: 'in-input', t: 'target-search' });
  search.value = s.query; search.setAttribute('aria-label', 'Search item');
  const pickHost = el('div');
  const paste = el('textarea', { cls: 'in-input in-paste', t: 'paste-input' });
  paste.value = s.paste; paste.setAttribute('aria-label', 'Paste a multibuy or EFT list');
  const pasteRows = el('div', { cls: 'in-wchips' });
  const pasteErr = el('span', { cls: 'in-err', t: 'msg-error' });
  const qty = el('input', { cls: 'in-input', t: 'qty' });
  qty.value = s.qty; qty.setAttribute('inputmode', 'numeric'); qty.setAttribute('aria-label', 'Quantity');
  const qtyErr = el('span', { cls: 'in-err', t: 'msg-error' });
  const qtyField = field('Quantity', qty);
  const noteHost = el('div');

  const drawPick = (): void => {
    if (s.hits.length === 0) { pickHost.replaceChildren(); return; }
    const box = el('div', { cls: 'in-pick' });
    for (const h of s.hits) {
      const row = el('div', { cls: 'in-pick-row', t: 'target-row' });
      row.setAttribute('data-id', String(h.typeId));
      row.setAttribute('aria-selected', s.selected?.typeId === h.typeId ? 'true' : 'false');
      row.append(itemCell(c.icons, { typeId: h.typeId, name: h.name }), el('span', { cls: 'in-dim in-mono', t: 'bp-hint', text: s.hints.get(h.typeId) ?? 'blueprint status unknown' }));
      row.addEventListener('click', () => { s.selected = h; drawPick(); drawNote(); c.changed(); });
      box.append(row);
    }
    pickHost.replaceChildren(box);
  };
  const drawNote = (): void => {
    const groups = s.paste.trim() !== '' ? s.rows.map((r) => r.group ?? null) : [s.selected?.group ?? null];
    if (groups.some((g) => g !== null && SUPERCAP_GROUPS.has(g))) noteHost.replaceChildren(el('p', { cls: 'in-note', t: 'rule-note', text: RULE }));
    else noteHost.replaceChildren();
  };
  const drawQty = (): void => {
    const p = qtyProblem(s.qty);
    if (p === null) { qty.removeAttribute('aria-invalid'); qtyErr.remove(); return; }
    qty.setAttribute('aria-invalid', 'true'); qtyErr.textContent = p; qtyField.append(qtyErr);
  };
  const drawPaste = (): void => {
    pasteRows.replaceChildren(...s.rows.map((r, i) => { const x = el('span', { cls: 'in-dim in-mono', t: 'paste-row', text: r.label }); x.setAttribute('data-id', `p${i}`); return x; }));
    if (s.pasteError === '') pasteErr.remove(); else { pasteErr.textContent = s.pasteError; pasteField.append(pasteErr); }
  };

  const hintsFor = async (hits: Hit[]): Promise<Map<number, string>> => {
    const out = new Map<number, string>();
    const { bp, av } = await blueprintsOf(c, hits.map((h) => h.typeId));
    for (const h of hits) {
      const id = bp.get(h.typeId);
      if (!av.ok || id === undefined) { out.set(h.typeId, 'blueprint status unknown'); continue; }
      const rows = rowsFor(av, id);
      const best = bestLevels(rows);
      out.set(h.typeId, rows.length === 0 ? 'blueprint not in your assets' : best === null ? 'blueprint owned, ME/TE unknown' : `blueprint owned, ME ${best.me} / TE ${best.te}`);
    }
    return out;
  };
  search.addEventListener('input', () => {
    s.query = search.value;
    const mine = ++searchSeq;
    void (async () => {
      let hits: Hit[] = [];
      let hints = new Map<number, string>();
      if (s.query.trim() !== '') {
        try { hits = readHits(await deps.client.search({ text: s.query.trim(), kind: 'buildable', limit: 8 })); hints = await hintsFor(hits); } catch { hits = []; }
      }
      if (mine !== searchSeq) return;
      s.hits = hits; s.hints = hints; drawPick(); c.changed();
    })();
  });

  const lookup = (name: string): Promise<Hit | null> => {
    const key = name.toLowerCase();
    let p = s.names.get(key);
    if (p === undefined) {
      p = deps.client.search({ text: name, kind: 'buildable', limit: 50 }).then((v) => readHits(v).find((h) => h.name.toLowerCase() === key) ?? null, () => null);
      s.names.set(key, p);
    }
    return p;
  };
  const resolvePaste = async (): Promise<void> => {
    const mine = ++pasteSeq;
    const lines = parseLines(s.paste, s.fmt);
    const staged: Array<{ line: Line; hit?: Hit; qty?: number; why?: string }> = [];
    for (const line of lines) {
      if (line.name === undefined || line.qtyText === undefined) { staged.push({ line, why: 'cannot read the line' }); continue; }
      const why = qtyWhy(line.qtyText);
      if (why !== null) { staged.push({ line, why }); continue; }
      const hit = await lookup(line.name);
      if (hit === null) staged.push({ line, why: 'not a buildable item' });
      else staged.push({ line, hit, qty: Number(line.qtyText.replaceAll(',', '')) });
    }
    const good = staged.filter((x) => x.hit !== undefined).map((x) => x.hit as Hit);
    const owned = new Map<number, string>();
    if (good.length > 0) {
      const { bp, av } = await blueprintsOf(c, good.map((h) => h.typeId));
      for (const h of good) {
        const id = bp.get(h.typeId);
        owned.set(h.typeId, !av.ok || id === undefined ? 'blueprint status unknown' : rowsFor(av, id).length > 0 ? 'blueprint owned' : 'blueprint not owned');
      }
    }
    if (mine !== pasteSeq) return;
    const bad: number[] = [];
    s.rows = staged.map((x) => {
      const shown = x.line.name !== undefined && x.line.qtyText !== undefined ? `${x.line.name} × ${x.line.qtyText}` : x.line.raw;
      if (x.hit === undefined || x.qty === undefined) { bad.push(x.line.line); return { label: `${shown} · ${x.why ?? 'cannot read the line'}` }; }
      return { label: `${shown} · ${owned.get(x.hit.typeId) ?? 'blueprint status unknown'}`, name: x.hit.name, target: { typeId: x.hit.typeId, quantity: x.qty, goal: s.goal }, group: x.hit.group };
    });
    s.pasteError = bad.length === 0 ? '' : `${bad.length} ${bad.length === 1 ? 'line cannot' : 'lines cannot'} be used: ${bad.join(', ')}. Fix or remove ${bad.length === 1 ? 'it' : 'them'} and paste again.`;
    drawPaste(); drawNote(); c.changed();
  };
  const onPaste = (): void => {
    s.paste = paste.value; s.rows = []; s.pasteError = '';
    if (s.paste.trim() === '') { pasteSeq++; drawPaste(); drawNote(); c.changed(); return; }
    drawPaste(); c.changed();
    void resolvePaste();
  };
  paste.addEventListener('input', onPaste);
  qty.addEventListener('input', () => { s.qty = qty.value; drawQty(); c.changed(); });

  const fmt = toggle(el('span', { cls: 'in-toggle', t: 'paste-format' }), ['Multibuy', 'EFT'], s.fmt === 'eft' ? 1 : 0, (i) => { s.fmt = i === 1 ? 'eft' : 'multibuy'; onPaste(); });
  const pasteField = field('Or paste a list', fmt, paste, pasteRows);
  const goal = toggle(el('span', { cls: 'in-toggle', t: 'goal-toggle' }), ['Build', 'Keep in stock'], s.goal === 'keep' ? 1 : 0, (i) => { s.goal = i === 1 ? 'keep' : 'build'; c.changed(); });
  const grid = el('div', { cls: 'in-grid2' });
  grid.append(qtyField, field('Goal', goal));

  body.replaceChildren(el('h3', { text: 'What do you want to build?' }), field('Item', search), pickHost, pasteField, grid, noteHost);
  drawPick(); drawPaste(); drawQty(); drawNote();
  // Rows restored from a draft have no group yet: read them again so the supercapital note shows.
  if (s.rows.some((r) => r.name !== undefined && r.group === undefined)) void resolvePaste();
  return { blocked: () => targetsOf(s) === undefined };
}

// ---- step 2: Where ---------------------------------------------------------------------------------------------------------------------------
export const STAGE_NAME: Record<Stage, string> = { invention: 'Invention', pi: 'Planetary', reactions: 'Reactions', components: 'Components', 'capital-components': 'Capital components', 'hull-assembly': 'Hull assembly' };
const WHERE_STAGES: readonly Stage[] = STAGES.filter((x) => x === 'reactions' || x === 'components' || x === 'capital-components' || x === 'hull-assembly');
export const ZERO_SKILLS = { industry: 0, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0 };

/** One Where row and one Build or buy row: a stage, or a stage's job group; `keys` are the plan nodes it holds. */
export interface Group { id: string; selector: string; label: string; groupId: number | null; activity: 1 | 11; stage: Stage; keys: string[]; typeIds: number[] }

/** A group inside a sentence: a split group reads "Components (A, B, +3)", any other its plain stage name. */
export const groupWords = (g: Group): string => {
  const pre = `${STAGE_NAME[g.stage]}: `;
  return g.label.startsWith(pre) ? `${STAGE_NAME[g.stage]} (${g.label.slice(pre.length)})` : g.label;
};

/** The job groups of a plan tree, in stage order, with the ids `g0, g1, ...` that steps 2 and 4 both use. */
export function whereGroups(nodes: readonly PlanNode[], labels: ReadonlyMap<number, Label>): Group[] {
  const out: Group[] = [];
  for (const stage of WHERE_STAGES) {
    const of = nodes.filter((n) => labels.get(n.typeId)?.stage === stage);
    if (of.length === 0) continue;
    const gidOf = (n: PlanNode): number | null => labels.get(n.typeId)?.groupId ?? null;
    const ids = [...new Set(of.map(gidOf))];
    const split = stage !== 'reactions' && ids.length > 1;
    const nameOf = (t: number): string => labels.get(t)?.name ?? `Type ${t}`;
    // Two or more groups of one stage would all read the stage name: tell them apart by their first items.
    const tag = (members: PlanNode[]): string => {
      const ts = [...new Set(members.map((n) => n.typeId))];
      return `${STAGE_NAME[stage]}: ${ts.slice(0, 2).map(nameOf).join(', ')}${ts.length > 2 ? `, +${ts.length - 2}` : ''}`;
    };
    const make = (selector: string, groupId: number | null, activity: 1 | 11, members: PlanNode[]): Group =>
      ({ id: `g${out.length}`, selector, label: split ? tag(members) : STAGE_NAME[stage], groupId, activity, stage, keys: members.map((n) => n.key), typeIds: [...new Set(members.map((n) => n.typeId))] });
    if (stage === 'reactions') out.push(make('activity:11', ids.find((x) => x !== null) ?? null, 11, of));
    else for (const gid of ids) out.push(make(gid === null ? 'activity:1' : `group:${gid}`, gid, 1, of.filter((n) => gidOf(n) === gid)));
  }
  return out;
}
interface Cand { p: FacilityProfile; row: TermsRow | null }

// The page gets a turn after each engine answer, whoever asked (the plan, its later passes, the job guard's probe, the plan tree), so no task of the
// page reads two answers. One wrapped client per step's deps: the job guard keeps what it knows per client.
const turns = new WeakMap<Ctx['deps'], GuardClient>();
export function clientOf(c: Ctx): GuardClient {
  const { client, breathe } = c.deps;
  if (breathe === undefined) return client;
  let w = turns.get(c.deps);
  if (w === undefined) {
    const real: GuardClient = client;
    w = { plan: async (p) => { const r = await real.plan(p); await breathe(); return r; }, ...(real.recipe === undefined ? {} : { recipe: (p: { typeId: number }) => real.recipe!(p) }) };
    turns.set(c.deps, w);
  }
  return w;
}
/** The engine client's `too_large` reaches the page in plain words. */
const plain = (e: unknown): never => { throw plainSize(e); };
/** The plan tree of the targets: one engine call per target set, kept for the session. No stock, no snapshots, no skill levels. */
export function planNodes(c: Ctx, targets: Target[]): Promise<PlanNode[]> {
  const key = JSON.stringify(targets);
  if (c.s.plan !== null && c.s.planKey === key) return c.s.plan;
  if (c.s.planKey !== key) {
    if (c.s.inv !== null && c.s.inv.key !== key) { c.s.inv = null; c.s.invents = null; }
    if (c.s.planKey !== '') { c.s.pick = {}; c.s.assumedIds = []; c.s.dec = new Set(); c.s.buyQty = new Map(); c.s.touched = new Set(); c.s.bpNodes = new Map(); c.s.pins = new Map(); }
    c.s.bps = null; c.s.bpKey = ''; c.s.planKey = key;
  }
  const p = planOnce(clientOf(c), { input: { targets } }, { now: c.deps.clock.now(), skills: ZERO_SKILLS }).catch(plain).then((r) => {
    const nodes: PlanNode[] = [];
    for (const n of asList(asRecord(r.result).nodes)) {
      const x = asRecord(n); const typeId = num(x.typeId);
      if (typeId !== null && typeof x.kind === 'string') nodes.push({ key: typeof x.key === 'string' ? x.key : `${typeId}:${num(x.activity) ?? 0}`, typeId, kind: x.kind, activity: num(x.activity) ?? 0, depth: num(x.depth) ?? 0,
        ...(typeof x.stage === 'string' ? { stage: x.stage } : {}) });
    }
    return nodes;
  });
  c.s.plan = p;
  p.catch(() => { if (c.s.plan === p) c.s.plan = null; });
  return p;
}
/**
 * Whether the targets' plan needs invention: the engine is asked once per target set, one unit of each, with invention switched on and no skills, and the answer is true when
 * any node is an invention job. A Tech I target answers false and sends no `invention` block. A failure clears the cache, as `planNodes` does, and rejects.
 */
export function inventsOf(c: Ctx, targets: Target[]): Promise<boolean> {
  const key = JSON.stringify(targets);
  if (c.s.inv !== null && c.s.inv.key === key) return c.s.inv.p;
  c.s.invents = null;
  // Only the node list is read, and it is the same for any quantity: one unit keeps the answer small (invention cuts its copies into many jobs).
  const one = targets.map((t) => ({ ...t, quantity: 1 }));
  const raw = planOnce(clientOf(c), { input: { targets: one, invention: { enabled: true, science1: 0, science2: 0, encryption: 0, decryptorTypeId: 0 } } }, { now: c.deps.clock.now(), skills: ZERO_SKILLS }).catch(plain).then((r) => {
    const nodes = asList(asRecord(r.result).nodes).map(asRecord);
    const yes = nodes.some((n) => n.kind === 'invention');
    // The type ids of that plan are kept only for a target set that invents: the datacores and the rest of the invention plan's inputs are priced like any other node; the invention and copy jobs' typeIds are blueprints (not traded), so they stay out.
    const ids = yes ? [...new Set(nodes.filter((n) => n.kind !== 'invention' && n.kind !== 'copy').map((n) => num(n.typeId)).filter((t): t is number => t !== null))] : [];
    const blueprints = [...new Set(nodes.filter((n) => n.kind === 'invention').map((n) => num(n.typeId)).filter((t): t is number => t !== null))];
    return { yes, ids, blueprints };
  });
  const p = raw.then((x) => { if (c.s.inv?.p === p) c.s.invents = x.yes; return x.yes; });
  const ids = raw.then((x) => x.ids);
  ids.catch(() => undefined);
  const blueprints = raw.then((x) => x.blueprints);
  blueprints.catch(() => undefined);
  c.s.inv = { key, p, ids, blueprints };
  p.catch(() => { if (c.s.inv?.p === p) { c.s.inv = null; c.s.invents = null; } });
  return p;
}
/** The type ids of the invention question's plan (empty for a target set that does not invent); the same single call as `inventsOf`, and it rejects when that call does. */
export function inventionTypeIds(c: Ctx, targets: Target[]): Promise<readonly number[]> {
  void inventsOf(c, targets).catch(() => undefined);
  return c.s.inv!.ids;
}
/** The blueprints the targets' plan invents (none for a target set that does not invent); the same single call as `inventsOf`. */
export function inventedBlueprints(c: Ctx, targets: Target[]): Promise<readonly number[]> {
  void inventsOf(c, targets).catch(() => undefined);
  return c.s.inv!.blueprints;
}
const factor = (b: TermsBlock): number => (Number(b.structureE4) / 10_000) * b.rigFactorsE10.reduce((a: number, x) => (a * Number(x)) / 1e10, 1);
function rank(a: Cand, b: Cand): number {
  const ca = a.row?.canBuild !== false ? 0 : 1, cb = b.row?.canBuild !== false ? 0 : 1;
  if (ca !== cb) return ca - cb;
  if (a.row !== null && b.row !== null) {
    const m = factor(a.row.material) - factor(b.row.material); if (m !== 0) return m;
    const t = factor(a.row.time) - factor(b.row.time); if (t !== 0) return t;
  } else if ((a.row === null) !== (b.row === null)) return a.row === null ? 1 : -1;
  return a.p.label.localeCompare(b.p.label);
}
const termKey = (p: FacilityProfile, g: Group): string => `${p.id}|${g.selector}`;

export function stepWhere(c: Ctx, body: HTMLElement): StepView {
  const { s, deps } = c;
  const targets = targetsOf(s) ?? [];
  let groups: Group[] | null = null;
  let failure: string | null = null;
  let failTitle = 'The plan could not be read';
  /** Set by dispose: a plan answer that lands after Back must not draw over the step now shown or save a draft. */
  let dead = false;
  const heading = el('h3', { text: 'Where do you build?' });

  const changed = (): void => { if (!dead) c.changed(); };
  const cands = (g: Group): Cand[] => s.profiles.filter((p) => p.structureTypeId !== undefined).map((p) => ({ p, row: s.terms.get(termKey(p, g)) ?? null })).sort(rank);
  const chosen = (g: Group): Cand | null => { const list = cands(g); return list.find((x) => x.p.id === s.pick[g.selector]) ?? null; };
  const defaults = (): void => {
    for (const g of groups ?? []) { const list = cands(g); if (list.length > 0 && !list.some((x) => x.p.id === s.pick[g.selector])) s.pick[g.selector] = list[0]!.p.id; }
  };
  const clash = (): string[] => {
    const ps = new Map<string, FacilityProfile>();
    for (const g of groups ?? []) { const x = chosen(g); if (x !== null) ps.set(x.p.id, x.p); }
    return mergeIndices([...ps.values()].map((p) => ({ label: p.label, systemId: p.systemId, ...(p.costIndexE4 !== undefined ? { costIndexE4: p.costIndexE4 } : {}) })), undefined).refused;
  };
  /** No place in the pool can build the group (every row known, none can). Where warns and lets the player go on; the plan leaves the stage blocked. */
  const nonePlace = (g: Group): boolean => { const list = cands(g); return list.length > 0 && list.every((x) => x.row !== null && !x.row.canBuild); };
  const cannot = (): Array<{ g: Group; p: FacilityProfile }> => (groups ?? []).flatMap((g) => { const x = chosen(g); return x !== null && x.row !== null && !x.row.canBuild && !nonePlace(g) ? [{ g, p: x.p }] : []; });
  const noneGroups = (): Group[] => (groups ?? []).filter(nonePlace);

  const ensureTerms = async (): Promise<void> => {
    const filters = await (s.catalog ??= deps.client.catalog().then((v) => asList(asRecord(v).filters).flatMap((f): CatalogFilter[] => {
      const r = asRecord(f); const id = num(r.id);
      return id === null ? [] : [{ id, name: String(r.name ?? ''), groups: asList(r.groups).filter((x): x is number => typeof x === 'number'), categories: asList(r.categories).filter((x): x is number => typeof x === 'number') }];
    })));
    for (const g of groups ?? []) {
      const ids = g.groupId === null ? [] : filters.filter((f) => f.groups.includes(g.groupId as number)).map((f) => f.id).slice(0, 1);
      for (const p of s.profiles) {
        const k = termKey(p, g);
        if (p.structureTypeId === undefined || s.terms.has(k)) continue;
        const product = g.typeIds[0];
        if (ids.length === 0 && product === undefined) { s.terms.set(k, null); continue; }
        try {
          if (ids.length === 0) { const rows = (await termsForProduct(deps.client as unknown as Parameters<typeof termsForProduct>[0], p, g.activity, product as number)).rows ?? []; s.terms.set(k, rows.find((r) => r.groupId === g.groupId) ?? rows[0] ?? null); continue; }
          const res = (await termsFor(deps.client as unknown as Parameters<typeof termsFor>[0], p, g.activity, ids)) as TermsResult[];
          const rows = res[0]?.rows ?? [];
          s.terms.set(k, rows.find((r) => r.groupId === g.groupId) ?? rows[0] ?? null);
        } catch { s.terms.set(k, null); }
      }
    }
  };

  const cycle = (g: Group): void => {
    const list = cands(g);
    if (list.length === 0) return;
    const i = list.findIndex((x) => x.p.id === s.pick[g.selector]);
    s.pick[g.selector] = list[(i + 1) % list.length]!.p.id;
    draw(); changed();
  };
  const openEditor = (g: Group | null): void => {
    const base = g === null ? null : chosen(g)?.p ?? null;
    s.editor = { rowId: g?.id ?? null, name: base?.label ?? '', error: '' };
    draw();
  };
  const saveEditor = async (): Promise<void> => {
    const ed = s.editor; if (ed === null) return;
    const name = ed.name.trim();
    if (name === '') { ed.error = 'Name the facility.'; draw(); return; }
    const row = ed.rowId === null ? null : (groups ?? []).find((g) => g.id === ed.rowId) ?? null;
    const base = row === null ? s.profiles[0] : chosen(row)?.p;
    if (base === undefined) { ed.error = 'Create a facility profile in Facilities first; the wizard copies its settings.'; draw(); return; }
    try {
      await deps.store.putFacility(row === null ? { ...structuredClone(base), id: uuid7(), label: name } : { ...structuredClone(base), label: name });
      s.profiles = deps.store.listFacilities(); s.editor = null;
      await ensureTerms(); defaults();
    } catch (e) { ed.error = `The facility was not saved: ${errText(e)}`; }
    draw(); changed();
  };

  const head = (cls: string, labels: string[]): HTMLElement => { const h = el('div', { cls: `in-cols ${cls} in-head` }); h.append(...labels.map((l) => el('span', { text: l }))); return h; };
  const draw = (): void => {
    if (dead) return;
    if (failure !== null) { body.replaceChildren(heading, msg('error', 'msg-error', failTitle, failure)); return; }
    if (groups === null) { body.replaceChildren(heading, skeleton()); return; }
    const kids: HTMLElement[] = [heading, el('p', { cls: 'in-note', text: 'Best facility per job group from your profiles, with its material and time bonus. Change any row.' })];
    const table = el('div', { cls: 'in-rows' });
    table.append(head('in-w9', ['Job group', 'Facility', 'Material', 'Time', 'Check']));
    for (const g of groups) {
      const row = el('div', { cls: 'in-cols in-w9 in-row', t: 'facility-pick' });
      row.setAttribute('data-id', g.id);
      const pickd = chosen(g);
      const facility = el('span', { cls: 'in-wchips' });
      const check = el('span');
      if (pickd === null) facility.append(el('span', { cls: 'in-dim in-mono', text: 'Default facility' }));
      else {
        const name = el('span', { cls: 'in-dim in-mono', text: `${pickd.p.label} ▾` });
        name.setAttribute('title', pickd.p.label);
        name.addEventListener('click', () => cycle(g));
        facility.append(name, btn('facility-edit', 'Edit', { id: g.id, on: () => openEditor(g) }));
        if (pickd.row !== null) check.append(pickd.row.canBuild ? chip('can-build', 'done', 'Can build') : chip('can-build', 'blocked', 'Cannot build'));
      }
      const cells = pickd?.row != null ? bonusCells(pickd.row) : { material: '—', time: '—' };
      row.append(lab('Job group', el('span', { cls: 'in-name', text: g.label })), lab('Facility', facility),
        lab('Material', el('span', { cls: 'in-mono in-num', t: 'mat-bonus', text: cells.material })), lab('Time', el('span', { cls: 'in-mono in-num', t: 'time-bonus', text: cells.time })), lab('Check', check));
      table.append(row);
    }
    kids.push(table);
    const refused = clash();
    if (refused.length > 0) kids.push(msg('error', 'index-clash', 'Two profiles disagree on the cost index', refused.join(' ')));
    for (const x of cannot()) kids.push(msg('error', 'msg-error', `${x.p.label} cannot build ${groupWords(x.g)}`, 'Pick another facility for this job group, or edit this one.', btn('edit-facility', 'Edit facility', { on: () => openEditor(x.g) })));
    for (const g of noneGroups()) {
      const stage = STAGE_NAME[g.stage] ?? g.label;
      kids.push(msg('warn', 'where-warning', `None of your places can build ${stage}`, `${g.groupId !== null && SUPERCAP_GROUPS.has(g.groupId) ? 'A titan or supercarrier needs a Sotiyo in null security space. ' : ''}Add one in Facilities, or go on: the plan leaves ${stage} blocked.`));
    }
    const ed = s.editor;
    if (ed !== null) {
      const form = el('div', { cls: 'in-fac-form', t: 'facility-form' });
      const text = (label: string, aria: string, value: string, ro: boolean): HTMLElement => {
        const i = el('input', { cls: 'in-input' }); i.value = value; i.setAttribute('aria-label', aria);
        if (ro) i.setAttribute('readonly', '');
        else i.addEventListener('input', () => { ed.name = i.value; });
        return field(label, i);
      };
      const row = ed.rowId === null ? null : groups.find((g) => g.id === ed.rowId) ?? null;
      const shown = row === null ? null : chosen(row)?.row ?? null;
      const bonus = shown === null ? { material: '', time: '' } : bonusCells(shown);
      form.append(text('Facility', 'Facility name', ed.name, false), text('Material rig', 'Material bonus', bonus.material, true), text('Time rig', 'Time bonus', bonus.time, true));
      const foot = el('div', { cls: 'in-foot' });
      foot.append(el('span', { cls: 'in-grow' }), btn('facility-cancel', 'Cancel', { on: () => { s.editor = null; draw(); } }), btn('facility-save', 'Save facility', { pri: true, on: () => { void saveEditor(); } }));
      form.append(foot);
      if (ed.error !== '') form.append(el('span', { cls: 'in-err', t: 'msg-error', text: ed.error }));
      kids.push(form);
    } else {
      const add = el('div', { cls: 'in-wchips' });
      // The new facility copies the first profile (see saveEditor); a placeholder until this builds the real facility editor.
      add.append(btn('facility-add', 'Add a facility', { ico: 'plus', on: () => openEditor(null) }), el('span', { cls: 'in-dim', text: 'Facilities are kept in your profiles. Add or edit them here, no need to leave the wizard.' }));
      kids.push(add);
    }
    body.replaceChildren(...kids);
  };

  draw();
  void (async () => {
    try {
      const nodes = await planNodes(c, targets);
      const labels = await labelNodes(nodes, deps.client as unknown as LabelClient);
      s.profiles = deps.store.listFacilities();
      const out = whereGroups(nodes, labels);
      groups = out;
      if (dead) return;
      await ensureTerms();
      if (dead) return;
      defaults();
    } catch (e) { failure = errText(e); failTitle = planErrTitle(e, failTitle); }
    draw(); changed();
  })();
  return { dispose: () => { dead = true; }, blocked: () => groups === null || failure !== null || clash().length > 0 || cannot().length > 0 };
}

// ---- step 3: Blueprints ----------------------------------------------------------------------------------------------------------------------
export const OFFICIAL = 'Assets answers built-in plugins only.';
const valid = (v: string, max: number): boolean => /^\d+$/.test(v.trim()) && Number(v) <= max;

export async function bpModel(c: Ctx, targets: Target[]): Promise<BpModel> {
  const key = JSON.stringify(targets);
  if (c.s.bps !== null && c.s.bpKey === key) return c.s.bps;
  const p = (async (): Promise<BpModel> => {
    const nodes = (await planNodes(c, targets)).filter((n) => n.activity === 1 || n.activity === 11);
    const found = await Promise.all(nodes.map(async (n) => (await recipeOf(c, n.typeId))?.blueprintFor.get(n.activity) ?? null));
    const list: BpModel['list'] = [];
    c.s.bpNodes = new Map();
    found.forEach((f, i) => {
      if (f === null) return;
      // A reaction formula is not researched: it has no ME or TE. A blueprint all of whose nodes are reactions is a formula.
      const formula = nodes[i]!.activity === 11;
      const seen = list.find((x) => x.id === f.id);
      if (seen === undefined) list.push({ ...f, formula }); else if (!formula) seen.formula = false;
      c.s.bpNodes.set(f.id, [...(c.s.bpNodes.get(f.id) ?? []), nodes[i]!.key]);
    });
    const characterIds = c.deps.characters.map((x) => x.id);
    const formulas = list.filter((x) => x.formula).map((x) => x.id);
    // Assets answers corporation rows only with its corporation setting on. A failed corporation read leaves the characters' answer as it is.
    const [av, held] = await Promise.all([
      c.deps.assets.blueprints(list.map((x) => x.id), { characterIds }),
      formulas.length === 0 ? null : c.deps.assets.blueprints(formulas, { characterIds, holders: ['corp'] }).catch(() => null),
    ]);
    return { list, av, corp: new Set(held?.ok === true ? held.value.rows.map((x) => x.typeId) : []) };
  })();
  c.s.bpKey = c.s.planKey; c.s.bps = p;
  p.then((model) => { c.s.bpsRead = { of: p, model }; }, () => { if (c.s.bps === p) c.s.bps = null; });
  return p;
}
/** The rows of a blueprint the player owns only away from the ticked places; none when a ticked place has one. */
export function outsideRows(s: WState, m: BpModel, id: number): readonly BlueprintRow[] {
  const rows = rowsFor(m.av, id);
  return rows.some((r) => s.places.includes(r.placeId)) ? [] : rows;
}

/**
 * The level the plan runs `id` at, as the Blueprints step says it: that of the blueprint at a ticked place, where copies of different levels
 * each run at their own ("2 to 8"), else the one level a blueprint owned only elsewhere is planned at.
 */
function plannedLevels(here: readonly BlueprintRow[], rows: readonly BlueprintRow[], id: number): { me: string; te: string } | null {
  const at = levelSpan(here, id), one = here.length > 0 ? null : safeLevels(rows, id);
  const span = (lo: number, hi: number): string => (lo === hi ? String(lo) : `${lo} to ${hi}`);
  if (at !== null) return { me: span(at.low.me, at.high.me), te: span(at.low.te, at.high.te) };
  const best = one ?? bestLevels(rows);
  return best === null ? null : { me: String(best.me), te: String(best.te) };
}

export function stepBlueprints(c: Ctx, body: HTMLElement): StepView {
  const { s } = c;
  const targets = targetsOf(s) ?? [];
  const heading = el('h3', { text: 'Blueprints' });
  let model: BpModel | null = null;
  let failure: string | null = null;
  let dead = false;
  const invalid = (): boolean => s.assumedIds.some((id) => { const a = s.assumed.get(id); return a === undefined || !valid(a.me, 10) || !valid(a.te, 20); });

  const changed = (): void => { if (!dead) c.changed(); };
  body.replaceChildren(heading, skeleton());
  const draw = (m: BpModel): void => {
    if (dead) return;
    const kids: HTMLElement[] = [heading];
    const av = m.av;
    if (!av.ok) {
      if (av.state === 'not-official') kids.push(msg('warn', 'official-state', 'Needs the official install', `${OFFICIAL} Industry cannot read your blueprints from this install, so every blueprint below is planned at the values you enter, marked assumed.`));
      else if (av.state === 'sharing-off') kids.push(msg('off', 'official-state', 'Sharing is off in Assets', 'Industry reads your blueprints through Assets, and Assets is not sharing them. Every blueprint below is planned at the values you enter, marked assumed.'));
      else if (av.state === 'no-data') kids.push(msg('off', 'official-state', 'Assets cannot open its data', 'Industry reads your blueprints through Assets, which has no data to read yet. Every blueprint below is planned at the values you enter, marked assumed.'));
      else kids.push(msg('error', 'msg-error', 'Your blueprints could not be read', `${sentence(plainError(av.message))} Every blueprint below is planned at the values you enter, marked assumed.`));
    }
    const states = m.list.map((b) => {
      const rows = rowsFor(av, b.id);
      const best = plannedLevels(rows.filter((r) => s.places.includes(r.placeId)), rows, b.id);
      if (!av.ok) return { b, state: 'unknown', chip: 'No data', best: null as { me: string; te: string } | null };
      if (rows.length === 0 && m.corp.has(b.id)) return { b, state: 'owned', chip: '', best: null };
      if (rows.length === 0) return { b, state: 'missing', chip: 'No BPO', best: null };
      if (best === null) return { b, state: 'unknown', chip: 'owned, ME/TE unknown', best: null };
      return { b, state: 'owned', chip: '', best };
    });
    if (av.ok && states.some((x) => x.state === 'unknown')) {
      const signIn = btn('sign-in', 'Sign in again', { on: () => c.deps.signIn?.() });
      kids.push(msg('warn', 'scope-state', 'ME and TE are not readable', 'Your blueprints are listed as owned, but the character does not allow Industry to read them, so their ME and TE are unknown. Enter the values to plan with; they are marked assumed.', signIn));
    }
    // A formula has no ME or TE: it is never an assumed level, so nothing is sent for it.
    s.assumedIds = states.filter((x) => x.state !== 'owned' && !x.b.formula).map((x) => x.b.id);
    // An assumed original defaults to the usual research, ME 10 and TE 20; the user edits it when theirs differs.
    for (const id of s.assumedIds) if (!s.assumed.has(id)) s.assumed.set(id, { me: String(ASSUMED_ME), te: String(ASSUMED_TE) });
    const table = el('div', { cls: 'in-rows' });
    // One table for every state (board frames 40-44): a missing blueprint or formula is a row, not a message of its own.
    const wide = 'in-w12';
    table.append(head(wide, ['Blueprint', 'Source', 'ME / TE', 'Build or buy']));
    const missing = states.filter((y) => y.state === 'missing');
    const decisionOf = (id: number): HTMLElement => {
      const keys = s.bpNodes.get(id) ?? [];
      const dec = toggle(el('span', { cls: 'in-toggle', t: 'decision-toggle' }), ['Build', 'Buy'], keys.length > 0 && keys.every((k) => s.dec.has(k)) ? 1 : 0, (i) => {
        for (const k of keys) { decidedAlone(s.dec, k); if (i === 1) s.dec.add(k); else s.dec.delete(k); }
        changed();
      });
      dec.setAttribute('data-id', String(id));
      return dec;
    };
    states.forEach((x, i) => {
      const row = el('div', { cls: `in-cols ${wide} in-row`, t: 'bp-row' });
      row.setAttribute('data-id', `b${i}`);
      const source = el('span', { t: 'bp-source' });
      source.setAttribute('data-s', x.state);
      const levels = el('span', { cls: 'in-mono' });
      if (x.b.formula) {
        // A dash, no inputs: a formula is not researched, so it has no ME or TE.
        if (x.state === 'missing') source.append(chip('assumed-chip', 'warn', MISSING_CHIP));
        else source.textContent = x.state === 'owned' || x.state === 'unknown' && x.chip.startsWith('owned') ? 'Owned' : 'Not read';
        levels.className = 'in-mono in-dim';
        levels.setAttribute('data-t', 'bp-none');
        levels.setAttribute('aria-label', 'A formula has no ME or TE');
        levels.textContent = '—';
      } else if (x.state === 'owned' && x.best !== null) {
        source.textContent = 'Owned';
        levels.append(el('span', { t: 'bp-me', text: x.best.me }), document.createTextNode(' / '), el('span', { t: 'bp-te', text: x.best.te }));
      } else {
        source.append(chip('assumed-chip', 'warn', x.state === 'missing' ? MISSING_CHIP : x.chip));
        const a = s.assumed.get(x.b.id) as { me: string; te: string };
        const input = (which: 'me' | 'te'): HTMLElement => {
          const t = which;
          const max = t === 'me' ? 10 : 20;
          const i = el('input', { cls: 'in-input', t: 'bp-me' });
          if (t === 'te') i.setAttribute('data-t', 'bp-te');
          i.value = a[t]; i.setAttribute('size', '2'); i.setAttribute('aria-label', t === 'me' ? 'Assumed ME' : 'Assumed TE');
          if (!valid(a[t], max)) i.setAttribute('aria-invalid', 'true');
          i.addEventListener('input', () => {
            a[t] = i.value;
            if (valid(i.value, max)) i.removeAttribute('aria-invalid'); else i.setAttribute('aria-invalid', 'true');
            changed();
          });
          return i;
        };
        levels.append(input('me'), document.createTextNode(' / '), input('te'), document.createTextNode(' '), el('span', { cls: 'in-dim', text: 'assumed' }));
      }
      // Only a missing blueprint or formula has a choice; the others are owned or unread, so the column holds a dash.
      const choice = x.state === 'missing' ? decisionOf(x.b.id) : el('span', { cls: 'in-dim', t: 'bp-owned', text: '—' });
      row.append(lab('Blueprint', itemCell(c.icons, { typeId: x.b.id, name: x.b.name, variant: 'bp' })), lab('Source', source), lab('ME / TE', levels), lab('Build or buy', choice));
      table.append(row);
    });
    kids.push(table);
    if (missing.length > 0) {
      // ONE note for every missing item (board frame 40); the bulk button is the line under it.
      const n = missing.length;
      const note = el('p', { cls: 'in-note', t: 'bp-missing-note', text: `${n === 1 ? '1 blueprint is' : `${n} blueprints are`} not in your assets. Industry plans a blueprint at ME 10 and TE 20 unless you enter other levels (marked assumed); a formula has no ME or TE. Choose Buy to buy the item instead of building it.` });
      note.setAttribute('data-k', 'warn');
      const holder = el('div', { cls: 'in-wchips' });
      holder.append(btn('buy-all-missing', 'Buy all missing', { on: () => {
        // The same decision keys a single Buy writes; the rows are drawn again so every toggle shows it.
        // A project target (depth 0) is a product the player asked to build: the bulk press never turns it into a Buy (its own toggle still can).
        void planNodes(c, targets).then((nodes) => {
          if (dead) return;
          const asked = new Set(nodes.filter((n) => n.depth === 0).map((n) => n.key));
          for (const x of missing) for (const k of s.bpNodes.get(x.b.id) ?? []) if (!asked.has(k)) { decidedAlone(s.dec, k); s.dec.add(k); }
          if (model !== null) draw(model);
          changed();
        }).catch(() => undefined);
      } }));
      kids.push(note, holder);
    }
    body.replaceChildren(...kids);
  };
  void (async () => {
    try { model = await bpModel(c, targets); draw(model); } catch (e) { failure = errText(e); if (!dead) body.replaceChildren(heading, msg('error', 'msg-error', 'The blueprints could not be listed', failure)); }
    changed();
  })();
  return { dispose: () => { dead = true; }, blocked: () => model === null || failure !== null || invalid() };
}

/** A table head row; the columns in `num` hold right-aligned numbers, so their head cell is right-aligned too (board `tbl`). */
export function head(cls: string, labels: string[], num: readonly number[] = []): HTMLElement { const h = el('div', { cls: `in-cols ${cls} in-head` }); h.append(...labels.map((l, i) => el('span', num.includes(i) ? { cls: 'in-num', text: l } : { text: l }))); return h; }
