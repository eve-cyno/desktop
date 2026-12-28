// The Prices panel, built from the board plugin-industry-prices.html: search ONE product, read its Recipe and list the Recipe materials,
// one price state per row. The estimate shows first, depth fills in; ages come from the cell's asOf/fetchedAt against the
// injected clock and are redrawn on an injected-timer tick. Money is bigint hundredths end to end and printed digit for digit, never through a Number.
// Every hook, class and state the panel writes is declared below; test/design.test.ts holds them against the board. No HTML strings: text goes through textContent.
import { savedText } from '../plan/job-guard.js';
import type { MarketCell, PriceCell, PriceCache, RequestOptions } from '../prices/cache.js';
import { ageMs, FAILED_RETRY_MS } from '../prices/cache.js';
import { toPriceEntry } from '../prices/entry.js';
import type { HubKey } from '../prices/hubs.js';
import { hubOf } from '../prices/hubs.js';
import type { Timer } from '../prices/gateway.js';
import { ageText, el, grp, icon, iskShort } from './dom.js';
import { IconLoader, bootIconPort, copyNameButton, hubPrices, itemCell, itemThumb, priceCell } from './item.js';
import { MyMarketControl, nameOf } from './market.js';
import { toggle } from './wizard-steps.js';
import { INV_HINT, INV_KEYS, LJ, capName, haulForm, haulText, hoursOf, invBad, invLevels, invText, longestCtl, longestMark, markOf, noteOf, rowOf as assumeRow, slotText, slotsError, slotsTable, slotsView } from './assume-rows.js';
import type { InvT, SlotKind, SlotPilot } from './assume-rows.js';
import { KINDS, slotBad } from './defaults-panel.js';
import { capJobsText, factKind, factLine, planJobsText, readFailure } from './codes.js';
import { dur } from './slots.js';
import { atLeastText } from '../track/result.js';
import { REPLAN_MOVED, REPLAN_UNREADABLE } from '../track/replan.js';
import type { ReplanDraft, ReplanPlan, UndoChange } from '../track/replan.js';
import type { ReplanSeam } from '../track/session.js';
import { THIRTY_DAYS_S } from '../plan/longest.js';
import type { JobRow } from '../plan/longest.js';
import type { MarketDeps } from './market.js';
import { HUB_LABEL, basisOf, heldCost, homeOf, isStoredV2, marketReady, shortfallOf, walk, withSide } from '../prices/basis.js';
import type { BasisSide, Haul, StoredBasis, StoredBasisV1, StoredBasisV2 } from '../prices/basis.js';
import { parseIsk } from '../store/schema.js';
import type { Assume, MyMarket, ProjectEntry, SlotLimits } from '../store/schema.js';
import { counted } from '../plural.js';
import { focusBack, focusSpot } from './focus-keep.js';
import type { FocusSpot } from './focus-keep.js';

export const HOOKS = ['assume-inv', 'prices-panel', 'price-search', 'price-search-go', 'search-results', 'search-result', 'product', 'product-name', 'msg-loading', 'msg-error', 'msg-empty', 'retry',
  'price-line', 'price-progress', 'materials', 'material-row', 'mat-name', 'mat-qty', 'mat-unit', 'mat-total', 'mat-state', 'mat-source', 'mat-age', 'price-retry', 'mat-error', 'mat-note',
  'product-rows', 'product-row', 'prod-name', 'prod-qty', 'prod-unit', 'prod-total', 'prod-state', 'prod-source', 'prod-age', 'prod-error', 'product-compare',
  'materials-total', 'total-amount', 'total-note', 'item', 'price-refresh', 'price-basis', 'price-basis-pick', 'reprice-dialog', 'reprice-cancel', 'reprice-confirm', 'haul-off', 'use-defaults',
  'assumptions', 'assume-home-ro', 'assume-home-change', 'assume-haul', 'haul-edit', 'longest-opt', 'longest-custom', 'assume-apply', 'assume-capjobs', 'replan-prompt', 'replan',
  'replan-cancel', 'replan-facts', 'replan-fact', 'replan-later', 'undo-ask', 'undo-ask-undo', 'undo-ask-cancel', 'assume-mark', 'assume-reset', 'basis-change', 'change-undo', 'estimate-chip', 'estimate-note', 'reprice-now'];
export const CLASSES = ['in-body', 'in-psearch', 'in-input', 'in-btn', 'in-ico', 'in-hits', 'in-hit', 'in-name', 'in-dim', 'in-mono', 'in-note', 'in-prod', 'in-sub', 'in-sk', 'in-skel',
  'in-skel-w6', 'in-skel-w8', 'in-age', 'in-msg', 'in-pline', 'in-prog', 'in-rows', 'in-row', 'in-cols', 'in-head', 'in-prp', 'in-pr-tot', 'in-num', 'in-pr-state', 'in-chip', 'in-agechip',
  'in-pr-note', 'in-item', 'in-pxline', 'in-lab', 'in-box', 'in-bact', 'in-toggle', 'ind-assume', 'ind-row', 'ind-ctl', 'ind-mark', 'ind-opts', 'ind-opt', 'ind-custom', 'in-err', 'in-facts',
  'in-notice', 'in-nact', 'in-link'];
export const STATES = ['queued', 'fetching', 'estimate', 'depth', 'failed'];

export interface PricesEngine {
  search(p: { text: string; kind: 'buildable'; limit: number }): Promise<unknown>;
  recipe(p: { typeId: number }): Promise<unknown>;
}

export interface PricesDeps {
  engine: PricesEngine;
  cache: Pick<PriceCache, 'request' | 'cell' | 'on' | 'requestMarket' | 'marketCell'>;
  /** Epoch ms now, read for every age. */
  nowMs: () => number;
  /** Redraws the ages every TICK_MS; the fake clock in tests. */
  timer: Timer;
  hub?: HubKey;
  /** The stored default Home: the Prices tab edits it (the same key as Projects > Defaults); a page with `readOnly` only names its own Home. */
  store?: MarketDeps['store'];
  /** The Home the header names (a project's, from track-pages). Absent: the Prices tab, which edits the stored Home through `store`. */
  readOnly?: MarketDeps['readOnly'];
  structures?: MarketDeps['structures'];
  permissions?: MarketDeps['permissions'];
  characters?: MarketDeps['characters'];
  gateway?: MarketDeps['gateway'];
  /**
   * The project this page prices: with it the page opens with the price basis picker. A change asks first (reprice-dialog);
   * Re-price calls `reprice`, which writes the project's next revision. Without it the page is the product search alone.
   */
  project?: ProjectPrices;
}

export interface ProjectPrices {
  /** The basis the head revision holds: absent is hub sell. */
  basis: StoredBasis | undefined;
  /** The project's own market, when it has one: the "My market" option is off without it. */
  market?: { basis: StoredBasisV1; name: string };
  /** The page's own bar and project sub-nav: drawn above the panel, and dimmed with it while the re-price dialog is open. */
  chrome?: HTMLElement[];
  /** The project's target product: the page opens on its price block instead of the idle search. An empty name is read from the recipe. */
  product?: { typeId: number; name: string };
  /** The current price defaults as a v2 basis (side, hub, Home, hauling), read when the page opens; absent when the plugin has no settings. */
  defaults?: StoredBasisV2;
  /** The head revision's raw stored `priceBasis`, whatever it is (undefined when absent); Undo of "Use my defaults" sends it back exactly. */
  stored?: unknown;
  /** The head revision's cost total in hundredths of ISK; null when it is unknown. Read before and after a re-price for the change line. */
  total?(): bigint | null;
  /** Writes the next revision with this basis (absent: hub sell); never throws. */
  reprice(basis: StoredBasis | undefined): Promise<{ ok: true; /** What the new total leaves out; the change line says it. */ notes?: readonly string[] } | { ok: false; message: string }>;
  /** The head revision's assumptions, read at each draw (absent: 30 days, slots from the pilots). */
  assume?(): Assume;
  /** The head's summary, read before and after a Longest job change for its change line. */
  summary?(): ProjectEntry['summary'] | undefined;
  /** The project's re-plan seam; with it the Assumptions block draws the Longest job row. */
  replan?: ReplanSeam;
  /** A type's name for the job-limit refusal and the facts list. */
  typeName?(typeId: number): string;
  /** The head revision number; the pass-1 counts are kept per head revision. Internal: never shown on the page. */
  rev?(): number;
  /** The pilots of the Slots per pilot row, in order (the project's characters, then any other pilot its limits name); with it the row is drawn. */
  pilots?(): SlotPilot[];
  /** The default slot limits Reset sends back (undefined: none). */
  defaultSlots?(): SlotLimits | undefined;
  /** your pilots' lowest invention levels, read for Reset (null: their skills could not be read); with it the Invention skills row is drawn. */
  inventionDefault?(): Promise<InvT | null>;
  /** Whether the project has invention jobs, started and delivered ones too; undefined (or absent) when that is not known yet. */
  invents?(): boolean | undefined;
  /** The head input's invention levels, shown when the project's assumptions hold none (absent: 0/0/0). */
  headInvention?: InvT;
}

/** The started-jobs sentence of the Longest job questions (board indJobs). */
const jobsSentence = (k: number): string =>
  `${counted(k, 'job')} of this plan ${k === 1 ? 'is' : 'are'} already started or delivered; ${k === 1 ? 'it stays' : 'they stay'} in the project's history.`;

/** A summary's finish, jobs and cost as a job-changing row's change line reads them; "unknown" when the summary lacks one. */
const finishOf = (s: ProjectEntry['summary'] | undefined): string => {
  if (s?.finishAt === undefined) return 'unknown';
  const t = Date.parse(s.finishAt) - Date.parse(s.asOf);
  return Number.isFinite(t) && t >= 0 ? `${atLeastText(s.finishAtLeast)}${dur(Math.round(t / 1000))}` : 'unknown';
};
const jobsOf = (s: ProjectEntry['summary'] | undefined): string => (typeof s?.jobsTotal === 'number' ? grp(String(s.jobsTotal)) : 'unknown');
const costOf = (s: ProjectEntry['summary'] | undefined): string => {
  if (s?.costTotal === undefined) return 'unknown';
  try { return iskShort(Number(parseIsk(s.costTotal)) / 100); } catch { return 'unknown'; }
};

/** The hubs' display names (the cache only knows keys). */
export const HUB_NAMES: Record<HubKey, string> = { jita: 'Jita 4-4', amarr: 'Amarr VIII', dodixie: 'Dodixie IX', rens: 'Rens VI', hek: 'Hek VIII' };
export const TICK_MS = 30_000;
const OLD_MS = 3_600_000;
const SEARCH_LIMIT = 20;

interface Hit { typeId: number; name: string; group: string }
/** A recipe input. The quantity is a bigint: the client reviver hands integers above 2^53 as bigints, and a sum of inputs may pass it. */
interface Material { typeId: number; quantity: bigint; name: string }
/** Above this a quantity is shown digit for digit but not priced: the row is an error row, never a skip and never a rounded total. */
const MAX_QTY = BigInt(Number.MAX_SAFE_INTEGER);
type Status = 'idle' | 'hits' | 'loading' | 'error' | 'ready';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Hundredths of ISK as `1,234.50`; null is a dash. */
export function iskFull(h: bigint | null): string {
  if (h === null) return '—';
  const neg = h < 0n; const n = neg ? -h : h;
  const r = n % 100n;
  return `${neg ? '-' : ''}${grp((n / 100n).toString())}.${r < 10n ? '0' : ''}${r.toString()}`;
}

/** ISK in one short figure for the compare line: `1.31B`, `47.31M`, else the full figure. */
export function shortIsk(h: bigint): string {
  const n = Number(h) / 100;
  return n >= 999_995_000 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : iskFull(h);
}

const utcTime = (iso: string): string | null => { const t = Date.parse(iso); return Number.isFinite(t) ? `${new Date(t).toISOString().slice(11, 16)} UTC` : null; };

/** An integer quantity as a bigint, a number or a bigint alike; anything else is not a quantity. */
const qtyOf = (q: unknown): bigint | null => (typeof q === 'bigint' ? q : typeof q === 'number' && Number.isInteger(q) ? BigInt(q) : null);

/** The activity the page prices: manufacturing, else the reaction, else the first with inputs. */
function pickActivity(recipe: unknown): Record<string, unknown> | undefined {
  const acts = isRec(recipe) && Array.isArray(recipe.activities) ? recipe.activities.filter(isRec) : [];
  return acts.find((a) => a.activity === 1) ?? acts.find((a) => a.activity === 11) ?? acts.find((a) => Array.isArray(a.inputs) && a.inputs.length > 0);
}

/** Units of `typeId` one run of the picked activity makes: its `outputs` entry for the type, 1 when the answer names none (or a non-positive one). */
function outputPerRun(recipe: unknown, typeId: number): bigint {
  const pick = pickActivity(recipe);
  const outs = pick && Array.isArray(pick.outputs) ? pick.outputs.filter(isRec) : [];
  const q = outs.filter((o) => o.typeId === typeId).reduce<bigint>((a, o) => a + (qtyOf(o.quantity) ?? 0n), 0n);
  return q > 0n ? q : 1n;
}

/**
 * The Recipe materials of a recipe answer: the picked activity (see pickActivity); one entry per type,
 * the quantities summed exactly as bigints. Every input with an integer quantity is kept, a bigint one included.
 */
function materialsOf(recipe: unknown): { typeId: number; quantity: bigint }[] {
  const pick = pickActivity(recipe);
  const inputs = pick && Array.isArray(pick.inputs) ? pick.inputs.filter(isRec) : [];
  const by = new Map<number, bigint>();
  for (const i of inputs) {
    const q = qtyOf(i.quantity);
    if (typeof i.typeId === 'number' && q !== null) by.set(i.typeId, (by.get(i.typeId) ?? 0n) + q);
  }
  return [...by].map(([typeId, quantity]) => ({ typeId, quantity }));
}

interface Row { m: Material; cell: PriceCell | undefined; unit: bigint | null; total: bigint | null; source: string | null; chip: 'queued' | 'fetching' | 'estimate' | 'depth' | 'failed'; label: string; tooLarge: boolean }

export interface PricesView {
  /** The page leaves the screen but stays as it is, with all that was typed in it: only its timer stops. */
  pause(): void;
  /** The page is on screen again: drawn for now, and the timer runs. Does nothing on a page that runs. */
  resume(): void;
  /** The page is gone for good. */
  dispose(): void;
}

export function mountPrices(root: HTMLElement, d: PricesDeps): PricesView {
  const hubKey: HubKey = d.hub ?? 'jita';
  const hubName = HUB_NAMES[hubKey];
  let status: Status = 'idle';
  let hits: Hit[] = [];
  let productName = '';
  let mats: Material[] = [];
  /** Units of the product one run makes (the picked activity's `outputs`); the compare line sets it against one run's materials. */
  let perRun = 1n;
  let seq = 0;
  let last: () => void = () => undefined;
  let tick: unknown = null;
  let off: (() => void) | null = null;

  const chip = (t: string, s: string, text: string): HTMLElement => { const c = el('span', { cls: 'in-chip', t, text }); c.setAttribute('data-s', s); return c; };
  const btn = (t: string, label: string, o: { ico?: string; id?: string; off?: boolean; on: () => void }): HTMLButtonElement => {
    const b = el('button', { cls: 'in-btn', t });
    b.type = 'button';
    if (o.off) b.setAttribute('disabled', '');
    if (o.id !== undefined) b.setAttribute('data-id', o.id);
    if (o.ico !== undefined) b.append(icon(o.ico, 'in-ico'));
    b.append(document.createTextNode(label));
    if (!o.off) b.addEventListener('click', o.on);
    return b;
  };
  const msg = (kind: string, t: string, title: string, text: string, extra?: HTMLElement): HTMLElement => {
    const m = el('div', { cls: 'in-msg', t });
    m.setAttribute('data-k', kind);
    m.append(el('b', { text: title }), el('span', { text }));
    if (extra) m.append(extra);
    return m;
  };

  // The search block is built once: the input keeps its node and its focus across every price event and every age tick.
  const panel = el('div', { cls: 'in-body', t: 'prices-panel' });
  const box = el('div', { cls: 'in-psearch' });
  const input = el('input', { cls: 'in-input', t: 'price-search' });
  input.setAttribute('type', 'search');
  input.setAttribute('aria-label', 'Search a product');
  input.setAttribute('placeholder', 'Search, e.g. Hurricane');
  const go = btn('price-search-go', 'Search', { ico: 'search', on: () => { void search(); } });
  input.addEventListener('keydown', (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') void search(); });
  box.append(input, go);
  // The price basis: drawn only for a project. `current` is what the head revision holds; `asked` is a choice waiting on the dialog.
  const basisHost = el('div');
  // The re-price dialog sits in the board's overlay (in-ovl > in-ovl-under + in-box); both nodes persist so focus survives.
  const ovl = el('div');
  const under = el('div');
  let current: BasisSide = d.project?.basis?.side ?? 'sell';
  let asked: BasisSide | null = null;
  let repricing = false;
  let failure = '';
  const hubShort = hubName.split(' ')[0]!;
  const sideName = (b: BasisSide): string => (b === 'sell' ? `${hubShort} sell` : b === 'buy' ? `${hubShort} buy` : `My market: ${d.project?.market?.name ?? ''}`);
  // The basis the project holds now: a re-price sends it back with only the side moved, so a v2 basis keeps its Home, haul and default markers.
  let held: StoredBasis | undefined = d.project?.basis;
  /** The raw value the head revision stores, as the last re-price left it: Undo of "Use my defaults" sends it back as it was (a raw v1 sell does not round-trip). */
  let exact: unknown = d.project?.stored;
  const sameData = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  const canon = (x: unknown): unknown => (x === null || typeof x !== 'object' ? x : Array.isArray(x) ? x.map(canon) : Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon((x as Record<string, unknown>)[k])])));
  /** An old project (v1 or absent basis) whose price differs from the defaults in side, hub, Home or hauling: the one case "Use my defaults" is offered. */
  const defaultsDiffer = (): boolean => {
    const df = d.project?.defaults;
    if (df === undefined || isStoredV2(held)) return false;
    const p = basisOf({ priceBasis: held });
    return p.side !== df.side || p.hub !== df.hub || !sameData(homeOf(p), df.home ?? null) || !sameData(p.haul ?? null, df.haul ?? null);
  };
  const basisFor = (b: BasisSide): StoredBasis | undefined => (b === 'market' ? d.project?.market?.basis : withSide(held, b, d.project?.market?.basis.market, hubKey));
  const totalText = (h: bigint | null): string => (h === null ? '\u2014' : iskShort(Number(h) / 100));
  /** " \u00b7 Total a \u2192 b" of a change line; one figure when the two totals differ by less than it shows, nothing when the project had no total and has none now. */
  const totalPair = (a: bigint | null, b: bigint | null): string => {
    if (a === null && b === null) return '';
    const [from, to] = [totalText(a), totalText(b)];
    return from === to && a !== b ? ` \u00b7 Total ${from}, changed by less than shown` : ` \u00b7 Total ${from} \u2192 ${to}`;
  };
  /** The rows whose change re-plans the project (one flow: plan, ask, save, Undo). */
  type ChangeRow = 'slots' | 'longest' | 'invention';
  type RowId = 'prices' | 'home' | 'hauling' | ChangeRow;
  const isChange = (row: RowId): row is ChangeRow => row === 'slots' || row === 'longest' || row === 'invention';
  /** The change line with Undo (absent when there is nothing to restore); it sits in the row it changed. */
  let note: { row: RowId; line: string; undo?: () => void } | null = null;
  /** The re-price in flight: the Home picker's flush waits for it. */
  let inflight: Promise<unknown> = Promise.resolve();
  // ---- The job-changing rows. `ask` is a question waiting on the user (no write yet, or an Undo the store refused for started jobs),
  // in the row that changed: `what` names the change, `undoWhat` its reverse, `next` the assumptions the draft was planned with.
  const seam = d.project?.replan;
  const capNow = (): number => d.project?.assume?.().longestJobS ?? THIRTY_DAYS_S;
  const assumeNow = (): Assume => d.project?.assume?.() ?? { longestJobS: THIRTY_DAYS_S, fromSlots: true };
  const typeNameOf = (t: number): string => d.project?.typeName?.(t) ?? `Type ${t}`;
  type Ask = { kind: 'started' | 'facts'; row: ChangeRow; draft: ReplanDraft; what: string; undoWhat: string; before: ProjectEntry['summary'] | undefined; next: Assume }
    | { kind: 'undo'; row: ChangeRow; k: number; change: UndoChange; undoWhat: string };
  let ask: Ask | null = null;
  let ljCustom = false, ljText = '', ljBad = false;
  /** The job-limit refusal, in the row whose change it refused. */
  let capLine: { row: ChangeRow; text: string } | null = null;
  /**
   * Pass 1's jobs of the head, for the option counts: null until the preview lands. One preview per head revision (`ljAt`, when the
   * project reads its head revision); a write drops an answer still on its way.
   */
  let ljRows: JobRow[] | null = null;
  /** The counts from `ljRows` are about (ReplanDraft.jobsAbout). */
  let ljAbout = false;
  let ljAt: number | undefined;
  let previewAsked = false, previewing = false, previewEpoch = 0;
  /** A head that moved since the counts were read (another write, elsewhere) drops them; the draw then asks again. */
  const syncRev = (): void => {
    const rv = d.project?.rev?.();
    if (rv === undefined || rv === ljAt || (ljRows === null && !previewAsked)) return;
    if (previewing) { previewEpoch += 1; previewing = false; }
    ljRows = null; previewAsked = false;
  };
  const askPreview = (): void => {
    if (seam === undefined || repricing || ljRows !== null || previewAsked) return;
    previewAsked = true; previewing = true; ljAt = d.project?.rev?.();
    const epoch = previewEpoch;
    void seam.preview().then((r) => {
      if (epoch !== previewEpoch || disposed) return;
      previewing = false;
      if (r !== null) { ljRows = r.pass1Jobs; ljAbout = r.jobsAbout === true; drawBasis(); }
    }, () => { if (epoch === previewEpoch) previewing = false; });
  };
  /** A write starts: a preview still on its way is for the old head, so its answer is dropped and the next draw asks again. */
  const writeStarts = (): void => { previewEpoch += 1; if (previewing) { previewing = false; previewAsked = false; } };
  const headMoved = (): void => { ljRows = null; previewAsked = false; ljAt = undefined; };
  let homeOpen = false;
  let haulOpen = false;
  const haulTyped = new Map<string, string>();
  /** The controls of a persistent node (the Home picker) that a running change switched off, switched on again at the next draw. */
  const locked = new Set<HTMLElement>();
  const homeName = (m: MyMarket | null): string => (m === null ? 'Not used' : nameOf(m));
  const haulName = (h: Haul | undefined): string => haulText(h, 'Hauling not included');
  /** The market the project's held basis prices from, or undefined under a hub basis. A structure is never a project basis (track-pages). */
  const basisMarket = (): Exclude<MyMarket, { kind: 'structure' }> | undefined => {
    if (current !== 'market') return undefined;
    const now = basisOf({ priceBasis: held });
    const mounted = d.project?.basis?.side === 'market' ? d.project.basis.market : d.project?.market?.basis.market;
    const at = now.side === 'market' ? now.market : mounted;
    return at === undefined || at.kind === 'structure' ? undefined : at;
  };
  const marketShort = (m: Exclude<MyMarket, { kind: 'structure' }>): string => (m.kind === 'hub' ? HUB_LABEL[m.hub] : m.name.split(' - ')[0]!);
  const isSettingsHub = (m: Exclude<MyMarket, { kind: 'structure' }>): boolean => m.kind === 'hub' && m.hub === hubKey;
  /** One type at the basis market: the hub's own cell when it is the page's hub, else the market read (as wizard-plan marketCellOf). */
  const marketCellOf = (m: Exclude<MyMarket, { kind: 'structure' }>, typeId: number): MarketCell | undefined => {
    if (isSettingsHub(m)) { const x = d.cache.cell(typeId); return x === undefined ? undefined : { typeId, pending: x.pending, ...(x.depth ? { depth: x.depth } : {}) }; }
    return d.cache.marketCell(m.kind === 'hub' ? hubOf(m.hub) : { region: m.regionId, station: m.stationId }, typeId);
  };
  /** Reads the basis market for the shown types; the page's hub is read by `request`. A landed read redraws through `cache.on`. */
  const readBasisMarket = (ids: number[], o: RequestOptions = {}): void => {
    const m = basisMarket();
    if (disposed || m === undefined || isSettingsHub(m) || ids.length === 0) return;
    void d.cache.requestMarket(m.kind === 'hub' ? hubOf(m.hub) : { region: m.regionId, station: m.stationId }, ids, o).then(() => { if (!disposed) render(); }, () => undefined);
  };
  /**
   * The one way a saved project's price assumptions change: `sent` goes to `proj.reprice` once, and only an accepted write moves the page
   * (`next` is what the page then holds, `sent` when absent). A change leaves a line with Undo in its row; an Undo (`undo`) leaves none.
   * Undo sends `undoWire` (the exact value the head revision held) or the previous basis. Resolves true when the re-price was written.
   */
  const apply = (o: { row: RowId; sent: StoredBasis | undefined; next?: StoredBasis | undefined; line: (before: bigint | null, after: bigint | null) => string; undo?: boolean; undoWire?: unknown; dialog?: boolean; noUndo?: boolean }): Promise<boolean> => {
    const proj = d.project;
    if (!proj || repricing || (asked !== null && o.dialog !== true)) return Promise.resolve(false);
    repricing = true; failure = ''; note = null; ask = null; capLine = null; writeStarts();
    const previous = held;
    const before = proj.total?.() ?? null;
    const wasOut = proj.summary?.()?.costLacks?.books !== undefined;
    // Re-price itself (`noUndo`) says every outcome in one place, the line under its button; a refused change goes to the panel's failure line.
    const refused = (text: string): void => { if (o.noUndo === true) note = { row: o.row, line: text }; else failure = text; };
    const run = (async (): Promise<boolean> => {
      try {
        const r = await proj.reprice(o.sent);
        if (!r.ok) { refused(r.message); return false; }
        headMoved();
        held = 'next' in o ? o.next : o.sent; exact = structuredClone(o.sent); current = held?.side ?? 'sell'; readBasisMarket(shownIds()); if (!disposed) render();
        // The header's market read follows a Home that changed, whichever row changed it (the page is drawn, so the shown types and the held Home are the new ones).
        if (!disposed && !sameData(homeOf(basisOf({ priceBasis: previous })), homeOf(basisOf({ priceBasis: held })))) void market.demand();
        const left = (r.notes ?? []).join(' \u00b7 ');
        // An Undo leaves no line, unless its total leaves something out.
        if (o.undo === true) { if (left !== '') note = { row: o.row, line: left }; } else {
          const wire = 'undoWire' in o ? o.undoWire : previous;
          const out = proj.summary?.()?.costLacks?.books;
          const books = out === undefined ? '' : `${wasOut ? 'still ' : ''}an estimate, ${counted(out, 'order book')} not read`;
          note = { row: o.row, line: [o.line(before, proj.total?.() ?? null), books, left].filter((x) => x !== '').join(' \u00b7 '), ...(o.noUndo === true ? {} : { undo: () => { dropPick(o.row === 'home'); void apply({ row: o.row, sent: wire as StoredBasis | undefined, next: previous, line: () => '', undo: true }); } }) };
        }
        return true;
      } catch (e) {
        refused(savedText(e, 'The project could not be re-priced.'));
        return false;
      } finally {
        repricing = false;
        if (o.dialog === true) asked = null;
        if (!disposed) drawBasis();
      }
    })();
    inflight = run;
    drawBasis();
    return run;
  };
  const v2Held = (): StoredBasisV2 | null => (isStoredV2(held) ? held : null);
  const setSide = (side: 'sell' | 'buy', back = false): Promise<boolean> => {
    const cur = v2Held();
    if (cur === null) return Promise.resolve(false);
    const next = structuredClone(cur);
    next.side = side; next.from = { ...cur.from, side: back };
    return apply({ row: 'prices', sent: next, line: (a, b) => (back && cur.side === side ? `Prices: back to your defaults${totalPair(a, b)}` : `Prices: ${sideName(cur.side)} \u2192 ${sideName(side)}${totalPair(a, b)}`) });
  };
  const setHome = (home: MyMarket | null, fromHome: boolean, undo = false, back = false): Promise<boolean> => {
    const cur = v2Held();
    if (cur === null) return Promise.resolve(false);
    const was = cur.home ?? null;
    const next = structuredClone(cur);
    next.from = { ...cur.from, home: fromHome };
    if (home === null) delete next.home; else next.home = structuredClone(home);
    return apply({ row: 'home', sent: next, ...(undo ? { undo: true } : {}), line: (a, b) => (back ? `Home market: back to your defaults${totalPair(a, b)}` : `Home market: ${homeName(was)} \u2192 ${homeName(home)}${totalPair(a, b)}`) });
  };
  const setHaul = (haul: Haul | undefined, fromHaul: boolean, back = false): Promise<boolean> => {
    const cur = v2Held();
    if (cur === null) return Promise.resolve(false);
    const was = cur.haul;
    const next = structuredClone(cur);
    next.from = { ...cur.from, haul: fromHaul };
    if (haul === undefined) delete next.haul; else next.haul = { ...haul };
    return apply({ row: 'hauling', sent: next, line: (a, b) => (back ? `Hauling: back to your defaults${totalPair(a, b)}` : `Hauling: ${haulName(was)} \u2192 ${haulName(haul)}${totalPair(a, b)}`) });
  };
  const resetPrices = (): void => { const df = d.project?.defaults, cur = v2Held(); if (df === undefined || cur === null) return; void setSide(df.side, true); };
  /**
   * A Home change that is not the picker's own (Reset, the Home note's Undo) makes a pick still waiting in the picker stale. It is dropped
   * only when the change will run: one pressed while a change is applied or a dialog is open sends nothing, so it drops nothing.
   */
  const dropPick = (home: boolean): void => { if (home && !repricing && asked === null) homeCtl?.drop(); };
  const resetHome = (): void => { const df = d.project?.defaults, cur = v2Held(); if (df === undefined || cur === null) return; dropPick(true); const t = df.home ?? null; void setHome(t, true, false, sameData(cur.home ?? null, t)); };
  const resetHaul = (): void => { const df = d.project?.defaults, cur = v2Held(); if (df === undefined || cur === null) return; void setHaul(df.haul, true, sameData(cur.haul ?? null, df.haul ?? null)); };
  /**
   * one Longest job write or plan at a time, under the same lock as a re-price. `fn` sets what the page shows next;
   * a throw is a failure line.
   */
  const lockRun = (fn: () => Promise<void>): Promise<void> => {
    if (repricing) return Promise.resolve();
    repricing = true; failure = ''; writeStarts();
    const run = (async (): Promise<void> => {
      try { await fn(); } catch (e) {
        failure = savedText(e, 'The plan could not be recomputed.');
      } finally {
        repricing = false;
        if (!disposed) drawBasis();
      }
    })();
    inflight = run;
    drawBasis();
    return run;
  };
  /**
   * The change line of a job-changing row: what changed, then the head's finish, jobs and cost before and the draft's after. As on Build or buy,
   * only the figures that moved; with none, that the finish and the jobs are the same (when both are known).
   */
  const changeText = (what: string, b: ProjectEntry['summary'] | undefined, a: ProjectEntry['summary'] | undefined): string => {
    const moved = ([['finish', finishOf], ['jobs', jobsOf], ['Total', costOf]] as const).flatMap(([name, of]) => (of(b) === of(a) ? [] : [`${name} ${of(b)} \u2192 ${of(a)}`]));
    if (moved.length === 0 && finishOf(a) !== 'unknown' && jobsOf(a) !== 'unknown') moved.push('same finish, same jobs');
    return [what, ...moved].join(' \u00b7 ');
  };
  /**
   * Writes a planned change; its line goes in the row that changed. Its after-values are the draft's own summary. Undo restores the
   * summary read before the plan; a head that held none gets a line without Undo (no summary is made up for it).
   */
  const saveBody = async (row: ChangeRow, dr: ReplanDraft, what: string, undoWhat: string, before: ProjectEntry['summary'] | undefined): Promise<void> => {
    note = null; ask = null;
    const r = await seam!.save(dr);
    if (!r.ok) { failure = r.message; return; }
    ljRows = dr.pass1Jobs ?? null; ljAbout = dr.jobsAbout === true; previewAsked = dr.pass1Jobs !== undefined; ljAt = dr.rev.rev;
    const line = `${changeText(what, before, dr.summary)}${dr.spreadNote === undefined ? '' : ` \u00b7 ${dr.spreadNote}`}`;
    if (before === undefined) { note = { row, line }; return; }
    const change: UndoChange = { n: dr.rev.baseRev ?? dr.rev.rev - 1, summary: before, newKeys: dr.newKeys, records: dr.records };
    note = { row, line, undo: () => { void undoChange(row, change, 0, undoWhat); } };
  };
  /** The Undo of a written change; `k` is how many started jobs the user agreed to. A moved or unreadable plan drops the line. */
  const undoChange = (row: ChangeRow, change: UndoChange, k: number, undoWhat: string): Promise<void> => {
    if (repricing) return Promise.resolve();
    ask = null; ljCustom = false; ljBad = false; capLine = null;
    return lockRun(async () => {
      const r = await seam!.undo(change, k);
      if ('ask' in r) { ask = { kind: 'undo', row, k: r.ask, change, undoWhat }; return; }
      if (r.ok) { note = null; headMoved(); return; }
      failure = r.message;
      if (r.message === REPLAN_MOVED || r.message === REPLAN_UNREADABLE) note = null;
    });
  };
  /**
   * One change of a job-changing row: plans with `next` first; the job-limit refusal, the started-jobs question and the facts question
   * each stop before any write. One change in flight at a time (lockRun): every row's controls and the Undo are locked meanwhile.
   */
  const changeTo = (row: ChangeRow, next: Assume, what: string, undoWhat: string): void => {
    if (seam === undefined || repricing) return;
    ask = null; capLine = null;
    if (row === 'longest') { ljCustom = false; ljBad = false; }
    const before = d.project?.summary?.();
    void lockRun(async () => {
      note = null;
      let r: ReplanPlan;
      try { r = await seam.plan({ assume: next }); } catch (e) { r = { ok: false, state: 'failed', message: savedText(e, 'The plan could not be recomputed.') }; }
      // The plan would pass the 5,000 jobs a saved plan holds; shown where the per-node refusal shows, with the count when known.
      if (!r.ok && r.planJobs !== undefined) { capLine = { row, text: planJobsText(capName(next.longestJobS), r.planJobs.jobs ?? undefined) }; return; }
      if (!r.ok) { failure = r.message; return; }
      const dr = r.draft;
      const over = dr.capJobs[0];
      if (over !== undefined) { capLine = { row, text: capJobsText(over.typeId !== null ? typeNameOf(over.typeId) : `Type ${over.node.split(':')[0]}`, capName(next.longestJobS)) }; return; }
      if (dr.started > 0) { ask = { kind: 'started', row, draft: dr, what, undoWhat, before, next }; return; }
      if (dr.ignoredFacts.length > 0) { ask = { kind: 'facts', row, draft: dr, what, undoWhat, before, next }; return; }
      await saveBody(row, dr, what, undoWhat, before);
    });
  };
  /** A Longest job pick: the current cap sends nothing; another goes through the change flow. */
  const longestTo = (cap: number): void => {
    if (seam === undefined || repricing) return;
    const was = capNow();
    if (cap === was) { ask = null; capLine = null; ljCustom = false; ljBad = false; drawBasis(); return; }
    changeTo('longest', { ...assumeNow(), longestJobS: cap }, `Longest job: ${capName(was)} \u2192 ${capName(cap)}`, `Longest job: ${capName(cap)} \u2192 ${capName(was)}`);
  };
  // ---- Slots per pilot. A cell commits on change (blur or Enter); a Tab that committed lands, after the redraw, on the
  // control it was heading for (`slotTab`, then `slotFocus`), as in the wizard. `slotTyped` keeps the text typed into a cell until it is written.
  let slotsOpen = false;
  const slotTyped = new Map<string, string>();
  let slotTab: { from: string; to: string } | null = null;
  let slotFocus: string | null = null;
  /** The cells (and Done) of the last draw by key, and their Tab order. */
  let slotCells = new Map<HTMLElement, string>();
  let slotOrder: string[] = [];
  /** The error line of the last draw, when one is drawn: a cell put right in place takes it away. */
  let slotsErr: HTMLElement | null = null;
  /** The row's pilots: the project's, then any pilot the limits name that is not among them. */
  const pilotsOf = (limits: SlotLimits | undefined): SlotPilot[] => {
    const ps = [...(d.project?.pilots?.() ?? [])];
    for (const k of Object.keys(limits ?? {})) if (!ps.some((p) => String(p.id) === k)) ps.push({ id: Number(k), name: `Character ${k}` });
    return ps;
  };
  const commitSlot = (id: number, kind: SlotKind, text: string, cell: HTMLInputElement): void => {
    const key = `${id}:${kind[0]}`;
    slotTyped.set(key, text);
    const tab = slotTab?.from === key ? slotTab : null;
    slotTab = null;
    // An invalid value: the error is drawn and the focus stays on this cell after a Tab, or when the cell still has it.
    if (slotBad(text)) { if (tab !== null || document.activeElement === cell) slotFocus = key; drawBasis(); return; }
    // While a change runs nothing is committed: the typed text stays, and the draw that ends the change shows it.
    if (seam === undefined || repricing) return;
    slotTyped.delete(key);
    const t = text.trim();
    const a = assumeNow();
    // The cell builds on what the row shows: the open question's plan in this row, else the head. A question open in another row is replaced.
    const pend = ask !== null && ask.kind !== 'undo' && ask.row === 'slots' ? ask.next : undefined;
    const base = pend ?? a;
    const before = base.slotLimits?.[String(id)]?.[kind[0]];
    const after = t === '' ? undefined : Number(t);
    // The value the cell shows: it shows it again in place, with no draw and no call.
    if (after === before) {
      cell.value = before === undefined ? '' : String(before);
      cell.removeAttribute('aria-invalid');
      if (![...slotTyped.values()].some(slotBad)) { slotsErr?.remove(); slotsErr = null; }
      return;
    }
    slotFocus = tab !== null ? tab.to : key;
    const limits: SlotLimits = structuredClone(base.slotLimits ?? {});
    const mine = (limits[String(id)] ??= {});
    if (after === undefined) delete mine[kind[0]]; else mine[kind[0]] = after;
    if (Object.keys(mine).length === 0) delete limits[String(id)];
    const next: Assume = { ...base, fromSlots: false };
    if (Object.keys(limits).length === 0) delete next.slotLimits; else next.slotLimits = limits;
    // The row is back at the head: the question closes, nothing is planned.
    const parts = slotParts(a.slotLimits, next.slotLimits);
    if (pend !== undefined && parts.length === 0) { ask = null; capLine = null; drawBasis(); return; }
    changeTo('slots', next, `Slots per pilot: ${parts.map((x) => `${x[0]} ${slotText(x[1])} \u2192 ${slotText(x[2])}`).join(', ')}`,
      `Slots per pilot: ${parts.map((x) => `${x[0]} ${slotText(x[2])} \u2192 ${slotText(x[1])}`).join(', ')}`);
  };
  /** The cells that differ between the head's limits and the planned ones: [`Name Kind`, head, planned], pilots then kinds. */
  const slotParts = (head: SlotLimits | undefined, next: SlotLimits | undefined): [string, number | undefined, number | undefined][] => {
    const out: [string, number | undefined, number | undefined][] = [];
    for (const p of pilotsOf({ ...head, ...next })) {
      for (const k of KINDS) {
        const h = head?.[String(p.id)]?.[k[0]], n = next?.[String(p.id)]?.[k[0]];
        if (h !== n) out.push([`${p.name} ${k[1]}`, h, n]);
      }
    }
    return out;
  };
  /** Reset: the default limits go through the flow, even when the project holds the same ones. */
  const resetSlots = (): void => {
    if (seam === undefined || repricing) return;
    const df = d.project?.defaultSlots?.();
    const next: Assume = { ...assumeNow(), fromSlots: true };
    if (df === undefined) delete next.slotLimits; else next.slotLimits = structuredClone(df);
    slotTyped.clear();
    changeTo('slots', next, 'Slots per pilot: back to your defaults', 'Slots per pilot: back to the earlier limits');
  };
  /** A cell keeps its typed text and notes the control a Tab goes to. */
  const wireSlot = (typed: Map<string, string>) => (cell: HTMLInputElement, key: string): void => {
    cell.addEventListener('input', () => { typed.set(key, cell.value); });
    cell.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key !== 'Tab') return;
      const i = slotOrder.indexOf(key) + ((e as KeyboardEvent).shiftKey ? -1 : 1);
      slotTab = { from: key, to: i >= 0 && i < slotOrder.length ? slotOrder[i]! : key };
    });
    // blur comes after change: a Tab that committed nothing is forgotten here.
    cell.addEventListener('blur', () => { if (slotTab?.from === key) slotTab = null; });
    slotCells.set(cell, key); slotOrder.push(key);
  };
  // ---- Invention skills. A level cell commits on change as a slot cell does, and shares its Tab handling (keys `inv:${i}`).
  let invOpen = false;
  const invTyped = new Map<string, string>();
  /** The levels shown: the change asked about, else the project's own, else the head input's, else 0/0/0. */
  const invNow = (): InvT => {
    const pend = ask !== null && ask.kind !== 'undo' && ask.row === 'invention' ? ask.next.invention : undefined;
    const v = pend ?? assumeNow().invention ?? d.project?.headInvention ?? { science1: 0, science2: 0, encryption: 0 };
    return { science1: v.science1, science2: v.science2, encryption: v.encryption };
  };
  const commitInv = (i: number, text: string, cell: HTMLInputElement): void => {
    const key = `inv:${i}`;
    invTyped.set(key, text);
    const tab = slotTab?.from === key ? slotTab : null;
    slotTab = null;
    if (invBad(text)) { cell.setAttribute('aria-invalid', 'true'); if (tab !== null || document.activeElement === cell) slotFocus = key; drawBasis(); return; }
    if (seam === undefined || repricing) return;
    invTyped.delete(key);
    const before = invNow();
    const a = assumeNow();
    const head: InvT = a.invention ?? d.project?.headInvention ?? { science1: 0, science2: 0, encryption: 0 };
    const value = Number(text.trim());
    if (before[INV_KEYS[i]!] === value) { cell.value = String(value); cell.removeAttribute('aria-invalid'); return; }
    slotFocus = tab !== null ? tab.to : key;
    const after: InvT = { ...before, [INV_KEYS[i]!]: value };
    const h: InvT = { science1: head.science1, science2: head.science2, encryption: head.encryption };
    // Back at the head's triple: a question open in this row closes, nothing is planned.
    if (INV_KEYS.every((k) => after[k] === h[k]) && ask !== null && ask.kind !== 'undo' && ask.row === 'invention') { ask = null; capLine = null; drawBasis(); return; }
    changeTo('invention', { ...a, invention: { ...after, fromSkills: false } },
      `Invention skills: ${invText(h)} \u2192 ${invText(after)}`, `Invention skills: ${invText(after)} \u2192 ${invText(h)}`);
  };
  /** Reset: your pilots' levels, read now; unreadable skills write nothing. */
  const resetInv = (): void => {
    const read = d.project?.inventionDefault;
    if (seam === undefined || repricing || read === undefined) return;
    void (async () => {
      let df: InvT | null;
      try { df = await read(); } catch { df = null; }
      if (disposed || repricing) return;
      // A failed read writes nothing: the earlier change line and its Undo stay, and the refusal sits in this row beside the controls.
      if (df === null) { capLine = { row: 'invention', text: 'Your pilots\' skills could not be read.' }; drawBasis(); return; }
      invTyped.clear();
      changeTo('invention', { ...assumeNow(), invention: { science1: df.science1, science2: df.science2, encryption: df.encryption, fromSkills: true } },
        'Invention skills: back to your pilots\' levels', 'Invention skills: back to the earlier levels');
    })();
  };
  /** The question's Change: the facts question follows the started-jobs one when the draft ignores facts; else the change is written. */
  const askChange = (): void => {
    const a = ask;
    if (a === null || a.kind === 'undo' || repricing) return;
    if (a.kind === 'started' && a.draft.ignoredFacts.length > 0) { ask = { ...a, kind: 'facts' }; drawBasis(); return; }
    void lockRun(() => saveBody(a.row, a.draft, a.what, a.undoWhat, a.before));
  };
  const askCancel = (): void => { if (repricing) return; ask = null; drawBasis(); };
  /** The board's question (indAsk): a warning notice, a bold title only when there is one, the text, then its actions. */
  const askOf = (t: string, title: string, text: string, acts: HTMLElement[], more?: HTMLElement): HTMLElement => {
    const n = el('div', { cls: 'in-notice', t });
    n.setAttribute('role', 'status'); n.setAttribute('data-k', 'warn');
    const inner = el('div');
    if (title !== '') inner.append(el('b', { text: title }));
    inner.append(el('span', { text }));
    if (more !== undefined) inner.append(more);
    const act = el('span', { cls: 'in-nact' });
    act.append(...acts);
    n.append(icon('alert', 'in-ico'), inner, act);
    return n;
  };
  const priBtn = (t: string, label: string, on: () => void): HTMLButtonElement => { const b = btn(t, label, { on }); b.setAttribute('data-pri', '1'); return b; };
  /** The Home picker's calls, as the wizard's: a pick sets the Home; a declined consent puts the earlier one back; a read name replaces the same structure's. */
  let homePick: { home: MyMarket | null; fromHome: boolean; picked: MyMarket | null } | null = null;
  const onHomePick = async (m: MyMarket | null, how: 'pick' | 'revert' | 'rename'): Promise<boolean | 'shown'> => {
    const cur = v2Held();
    if (cur === null) return false;
    // A change that ran and was refused (or threw) leaves its reason in the panel's failure line: the picker then says nothing of its own.
    const run = async (home: MyMarket | null, fromHome: boolean, undo: boolean): Promise<boolean | 'shown'> => {
      const ran = !repricing && asked === null;
      const ok = await setHome(home, fromHome, undo);
      return ok ? true : ran && failure !== '' ? 'shown' : false;
    };
    if (how === 'pick') {
      homePick = { home: cur.home === undefined ? null : structuredClone(cur.home), fromHome: cur.from.home, picked: m === null ? null : structuredClone(m) };
      return run(m, false, false);
    }
    if (how === 'rename') {
      if (m?.kind !== 'structure' || cur.home?.kind !== 'structure' || cur.home.structureId !== m.structureId) return true;
      return run(m, false, true);
    }
    const snap = homePick;
    if (snap === null || !sameData(cur.home ?? null, snap.picked)) return true;
    return run(snap.home, snap.fromHome, true);
  };
  // The Home row's picker: the same control in bound mode. It reports each pick here; the market key is never written.
  const homeCtl = d.project === undefined ? null : new MyMarketControl({
    cache: d.cache, hub: hubKey,
    bound: {
      value: () => v2Held()?.home ?? null,
      flush: async () => { await inflight.catch(() => undefined); return true; },
      ...(d.store === undefined ? {} : { facilities: () => d.store!.listFacilities() }),
      onPick: (m, how) => onHomePick(m, how),
    },
    ...(d.structures ? { structures: d.structures } : {}), ...(d.permissions ? { permissions: d.permissions } : {}),
    ...(d.characters ? { characters: d.characters } : {}), ...(d.gateway ? { gateway: d.gateway } : {}),
  }, () => [], () => { if (!disposed && !repricing) drawBasis(); });
  const editBtn = (t: string, label: string, open: boolean, on: () => void): HTMLButtonElement => {
    const b = el('button', { cls: 'in-btn', t, text: label });
    b.type = 'button';
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
    b.addEventListener('click', () => { if (!repricing) on(); });
    return b;
  };
  /** Switches off every button, input and select under `n` (the real and the fake DOM both walk by childNodes). */
  const lock = (n: Node): void => {
    for (const c of Array.from(n.childNodes ?? [])) {
      const e = c as HTMLElement;
      if ((e.tagName === 'BUTTON' || e.tagName === 'INPUT' || e.tagName === 'SELECT') && e.getAttribute('disabled') === null) { e.setAttribute('disabled', ''); locked.add(e); }
      lock(c);
    }
  };
  /** The control of the section that had the focus when a locked draw ran: the draw that ends the change puts the focus back there. */
  let keepSpot: FocusSpot | null = null;
  /**
   * Puts `under` and the dialog (if any) in the overlay. Each is moved only when it is not there yet: moving it would drop the focus of
   * every control of the page (the search field too) on each draw of the section.
   */
  const overlay = (dlg: HTMLElement | null): void => {
    for (const k of Array.from(ovl.childNodes)) if (k !== under && k !== dlg) (k as ChildNode).remove();
    if (under.parentNode !== ovl) ovl.insertBefore(under, ovl.firstChild);
    if (dlg !== null && dlg.parentNode !== ovl) ovl.append(dlg);
  };
  function drawBasis(): void {
    const proj = d.project;
    if (!proj) return;
    for (const n of locked) n.removeAttribute('disabled');
    locked.clear();
    const cur = v2Held();
    const mine = (row: RowId): HTMLElement | null => {
      // A failed Undo of a job-changing row keeps its line (it can be tried again); any other failure drops the line it would sit beside.
      if (note === null || note.row !== row || (failure !== '' && !isChange(row))) return null;
      return noteOf({ line: note.line, ...(note.undo === undefined ? {} : { undo: note.undo }), disabled: repricing || ask !== null });
    };
    const v1Mark = (): HTMLElement => el('span', { cls: 'ind-mark' });
    syncRev();
    /** The job-limit refusal of a change, in its row's controls. */
    // This hook (assume-capjobs) also carries the Reset read refusal ("Your pilots' skills could not be read.").
    const capOf = (row: ChangeRow): HTMLElement[] => {
      if (capLine === null || capLine.row !== row) return [];
      const e = el('span', { cls: 'in-err', t: 'assume-capjobs', text: capLine.text }); e.setAttribute('role', 'alert');
      return [e];
    };
    /** The question waiting in a row (board indAsk): started jobs, the facts list, or an Undo of started jobs. */
    const askIn = (row: ChangeRow): HTMLElement[] => {
      const a = ask;
      if (a === null || a.row !== row) return [];
      if (a.kind === 'started') {
        return [askOf('replan-prompt', '', `${a.what}. ${jobsSentence(a.draft.started)} Change anyway?`,
          [priBtn('replan', 'Change', askChange), btn('replan-cancel', 'Cancel', { on: askCancel })])];
      }
      if (a.kind !== 'undo') {
        const facts = a.draft.ignoredFacts, n = facts.length;
        const ul = el('ul', { cls: 'in-facts' });
        for (const f of facts) {
          const li = el('li', { t: 'replan-fact' });
          li.setAttribute('data-k', f.kind);
          li.append(el('span', { cls: 'in-mono', text: factKind(f.kind) }), document.createTextNode(` \u00b7 ${factLine(f, typeNameOf)}`));
          ul.append(li);
        }
        return [askOf('replan-facts', `${a.what}. ${counted(n, 'recorded fact')} no longer ${n === 1 ? 'fits' : 'fit'}`,
          'The new plan would change these steps. The facts stay in the project\'s history.',
          [priBtn('replan', 'Change', askChange), btn('replan-later', 'Cancel', { on: askCancel })], ul)];
      }
      return [askOf('undo-ask', '', `${a.undoWhat}. ${jobsSentence(a.k)} Undo anyway?`,
        [priBtn('undo-ask-undo', 'Undo', () => { void undoChange(a.row, a.change, a.k, a.undoWhat); }), btn('undo-ask-cancel', 'Cancel', { on: askCancel })])];
    };
    // The control to focus after this draw: the one a committed change named, else the one that has the focus now.
    const active = document.activeElement as HTMLElement | null;
    const refocus = slotFocus ?? (active === null ? undefined : slotCells.get(active)) ?? null;
    // Any other control of the section that has the focus (or the one a locked draw kept): found again by its place once drawn (focus-keep).
    const spot = focusSpot(basisHost) ?? keepSpot;
    slotCells = new Map(); slotOrder = []; slotsErr = null;
    let dlgBox: HTMLElement | null = null;
    // ---- Prices
    const priceKids: HTMLElement[] = [];
    if (cur !== null) {
      const tg = el('span', { cls: 'in-toggle', t: 'price-basis' });
      tg.setAttribute('role', 'group');
      toggle(tg, [sideName('sell'), sideName('buy')], cur.side === 'buy' ? 1 : 0, (i) => {
        const side = i === 1 ? 'buy' : 'sell';
        if (repricing || asked !== null || side === cur.side) { drawBasis(); return; }
        void setSide(side);
      });
      priceKids.push(tg);
    } else {
      const sel = el('select', { cls: 'in-input', t: 'price-basis-pick' });
      sel.setAttribute('aria-label', 'Price basis');
      for (const side of ['sell', 'buy', 'market'] as BasisSide[]) {
        const o = el('option', { text: side === 'market' && proj.market === undefined ? 'My market (set one on Projects \u203a Defaults)' : sideName(side) });
        o.setAttribute('value', side);
        if (side === 'market' && proj.market === undefined) o.setAttribute('disabled', '');
        sel.append(o);
      }
      sel.value = asked ?? current;
      sel.addEventListener('change', () => {
        const v = sel.value;
        if (repricing || (v !== 'sell' && v !== 'buy' && v !== 'market')) return;
        failure = '';
        note = null;
        asked = v === current ? null : v;
        drawBasis();
      });
      priceKids.push(sel);
    }
    // The estimate mark: a stored total made before every order book was read says so here, and Re-price (any project) reads them at the held side.
    const stored = proj.summary?.();
    if (stored?.costTotal !== undefined && stored.costLacks?.books !== undefined) {
      const n = stored.costLacks.books;
      const chip = el('span', { cls: 'in-chip', t: 'estimate-chip', text: 'Estimate' });
      chip.setAttribute('data-s', 'esi');
      const at = totalText(proj.total?.() ?? null);
      priceKids.push(chip, el('p', { cls: 'in-note', t: 'estimate-note', text: `Stored total ${at} is an estimate: the order ${n === 1 ? 'book' : 'books'} of ${counted(n, 'item')} ${n === 1 ? 'was' : 'were'} not read. Re-price reads ${n === 1 ? 'it' : 'them'}.` }));
    }
    priceKids.push(btn('reprice-now', 'Re-price', { on: () => {
      if (repricing || asked !== null) return;
      const side = sideName(current);
      void apply({ row: 'prices', sent: exact as StoredBasis | undefined, next: held, noUndo: true, line: (a, b) => `Re-priced at ${side}${totalPair(a, b)}` });
    } }));
    if (asked !== null) {
      const to = asked;
      const dlg = el('div', { cls: 'in-box', t: 'reprice-dialog' });
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.setAttribute('aria-labelledby', 'rp-h');
      const h = el('h3', { text: `Re-price this project at ${sideName(to)}?` });
      h.setAttribute('id', 'rp-h');
      const acts = el('div', { cls: 'in-bact' });
      const cancel = btn('reprice-cancel', `Keep ${sideName(current)}`, { on: () => { if (repricing) return; asked = null; drawBasis(); } });
      const ok = btn('reprice-confirm', 'Re-price', { on: () => {
        const from = current;
        void apply({ row: 'prices', sent: basisFor(to), dialog: true, line: (a, b) => `Price basis: ${sideName(from)} \u2192 ${sideName(to)}${totalPair(a, b)}` });
      } });
      ok.setAttribute('data-pri', '1');
      if (repricing) { ok.setAttribute('disabled', ''); cancel.setAttribute('disabled', ''); }
      acts.append(cancel, ok);
      dlg.append(h, el('p', { cls: 'in-note', text: 'Jobs stay as they are; costs change.' }), acts);
      dlgBox = dlg;
    }
    const pricesRow = assumeRow('prices', 'Prices', priceKids, cur === null ? v1Mark() : markOf(cur.from.side === false, resetPrices), mine('prices'));
    // ---- Home market
    const homeKids: HTMLElement[] = [el('span', { cls: 'in-mono', t: 'assume-home-ro', text: homeName(cur === null ? null : cur.home ?? null) })];
    if (cur !== null && homeCtl !== null) {
      homeKids.push(editBtn('assume-home-change', homeOpen ? 'Done' : 'Change', homeOpen, () => {
        homeOpen = !homeOpen;
        // Done closes the picker, and what it said about the last pick goes with it.
        if (!homeOpen) homeCtl.notice = '';
        drawBasis();
      }));
      if (homeOpen) {
        homeCtl.sync();
        if (homeCtl.label !== null) homeKids.push(homeCtl.label);
        const en = homeCtl.entryEl(); if (en !== null) homeKids.push(en);
        const bn = homeCtl.bannerEl(); if (bn !== null) homeKids.push(bn);
        if (homeCtl.notice !== '') { const nt = el('p', { cls: 'in-note', text: homeCtl.notice }); nt.setAttribute('role', 'status'); homeKids.push(nt); }
      }
    }
    const homeRow = assumeRow('home', 'Home market', homeKids, cur === null ? v1Mark() : markOf(cur.from.home === false, resetHome), mine('home'));
    // ---- Hauling
    const haulKids: HTMLElement[] = [];
    if (cur !== null && haulOpen) {
      haulKids.push(haulForm({
        haul: cur.haul, typed: haulTyped, busy: () => repricing,
        onSave: (h) => {
          haulOpen = false; haulTyped.clear();
          if (sameData(cur.haul ?? null, h ?? null)) { drawBasis(); return; }
          void setHaul(h, false);
        },
        onCancel: () => { haulOpen = false; haulTyped.clear(); drawBasis(); },
      }));
    } else {
      const haul = cur === null ? undefined : cur.haul;
      if (haul === undefined) haulKids.push(chip('haul-off', 'warn', 'Hauling not included'));
      else haulKids.push(el('span', { cls: 'in-mono', t: 'assume-haul', text: haulName(haul) }));
      if (cur !== null) haulKids.push(editBtn('haul-edit', 'Edit', false, () => { haulOpen = true; haulTyped.clear(); drawBasis(); }));
      else if (proj.defaults !== undefined && defaultsDiffer()) {
        // the action copies the price defaults in as one re-price.
        const defs = proj.defaults;
        haulKids.push(btn('use-defaults', 'Use my defaults', { on: () => {
          const sent = structuredClone(defs), from = current;
          const after = `${sideName(sent.side)}${sent.home !== undefined ? ' + Home' : ''}${sent.haul !== undefined ? ' + hauling' : ''}`;
          void apply({ row: 'hauling', sent, undoWire: exact, line: (a, b) => `My defaults applied: ${sideName(from)} \u2192 ${after}${totalPair(a, b)}` });
        } }));
      }
    }
    const haulRow = assumeRow('hauling', 'Hauling', haulKids, cur === null ? v1Mark() : markOf(cur.from.haul === false, resetHaul), mine('hauling'));
    // ---- Slots per pilot: drawn with the re-plan seam and the project's pilots.
    let slotsRow: HTMLElement | null = null;
    if (seam !== undefined && proj.pilots !== undefined) {
      const a = assumeNow();
      const limits = (ask !== null && ask.kind !== 'undo' && ask.row === 'slots' ? ask.next.slotLimits : a.slotLimits) ?? {};
      const pilots = pilotsOf(limits);
      const kids: HTMLElement[] = [];
      if (!slotsOpen) kids.push(slotsView(pilots, limits));
      else {
        const { table, bad } = slotsTable(pilots, limits, slotTyped, wireSlot(slotTyped), (id, kd, cell) => { commitSlot(id, kd, cell.value, cell); });
        kids.push(table);
        if (bad) { slotsErr = slotsError(); kids.push(slotsErr); }
      }
      kids.push(...capOf('slots'));
      const done = editBtn('slots-edit', slotsOpen ? 'Done' : 'Edit', slotsOpen, () => { slotsOpen = !slotsOpen; if (!slotsOpen) slotTyped.clear(); drawBasis(); });
      kids.push(done);
      slotCells.set(done, 'slots-edit'); slotOrder.push('slots-edit');
      const changed = !a.fromSlots;
      slotsRow = assumeRow('slots', 'Slots per pilot', kids, cur === null && !changed ? v1Mark() : markOf(changed, resetSlots), mine('slots'));
      slotsRow.append(...askIn('slots'));
    }
    // ---- Longest job: drawn with the project's re-plan seam only.
    let longRow: HTMLElement | null = null;
    if (seam !== undefined) {
      const capCur = capNow();
      const shown = ask !== null && ask.kind !== 'undo' && ask.row === 'longest' ? ask.next.longestJobS : capCur;
      const presetAt = LJ.findIndex((o) => o.cap === shown);
      const custom = ljCustom || (presetAt < 0 && shown === capCur);
      if (ljText === '' || !ljCustom) ljText = String(Math.round((capCur / 3600) * 10) / 10);
      const kids = longestCtl({
        cur: capCur, rows: ljRows, about: ljAbout, pressed: ljCustom || presetAt < 0 ? 5 : presetAt, custom, text: ljText, bad: ljBad, current: capNow,
        onPreset: (cap) => { if (!repricing) longestTo(cap); },
        onCustom: () => { if (repricing) return; ljCustom = true; drawBasis(); },
        onText: (text) => { ljText = text; ljBad = false; },
        onCommit: (text) => {
          if (repricing) return;
          ljText = text;
          const h = hoursOf(text);
          if (h === null) { ljBad = true; drawBasis(); return; }
          longestTo(h * 3600);
        },
      });
      kids.push(...capOf('longest'));
      longRow = assumeRow('longest', 'Longest job', kids, longestMark(capCur, () => { if (!repricing) longestTo(THIRTY_DAYS_S); }), mine('longest'));
      longRow.append(...askIn('longest'));
    }
    // ---- Invention skills: drawn with the re-plan seam and the pilots' default levels.
    let invRow: HTMLElement | null = null;
    if (seam !== undefined && proj.inventionDefault !== undefined) {
      const kids: HTMLElement[] = [];
      const shown = invNow();
      const noInvention = ljRows !== null && !ljRows.some((r) => r.activity === 8) && proj.invents?.() === false;
      kids.push(invOpen ? invLevels(shown, invTyped, wireSlot(invTyped), (i, cell) => { commitInv(i, cell.value, cell); })
        : el('span', { cls: 'in-mono', t: 'assume-inv', text: noInvention ? 'not used in this plan' : invText(shown) }));
      kids.push(el('span', { cls: 'in-dim', text: INV_HINT }), ...capOf('invention'));
      const done = editBtn('inv-edit', invOpen ? 'Done' : 'Edit', invOpen, () => { invOpen = !invOpen; if (!invOpen) invTyped.clear(); drawBasis(); });
      kids.push(done);
      slotCells.set(done, 'inv-edit'); slotOrder.push('inv-edit');
      const inv = assumeNow().invention;
      invRow = assumeRow('invention', 'Invention skills', kids, markOf(inv !== undefined && !inv.fromSkills, resetInv, true), mine('invention'));
      invRow.append(...askIn('invention'));
    }
    // ---- the block
    const sec = el('section', { cls: 'ind-assume', t: 'assumptions' });
    sec.setAttribute('aria-label', 'Assumptions');
    if (repricing) sec.setAttribute('aria-busy', 'true');
    sec.append(el('h4', { text: 'Assumptions' }), pricesRow, homeRow, haulRow);
    if (slotsRow !== null) sec.append(slotsRow);
    if (longRow !== null) sec.append(longRow);
    if (invRow !== null) sec.append(invRow);
    if (failure !== '') { const p = el('p', { cls: 'in-note', text: failure }); p.setAttribute('role', 'status'); sec.append(p); }
    if (repricing) lock(sec);
    basisHost.replaceChildren(sec);
    askPreview();
    if (dlgBox) {
      ovl.className = 'in-ovl';
      under.className = 'in-ovl-under';
      under.setAttribute('aria-hidden', 'true');
      under.setAttribute('inert', '');
      overlay(dlgBox);
    } else {
      ovl.className = '';
      under.className = '';
      under.removeAttribute('aria-hidden');
      under.removeAttribute('inert');
      overlay(null);
    }
    // A locked draw keeps the control for the draw that ends the change. The slot and invention restore comes first; any other control of
    // the section gets a focus the draw dropped back by its place (a focus on a live control outside the section stays).
    const again = refocus === null ? undefined : [...slotCells].find(([, k]) => k === refocus)?.[0];
    if (repricing) { slotFocus = refocus; keepSpot = spot; }
    else { slotFocus = null; keepSpot = null; again?.focus(); focusBack(sec, spot); }
  }
  if (d.project) { drawBasis(); panel.append(basisHost); }
  panel.append(box);
  if (d.project) { under.append(...(d.project.chrome ?? []), panel); root.append(ovl); } else root.append(panel);
  let dyn: HTMLElement[] = [];
  /** The redrawn blocks that hold focusable controls, by a key that survives the redraw. */
  let scopes = new Map<string, HTMLElement>();
  let productId = 0;

  const icons = new IconLoader(bootIconPort());
  // The product's own price is read with the materials: same cache request, same market demand.
  const shownIds = (): number[] => {
    if (status !== 'ready') return [];
    const ids = mats.filter((m) => m.quantity <= MAX_QTY).map((m) => m.typeId);
    return productId > 0 && !ids.includes(productId) ? [...ids, productId] : ids;
  };
  const market = new MyMarketControl({
    cache: d.cache, hub: hubKey,
    ...(d.readOnly ? { readOnly: d.readOnly } : d.store ? { store: d.store } : {}), ...(d.structures ? { structures: d.structures } : {}),
    ...(d.permissions ? { permissions: d.permissions } : {}), ...(d.characters ? { characters: d.characters } : {}), ...(d.gateway ? { gateway: d.gateway } : {}),
  }, shownIds, () => { if (!disposed) render(); });
  let disposed = false;

  // The header is built once: the picker, its entry and Refresh keep their nodes and focus while the rows are redrawn.
  const prod = el('div', { cls: 'in-prod', t: 'product' });
  const sub = el('span', { cls: 'in-sub' });
  const refresh = btn('price-refresh', 'Refresh', { on: () => {
    const ids = shownIds();
    if (ids.length === 0) return;
    void d.cache.request(ids, { newer: true }).then(render, render);
    readBasisMarket(ids, { newer: true });
    void market.demand({ newer: true });
    render();
  } });
  refresh.setAttribute('title', 'Asks again only for values past expiry');
  if (market.label) prod.append(market.label);
  let product: { typeId: number; name: string; node: HTMLElement } | null = null;
  let entry: HTMLElement | null = null;
  let banner: HTMLElement | null = null;

  // ---- data ------------------------------------------------------------------------------------------------------------------------------
  async function search(): Promise<void> {
    const text = input.value.trim();
    const mine = ++seq;
    if (text === '') { status = 'idle'; hits = []; render(); return; }
    last = () => { void search(); };
    try {
      const found = await d.engine.search({ text, kind: 'buildable', limit: SEARCH_LIMIT });
      if (mine !== seq || disposed) return;
      hits = (Array.isArray(found) ? found : []).filter(isRec).filter((h) => typeof h.typeId === 'number').map((h) => ({ typeId: h.typeId as number, name: String(h.name ?? `Type ${String(h.typeId)}`), group: String(h.group ?? '') }));
      status = hits.length > 0 ? 'hits' : 'idle';
    } catch { if (mine !== seq || disposed) return; status = 'error'; hits = []; }
    render();
  }

  async function choose(h: Hit): Promise<void> {
    const mine = ++seq;
    last = () => { void choose(h); };
    input.value = h.name;
    hits = [];
    productName = h.name;
    productId = h.typeId;
    market.notice = '';
    mats = [];
    perRun = 1n;
    status = 'loading';
    render();
    try {
      const recipe = await d.engine.recipe({ typeId: h.typeId });
      if (productName === '' && mine === seq && !disposed && isRec(recipe) && typeof recipe.name === 'string') {
        productName = recipe.name;
        if (input.value === '') input.value = productName;
        render();
      }
      const list = materialsOf(recipe);
      const names = await Promise.all(list.map(async (m) => {
        try { const r = await d.engine.recipe({ typeId: m.typeId }); return isRec(r) && typeof r.name === 'string' ? r.name : `Type ${m.typeId}`; } catch { return `Type ${m.typeId}`; }
      }));
      // dispose() does not bump `seq`, so the page's own flag ends a late load (and a late search) too.
      if (mine !== seq || disposed) return;
      mats = list.map((m, i) => ({ ...m, name: names[i]! }));
      perRun = outputPerRun(recipe, h.typeId);
      status = 'ready';
      render();
      void market.demand();
      readBasisMarket(shownIds());
      await d.cache.request(shownIds());
    } catch { if (mine === seq && !disposed) { status = 'error'; render(); } }
  }

  // ---- rows ------------------------------------------------------------------------------------------------------------------------------
  /** When a failed depth call may be asked again: the cache holds a failed type for FAILED_RETRY_MS after the failure. */
  const retryAtMs = (c: PriceCell): number | null => { const t = c.error ? Date.parse(c.error.at) : NaN; return Number.isFinite(t) ? t + FAILED_RETRY_MS : null; };
  const failedText = (c: PriceCell, keeps: boolean): string => {
    const parts: string[] = [];
    if (c.state === 'failed') {
      const again = retryAtMs(c);
      parts.push(`The price could not be read (${readFailure(c.error?.code ?? '')})${again !== null ? `; it tries again at ${utcTime(new Date(again).toISOString())}` : ''}.${keeps ? ' The estimate is kept.' : ' No estimate is available.'}`);
    }
    if (c.estimateReason === 'estimate_failed' && c.estimateError) {
      const at = c.estimateError.retryAt !== undefined ? utcTime(c.estimateError.retryAt) : null;
      parts.push(`The hub estimate could not be read (${readFailure(c.estimateError.code, 'the hub price list')})${at ? `; it tries again at ${at}` : ''}.`);
    }
    return parts.join(' ');
  };

  function rowOf(m: Material, now: number): Row {
    const cell = d.cache.cell(m.typeId);
    if (m.quantity > MAX_QTY) return { m, cell, unit: null, total: null, source: null, chip: 'failed', label: 'Failed', tooLarge: true };
    const e = cell ? toPriceEntry(cell, now) : null;
    let unit = e ? e.unit : null;
    // The line walks the hub's sell ladder as the plan does; UNIT is set to the average fill below.
    let total = e ? walk(e, m.quantity) : null;
    const hubSource = e ? (e.source === 'depth' ? `${hubShort} sell` : 'hub estimate') : null;
    let source = e ? (e.source === 'depth' ? 'market depth' : 'hub estimate') : null;
    // A My market basis prices as the plan does: the market's sell ladder first, what it cannot fill from the hub's sell entry.
    const mk = basisMarket();
    if (mk !== undefined) {
      const at = marketCellOf(mk, m.typeId);
      if (marketReady(at, now)) {
        const line = { typeId: m.typeId, qty: Number(m.quantity) };
        const ladder = at!.depth!.ladder;
        const sf = shortfallOf(line, { hub: cell, market: at }, now);
        total = sf.sell === null ? null : heldCost(line, at) + sf.sell;
        source = ladder.length === 0 ? hubSource : sf.short === 0n ? marketShort(mk) : `${marketShort(mk)}, rest at ${hubSource ?? hubShort}`;
      } else if (hubSource !== null) source = `${hubSource}, my market ${at !== undefined && !at.pending && (at.error !== undefined || at.depthReason !== undefined) ? 'could not be read' : 'not read yet'}`;
    }
    // UNIT is the average fill, LINE / QUANTITY rounded half up, so UNIT x QUANTITY equals LINE TOTAL only within rounding:
    // up to QUANTITY / 2 hundredths off (about 880k ISK on a 176M-unit line); LINE TOTAL is the exact sum. The best price stays in the S/B/M line.
    if (total !== null && m.quantity > 0n) unit = (total * 2n + m.quantity) / (2n * m.quantity);
    let chipS: Row['chip'] = 'queued'; let label = 'Queued';
    if (cell) {
      if (cell.state === 'failed') { chipS = 'failed'; label = 'Failed'; }
      else if (cell.state === 'depth' && cell.depthReason !== 'no_sell_orders') { chipS = 'depth'; label = 'Depth'; }
      // An estimate with no depth yet and no reason for none is waiting for its depth call: the cache flips `pending` without an event, so the row says it now.
      else if (cell.state === 'estimate') { if (cell.pending || (cell.depth === undefined && cell.depthReason === undefined)) { chipS = 'fetching'; label = 'Fetching depth'; } else { chipS = 'estimate'; label = 'Estimate'; } }
      // The developer folder has no estimate: a type with no depth, no reason and no failure is waiting for its depth call too.
      else if (cell.state === 'none' && cell.depth === undefined && cell.depthReason === undefined && cell.error === undefined) { chipS = 'fetching'; label = 'Fetching depth'; }
      else if (!cell.pending) { chipS = 'queued'; label = 'No price'; }
    }
    return { m, cell, unit, total, source, chip: chipS, label, tooLarge: false };
  }

  /** `own` draws the searched product's row: the same row, the board's product hooks (`prod-*`). */
  function rowEl(r: Row, now: number, own = false): HTMLElement {
    const pre = own ? 'prod' : 'mat';
    const wrap = el('div', { cls: 'in-row' });
    const line = el('div', { cls: 'in-cols in-prp', t: own ? 'product-row' : 'material-row' });
    line.setAttribute('data-id', String(r.m.typeId));
    line.setAttribute('data-s', r.chip);
    const total = r.total;
    line.append(itemCell(icons, { typeId: r.m.typeId, name: r.m.name, nameEl: el('span', { cls: 'in-name', t: `${pre}-name`, text: r.m.name }) }), el('span', { cls: 'in-num', t: `${pre}-qty`, text: grp(r.m.quantity.toString()) }),
      el('span', { cls: 'in-num', t: `${pre}-unit`, text: iskFull(r.unit) }), el('span', { cls: 'in-num', t: `${pre}-total`, text: iskFull(total) }));
    const st = el('span', { cls: 'in-pr-state' });
    st.append(chip(`${pre}-state`, r.chip, r.label));
    if (r.total !== null && r.source !== null) st.append(el('span', { cls: 'in-dim', t: `${pre}-source`, text: r.source }));
    const age = r.cell ? ageMs(r.cell, now) : null;
    if (r.unit !== null && age !== null) {
      const a = el('span', { cls: 'in-agechip', t: `${pre}-age`, text: ageText(Math.max(0, age)) });
      if (age > OLD_MS) a.setAttribute('data-old', '1');
      st.append(a);
    }
    if (r.tooLarge) {
      line.append(st);
      const p = el('p', { cls: 'in-pr-note', t: `${pre}-error`, text: `The recipe quantity ${grp(r.m.quantity.toString())} is too large to price exactly.` });
      p.setAttribute('data-k', 'bad');
      line.append(p);
      wrap.append(line);
      return wrap;
    }
    if (r.chip === 'failed') {
      const again = r.cell ? retryAtMs(r.cell) : null;
      st.append(btn('price-retry', 'Try again', { id: String(r.m.typeId), ico: 'retry', off: again !== null && now < again, on: () => { void d.cache.request([r.m.typeId]).then(render, render); } }));
    }
    line.append(st);
    const c = r.cell;
    if (c) {
      const text = failedText(c, r.unit !== null);
      if (r.chip === 'failed' && text !== '') { const p = el('p', { cls: 'in-pr-note', t: `${pre}-error`, text }); p.setAttribute('data-k', 'bad'); line.append(p); }
      else {
        const notes: string[] = [];
        if (c.depthReason === 'no_sell_orders') notes.push(`No sell orders at ${hubName} now.${c.estimate ? ` The hub estimate (${iskFull(c.estimate.unit)} ISK) is for reference only.` : ''}`);
        if (c.depthReason === 'depth_too_large') notes.push('Order book too large for depth; the estimate is kept.');
        if (text !== '') notes.push(text);
        if (notes.length > 0) line.append(el('p', { cls: 'in-pr-note', t: own ? 'prod-error' : 'mat-note', text: notes.join(' ') }));
      }
    }
    wrap.append(line);
    const mine = market.view(r.m.typeId);
    if (c && (c.estimate || c.buyOnly || c.depth || mine.mine?.depth)) {
      const px = el('div', { cls: 'in-pxline' });
      px.append(priceCell({ hubName: hubName.split(' ')[0]!, need: r.m.quantity, now, hub: hubPrices(c), ...mine }));
      wrap.append(px);
    }
    return wrap;
  }

  function lineEl(rows: Row[]): HTMLElement {
    // A too-large row never gets a price: it counts toward neither side of "n of m".
    const priced = rows.filter((r) => !r.tooLarge);
    const n = priced.length;
    const withDepth = priced.filter((r) => r.chip === 'depth').length;
    const official = rows.some((r) => r.cell?.estimateReason === 'estimate_unavailable');
    const kind = n > 0 && withDepth === n ? 'settled' : official ? 'official' : 'fill';
    const text = kind === 'settled' ? `All ${counted(n, 'type')} ${n === 1 ? 'has a depth price' : 'have depth prices'}.`
      : kind === 'official' ? 'Hub estimates need the official install. This developer-folder install shows depth prices only, so types stay queued until their depth arrives.'
        : `Estimates first, depth fills in. ${withDepth} of ${counted(n, 'type')} ${withDepth === 1 ? 'has a depth price' : 'have depth prices'}.`;
    const pl = el('div', { cls: 'in-pline', t: 'price-line' });
    pl.setAttribute('data-k', kind);
    pl.setAttribute('role', 'status');
    pl.append(el('span', { text }));
    const pct = kind === 'settled' ? 100 : n > 0 ? Math.floor((withDepth / n) * 100) : 0;
    const prog = el('div', { cls: 'in-prog', t: 'price-progress' });
    if (pct === 100) prog.setAttribute('data-ok', '1');
    const bar = el('i');
    bar.setAttribute('style', `width:${pct}%`);
    prog.append(bar);
    pl.append(prog);
    return pl;
  }

  /** The materials sum and the count of rows with no price (a too-large row is neither). The product row is never part of it. */
  const totalsOf = (rows: Row[]): { sum: bigint; miss: number } => {
    let sum = 0n; let miss = 0;
    for (const r of rows) { if (r.tooLarge) continue; else if (r.total === null) miss++; else sum += r.total; }
    return { sum, miss };
  };

  /** The product's row above the materials (board frames 32-39): its own header, one row, the S / B / M line under it. */
  function productEl(row: Row, now: number): HTMLElement {
    const box = el('div', { cls: 'in-rows', t: 'product-rows' });
    const head = el('div', { cls: 'in-cols in-head in-prp' });
    head.append(el('span', { text: 'Product' }), el('span', { cls: 'in-num', text: 'Quantity' }), el('span', { cls: 'in-num', text: 'Unit (ISK)' }),
      el('span', { cls: 'in-num', text: 'Line total (ISK)' }), el('span', { cls: 'in-num', text: 'Price' }));
    const w = rowEl(row, now, true);
    scopes.set(`p:${row.m.typeId}`, w);
    box.append(head, w);
    return box;
  }

  /** One plain line under the materials total: one run's materials against the product's price for one run's output (`perRun` units, the product row's Quantity). No profit, no build cost beyond the materials. */
  function compareEl(prod: Row, rows: Row[]): HTMLElement | null {
    if (prod.total === null || prod.chip === 'failed' || prod.tooLarge) return null;
    const { sum, miss } = totalsOf(rows);
    if (rows.some((r) => r.tooLarge)) return null;
    const name = prod.m.name;
    const text = miss > 0 ? `Materials so far ${shortIsk(sum)} (partial), buy the ${name} ${shortIsk(prod.total)}.`
      : prod.total < sum ? `Buying the ${name} (${shortIsk(prod.total)}) costs less than its materials (${shortIsk(sum)}).`
        : `Materials ${shortIsk(sum)}, buy the ${name} ${shortIsk(prod.total)}.`;
    return el('p', { cls: 'in-note', t: 'product-compare', text });
  }

  function materialsEl(rows: Row[], now: number): HTMLElement {
    const box2 = el('div', { cls: 'in-rows', t: 'materials' });
    const head = el('div', { cls: 'in-cols in-head in-prp' });
    head.append(el('span', { text: 'Material' }), el('span', { cls: 'in-num', text: 'Quantity' }), el('span', { cls: 'in-num', text: 'Unit (ISK)' }),
      el('span', { cls: 'in-num', text: 'Line total (ISK)' }), el('span', { cls: 'in-num', text: 'Price' }));
    box2.append(head);
    for (const r of rows) { const w = rowEl(r, now); scopes.set(`r:${r.m.typeId}`, w); box2.append(w); }
    const { sum, miss } = totalsOf(rows);
    const tot = el('div', { cls: 'in-cols in-prp in-pr-tot', t: 'materials-total' });
    tot.append(el('span', { text: 'Recipe materials' }), el('span'), el('span'), el('span', { cls: 'in-num', t: 'total-amount', text: `${iskFull(sum)} ISK` }), el('span'));
    if (miss > 0) { const p = el('p', { cls: 'in-pr-note', t: 'total-note', text: `${miss} of ${counted(rows.filter((r) => !r.tooLarge).length, 'type')} ${miss === 1 ? 'has' : 'have'} no price yet; the total is partial.` }); p.setAttribute('data-k', 'warn'); tot.append(p); }
    box2.append(tot);
    return box2;
  }

  // ---- render ----------------------------------------------------------------------------------------------------------------------------
  /** The header and the state line above the redrawn content; false removes them. */
  function header(shown: boolean): void {
    // The market row stays in every state; without a product it holds only the picker, its entry and the banner.
    if (!shown && !market.label) { prod.remove(); banner?.remove(); banner = null; return; }
    if (shown) {
      if (product?.typeId !== productId || product.name !== productName) {
        product?.node.remove();
        const title = el('h3', { t: 'product-name', text: productName === '' ? 'Product' : productName });
        const node = productName === '' ? el('span', { cls: 'in-item', t: 'item' }) : itemCell(icons, { typeId: productId, name: productName, nameEl: title });
        if (productName === '') node.append(itemThumb(icons, productId), title); // not read yet: nothing to copy
        product = { typeId: productId, name: productName, node };
        prod.insertBefore(product.node, prod.firstChild);
      }
      if (refresh.parentNode !== prod) prod.append(refresh);
      if (status === 'ready') {
        const mk = basisMarket();
        sub.textContent = `Recipe: ${mats.length} material types · prices from ${mk === undefined ? hubName : `${marketShort(mk)}, then ${hubName}`}`;
        if (sub.parentNode !== prod) prod.insertBefore(sub, market.label ?? refresh);
      } else sub.remove();
    } else {
      product?.node.remove();
      product = null;
      sub.remove();
      refresh.remove();
    }
    market.sync();
    const next = market.entryEl();
    if (next !== entry) { entry?.remove(); entry = next; if (next) prod.insertBefore(next, shown ? refresh : null); }
    if (prod.parentNode !== panel) panel.append(prod);
    const state = shown && status !== 'ready' ? null : market.bannerEl();
    if (state !== banner) { banner?.remove(); banner = state; if (state) panel.append(state); }
  }

  function render(): void {
    const active = document.activeElement as HTMLElement | null;
    const held = active ? [...scopes].find(([, w]) => w.contains(active)) : undefined;
    const hook = held ? active!.getAttribute('data-t') : null;
    for (const n of dyn) n.remove();
    dyn = [];
    scopes = new Map();
    header(status === 'loading' || status === 'ready');
    const out: HTMLElement[] = [];
    if (status === 'idle') out.push(msg('empty', 'msg-empty', 'Search a product', 'Pick a ship or a component to see the price of each material in its recipe. Estimates arrive first; depth prices replace them as they load.'));
    else if (status === 'hits') {
      const list = el('div', { cls: 'in-hits', t: 'search-results' });
      for (const h of hits) {
        const wrap = el('span', { cls: 'in-item', t: 'item' });
        const b = el('button', { cls: 'in-hit', t: 'search-result' });
        b.type = 'button';
        b.setAttribute('data-id', String(h.typeId));
        b.append(itemThumb(icons, h.typeId), el('span', { cls: 'in-name', text: h.name }), el('span', { cls: 'in-dim in-mono', text: h.group }));
        b.addEventListener('click', () => { void choose(h); });
        wrap.append(b, copyNameButton(h.name));
        scopes.set(`h:${h.typeId}`, wrap);
        list.append(wrap);
      }
      out.push(list, el('p', { cls: 'in-note', text: 'Pick a product to price its recipe.' }));
    } else if (status === 'error') out.push(msg('error', 'msg-error', 'The recipe cannot be read', 'The recipe for this product could not be loaded. Nothing was changed.', btn('retry', 'Try again', { ico: 'retry', on: () => last() })));
    else if (status === 'loading') {
      const sk = el('div', { cls: 'in-sk', t: 'msg-loading' });
      sk.setAttribute('aria-busy', 'true');
      sk.append(el('div', { cls: 'in-skel in-skel-w6' }), el('div', { cls: 'in-skel' }), el('div', { cls: 'in-skel in-skel-w8' }));
      out.push(sk, el('p', { cls: 'in-age', text: 'Reading the recipe…' }));
    } else {
      if (market.notice !== '') { const p = el('p', { cls: 'in-note', text: market.notice }); p.setAttribute('role', 'status'); out.push(p); }
      const now = d.nowMs();
      const rows = mats.map((m) => rowOf(m, now));
      if (rows.length > 0) {
        const prod = productId > 0 ? rowOf({ typeId: productId, name: productName, quantity: perRun }, now) : null;
        out.push(lineEl(rows));
        if (prod) out.push(productEl(prod, now));
        out.push(materialsEl(rows, now));
        const cmp = prod ? compareEl(prod, rows) : null;
        if (cmp) out.push(cmp);
      }
    }
    for (const n of out) panel.append(n);
    dyn = out;
    if (held && hook !== null) [...(scopes.get(held[0])?.querySelectorAll<HTMLElement>('[data-t]') ?? [])].find((n) => n.getAttribute('data-t') === hook)?.focus({ preventScroll: true }); // the tick draws too: the page stays where it was scrolled
  }

  const arm = (): void => { tick = d.timer.set(() => { render(); arm(); }, TICK_MS); };
  off = d.cache.on(() => { if (status === 'ready') render(); });
  // A landed structure read only redraws: asking again from here would loop on a state that is not ok.
  const offStructures = d.structures?.on(() => { if (status === 'ready') render(); });
  arm();
  render();
  if (d.project?.product) void choose({ typeId: d.project.product.typeId, name: d.project.product.name, group: '' });
  const pause = (): void => { if (tick !== null) d.timer.clear(tick); tick = null; };
  return { pause, resume(): void { if (disposed || tick !== null) return; render(); arm(); }, dispose(): void {
    disposed = true;
    market.dispose();
    homeCtl?.dispose();
    if (off) off();
    off = null;
    offStructures?.();
    pause();
    icons.dispose();
  } };
}
