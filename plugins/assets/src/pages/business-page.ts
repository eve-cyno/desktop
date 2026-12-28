// The business tabs' page: the Orders and Jobs tabs read from the store and shown in the page-side table (view/table.ts). Wallet and Contracts
// join in the same file through `TAB_FACTORIES`: a tab is a factory that returns `{ kinds, detach, read }`, nothing else in this file changes.
//
//   show(tab)   the tab opened: reads and draws; a tab this page does not own hides it
//   read()      returns the drawing of one read as a closure; the page draws it only if no newer read started (gen), so a slow read never overwrites a newer one
//   triggers    while a tab is shown: a run of its kind that ended ok (`run-end`), `dataChanged` (price book, setting), `show`; a burst is one read (REFRESH_DEBOUNCE_MS)
// Names and places are resolved here, not in the view: type names from the sde.types pack, regions from sde.universe, places by `classifyRoot` over the NPC stations,
// the structure lookups and the user's own names (the same four sources as the list's places); a missing pack leaves `Unknown type <id>` and `Unknown place <id>`.
// Owners: every read takes the characters the host lists now, so a character it no longer lists (hidden, its rows not yet deleted) is in
// no tab, footer, banner or CSV; `refresh` reads the open tab again when the removal guard hides one. Until the first read after a `show` or `refresh` is
// drawn, the Export menu gets no view and Ctrl+C copies nothing (the view's last lines may hold a hidden owner). A place takes a structure name from a
// listed owner's row only. An owner, issuer or assignee without a name is a dash, never its id.
// Scope: each tab (Orders, Jobs, Wallet, Contracts) reads the listed characters narrowed to its scope's members (`scope.members(tab)`), so rows, footer, banners,
// CSV and copy follow the scope; the places, names and the filters' owner choices still take every listed character (a scope never prunes a filter). A member the host
// no longer lists is not read, and a scope that lost all its characters is All once the list page has read it again (`dataChanged`).
// The Orders footer is the Worth lines for sell orders and buy escrow through `computeWorth` over the same rows; no ISK rule is written here.
// Filters: each of Orders, Jobs, Wallet Journal and Wallet Transactions has a filter (pages/business-filter.ts) that runs on the lines the tab
// read; a filter change draws the tab again from those lines. The Orders footer ignores the filter; the CSV and the copy hold the lines the table shows.
import { BLUEPRINT_CATEGORY, picVariant } from '../logic/pictures.js';
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { EngineEvent, EventBus } from '../sync/events.js';
import type { JobKind } from '../logic/scheduler.js';
import type { Shell } from '../view/shell.js';
import type { DocLike } from '../view/dom.js';
import { lineOwner } from '../logic/business-cols.js';
import { blueprintRow, createTabFilter, jobRow, journalRow, orderRow, txnRow, type TabFilter } from './business-filter.js';
import type { BusinessView } from '../logic/business-cols.js';
import { createOrdersView, type OrderLine, type OrdersFoot, type OrdersModel, type OutbidModel } from '../view/orders.js';
import { openHubHelp, type HubHelp } from '../view/hubhelp.js';
import { openStationsDialog } from './stations-page.js';
import type { StationsDialog } from '../view/stations.js';
import { outbidOn, setOutbidBatch, stationStopQuery, structureStatuses, watchedStations } from '../store/stations.js';
import { stationBookQuery } from '../store/queries-stations.js';
import { bookKey, stationMarks } from '../logic/ordermarks.js';
import type { StationBookRow } from '../logic/outbid.js';
import { S52 } from '../strings.js';
import { createJobsView, type JobLine, type JobsModel } from '../view/jobs.js';
import { createBlueprintsView, type BlueprintLine, type BlueprintsModel, type CorpNote } from '../view/blueprints.js';
import { blueprintChainQuery, blueprintCorpStatesQuery, blueprintFallbackChainQuery, blueprintStatesQuery, blueprintsCorpQuery, blueprintsFallbackQuery, blueprintsPersonalQuery } from '../store/queries-blueprints.js';
import { createWalletView, type BalanceLine, type JournalLine, type TxnLine, type WalletModel } from '../view/wallet.js';
import { contractTitle, createContractsView, type ContractDetail, type ItemLine, type ContractLine, type ContractsModel } from '../view/contracts.js';
import { contractItemStatesQuery, contractItemsOfQuery } from '../store/queries-contracts.js';
import { wantContractItems as wantContractItemsDefault } from '../sync/contract-items-run.js';
import { classifyRoot, type StructureInfo } from '../logic/places.js';
import { activityName } from '../logic/activities.js';
import { combineWorth, computeWorth, orderRowOf, type DbRow, type PriceCtx } from '../logic/worth.js';
import type { HubPriceCtx } from '../logic/prices.js';
import { hubCtxOf, readHubFeed } from '../store/hub-basis.js';
import type { TimeBasis, TimeOpts } from '../logic/format.js';
import {
  ordersPageQuery, jobsPageQuery, corpOrdersPageQuery, corpJobsPageQuery, corpWalletBalancesQuery, kindStateQuery, placeNamesQuery, walletBalancesQuery, journalPageQuery, txnPageQuery, contractsPageQuery, corporationContractsPageQuery, entityNamesQuery, firstRunQuery,
} from '../store/queries-business.js';
import { bookQuery, snapshotQuery } from '../store/queries-worth.js';
import { loadStructureRows } from '../sync/structures-run.js';
import { readCorporations } from './corp-feed.js';
import { divisionLabel, hangarFlag } from '../logic/corp.js';
import { unitPrice } from '../logic/prices.js';
import { packsLoader, type Packs } from './list-feed.js';
import { writeClipboard } from './list-copy.js';
import { LIST_TEXT, S06, S22, S32 } from '../strings.js';
import type { Table } from '../view/table.js';
import type { CsvCell } from '../logic/csv.js';
import {
  BLUEPRINTS_CSV_HEADER, blueprintsCsvRow, CONTRACTS_CSV_HEADER, JOBS_CSV_HEADER, JOURNAL_CSV_HEADER, ORDERS_CSV_HEADER, TRANSACTIONS_CSV_HEADER,
  contractsCsvRow, jobsCsvRow, journalCsvRow, ordersCsvRow, transactionsCsvRow,
} from '../logic/business-csv.js';
import { arraySource, type CopyLine, type ExportView } from './export.js';
import type { ScopeController, ScopeTab } from './scope-state.js';

/** Reads that come within this many ms of each other are one. */
export const BUSINESS_DEBOUNCE_MS = 150;
/** Relative times are drawn again this often while a tab is shown. */
export const RELATIVE_REDRAW_MS = 60_000;
const DAY_MS = 86_400_000;

export interface BusinessPageDeps {
  host: HostPort;
  store: Store;
  doc: DocLike;
  /** `root` is where the filter dialogs go (the `.as` root); a test shell without one gets them in `main`. */
  shell: Pick<Shell, 'main' | 'announcer'> & Partial<Pick<Shell, 'root'>>;
  events: Pick<EventBus, 'on'>;
  /** The page's shared loader of the item packs (main.ts makes one for the list and the business tabs); a test may leave it out. */
  packs?: ReturnType<typeof packsLoader>;
  /** The tabs' scopes; a test may leave it out (every tab then shows all listed characters). */
  scope?: Pick<ScopeController, 'members'> & Partial<Pick<ScopeController, 'corp'>>;
  /** Asks the contract items run to read a contract first (the default is the runner's `wantContractItems`); a test replaces it. */
  wantContractItems?(owner: number, contractId: number): void;
  /** The sync details and Sync now, for the Blueprints banners. */
  onDetails?(): void;
  onSyncNow?(): void;
  /** Engine.nudge: the Stations dialog makes the station-book job due after an add. A test may leave it out (no job is made due). */
  nudge?(kind: JobKind, ownerCharId: number, subjectId: number): Promise<void>;
  /** The engine's own record of a station-book job stopped for the session by the store's fault (`store`), or null: it overrides the meta stop, which that fault cannot write. */
  bookStop?(): string | null;
  /** the outbid switch changed (the hub table is asked for lazily); the page re-checks whether to ask the host for the table. */
  onOutbidChanged?(): void;
}
export interface BusinessPage {
  /** A tab opened. Returns true when this page owns the tab (the caller then leaves it alone). */
  show(tab: string): boolean;
  /** Another tab opened, or the shell is going away. */
  hide(): void;
  /** The price book or a setting changed. */
  dataChanged(): void;
  /** The characters the host lists changed (the removal guard hid one): the open tab reads again at once. */
  refresh(): void;
  /** What the Export menu offers on the tab this page shows; null when it shows none. */
  exportView(): ExportView | null;
  /** True while a filter dialog or the Load menu of a tab is open (the dialog gate of main.ts). */
  isDialogOpen(): boolean;
  /** Esc from outside: closes the topmost filter dialog; true when one was open. */
  closeDialog(): boolean;
  stop(): void;
}

// ---- reading -----------------------------------------------------------------------------------------------------------------------
export async function rowsOf(store: Pick<Store, 'all'>, q: Parameters<Store['all']>[0]): Promise<DbRow[]> {
  const r = await store.all(q);
  return r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i] ?? null])));
}
const n = (v: unknown): number => Number(v);
const nOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** What the owners' sync rows of one kind say: who is not granted, and who needs re-authorising with the time its data is from. */
export interface OwnerStates { notGranted: number; since: ReadonlyMap<number, number> }
export function ownerStates(rows: readonly DbRow[]): OwnerStates {
  const denied = new Set<number>();
  const since = new Map<number, number>();
  for (const r of rows) {
    const owner = n(r.owner_char_id);
    if (r.state === 'scope_missing') denied.add(owner);
    else if (r.state === 'reauth' && r.last_ok_at !== null) since.set(owner, Math.max(since.get(owner) ?? 0, n(r.last_ok_at)));
  }
  return { notGranted: denied.size, since };
}

/**
 * The label of each place id: an NPC station, a structure, a name of the user's, `Unknown structure` or `Unknown place <id>`. Only the structure
 * rows of `owners` (the characters the host lists now) count: a hidden owner's lookup never names a place.
 */
export async function placeLabels(store: Pick<Store, 'all'>, packs: Packs | null, ids: Iterable<number>, owners: readonly number[]): Promise<Map<number, string>> {
  const want = [...new Set(ids)];
  const listed = new Set(owners);
  const [structs, named] = await Promise.all([loadStructureRows(store), rowsOf(store, placeNamesQuery())]);
  const structures = new Map<number, StructureInfo>();
  for (const s of structs) {
    if (!listed.has(s.ownerCharId)) continue;
    const have = structures.get(s.structureId);
    if (have?.state === 'ok') continue; // an `ok` row of any character wins
    if (!have || s.state === 'ok' || (s.state === 'forbidden' && have.state !== 'forbidden')) structures.set(s.structureId, { state: s.state, name: s.name, systemId: s.systemId });
  }
  const stations = new Map<number, { name: string; systemId: number }>();
  if (packs) for (const id of want) { const st = packs.types.station(id); if (st) stations.set(id, st); }
  const ctx = {
    stations, systems: new Set(packs ? packs.universe.systemIds() : []), structures, systemName: (id: number) => packs?.universe.system(id)?.name,
    placeNames: new Map(named.map((r) => [n(r.location_id), { name: String(r.name), systemId: nOrNull(r.system_id) }])),
  };
  return new Map(want.map((id) => [id, classifyRoot({ id, rootType: 'station' }, ctx).label]));
}

/** The SDE category of blueprints. */
const ITEM_TYPES: ReadonlySet<string> = new Set(['item_exchange', 'auction', 'courier']);
const typeName = (packs: Packs | null, id: number): string => packs?.types.typeName(id) ?? S06.cell.unknownType(id);
/** The name of a listed owner; the reads keep listed owners only, so the dash is a guard, never an id. */
const ownerName = (names: ReadonlyMap<number, string>, owner: number): string => names.get(owner) ?? S06.cell.none;
/** a row of a corporation (`holder_id` is the corporation, `owner_char_id` its reader; the personal rows have holder = owner). */
const isCorpRow = (r: DbRow): boolean => r.holder_id !== null && r.holder_id !== undefined && n(r.holder_id) !== n(r.owner_char_id);
/** The Owner of a line: `Corp: <name>` for a corporation's row, else the character's name; a corporation without a name is a dash, never its id. */
const holderName = (r: DbRow, o: { names: ReadonlyMap<number, string>; corps?: ReadonlyMap<number, string> }): string => (isCorpRow(r) ? o.corps?.get(n(r.holder_id)) ?? S06.cell.none : ownerName(o.names, n(r.owner_char_id)));

/** The personal orders of `rows` (the `business.orders` columns, any state) as the table's lines. */
export function orderLines(rows: readonly DbRow[], o: { packs: Packs | null; places: ReadonlyMap<number, string>; names: ReadonlyMap<number, string>; since: ReadonlyMap<number, number>; corps?: ReadonlyMap<number, string> }): OrderLine[] {
  return rows.map((r) => {
    const owner = n(r.owner_char_id), buy = n(r.is_buy) !== 0;
    const issuedAt = nOrNull(r.issued_at), duration = nOrNull(r.duration);
    const loc = n(r.location_id);
    const regionId = nOrNull(r.region_id);
    return {
      id: n(r.order_id), item: typeName(o.packs, n(r.type_id)), typeId: n(r.type_id), variant: picVariant(o.packs?.types.type(n(r.type_id))?.category), buy, price: n(r.price), remain: n(r.volume_remain), total: n(r.volume_total),
      place: o.places.get(loc) ?? S06.cell.unknownPlace(loc), region: regionId === null ? null : o.packs?.universe.regionName(regionId) ?? null,
      issuedAt, expiresAt: issuedAt !== null && duration !== null ? issuedAt + duration * DAY_MS : null,
      owner: holderName(r, o), state: String(r.state ?? 'open'), ownerSince: isCorpRow(r) ? null : o.since.get(owner) ?? null, escrow: buy ? nOrNull(r.escrow) : null,
    };
  });
}

/**
 * The Worth lines for sell orders (at item value) and buy escrow over `rows`, summed over the owners: the rules are logic/worth.ts's `computeWorth` (the sell line needs the
 * assets snapshot time of the holder, `snapshots` by `owner:holder`). Only the rows of state `open` count; null when there are none (no footer).
 */
export function ordersFoot(all: readonly DbRow[], o: { snapshots: ReadonlyMap<string, number | null>; bookFetchedAt: number | null; staleHours: number; now: number; hub?: HubPriceCtx | null }): OrdersFoot | null {
  // Worth stays open-only: a closed or gone order is not in the footer, whatever filter the table shows.
  const rows = all.filter((r) => r.state === 'open');
  if (rows.length === 0) return null;
  const prices = new Map<number, { average: number | null; adjusted: number | null }>();
  const custom = new Map<number, number>();
  const groups = new Map<string, DbRow[]>();
  for (const r of rows) {
    prices.set(n(r.type_id), { average: nOrNull(r.average), adjusted: nOrNull(r.adjusted) });
    if (r.custom !== null) custom.set(n(r.type_id), n(r.custom));
    const k = `${n(r.owner_char_id)}:${n(r.holder_id)}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }
  const ctx: PriceCtx = {
    book: o.bookFetchedAt === null ? null : { fetchedAt: o.bookFetchedAt }, prices, custom: (t, variant) => (variant === 'item' ? custom.get(t) : undefined), now: o.now, staleHours: o.staleHours, hub: o.hub ?? null,
  };
  const on = { sellOrders: true, escrow: true };
  const total = combineWorth([...groups].map(([k, g]) => computeWorth(
    { holderId: n(g[0]!.owner_char_id), dataAsOf: o.snapshots.get(k) ?? null, assets: null, wallet: null, orders: g.map((r) => (isCorpRow(r) ? { ...orderRowOf(r), isCorporation: false } : orderRowOf(r))), contracts: null }, ctx, on, // a corporation's rows come from its own route: all are its own
  )), on);
  return { sell: total.lines.sellOrders, escrow: total.lines.escrow };
}

/** The pictures of a job: the blueprint is the original (invention uses a copy); the product of copying and invention is a copy, of research the blueprint itself, else the item. */
export function jobPics(activity: number, blueprint: number | null, product: number | null): Pick<JobLine, 'blueprintPic' | 'productPic'> {
  const out: Pick<JobLine, 'blueprintPic' | 'productPic'> = {};
  if (blueprint !== null) out.blueprintPic = { typeId: blueprint, variant: activity === 8 ? 'bpc' : 'bp' };
  if (product !== null) out.productPic = { typeId: product, variant: activity === 5 || activity === 8 ? 'bpc' : activity === 3 || activity === 4 ? 'bp' : 'icon' };
  return out;
}
/** The industry jobs of `rows` (the `business.jobs` columns) as the table's lines. */
export function jobLines(rows: readonly DbRow[], o: { packs: Packs | null; places: ReadonlyMap<number, string>; names: ReadonlyMap<number, string>; since: ReadonlyMap<number, number>; corps?: ReadonlyMap<number, string> }): JobLine[] {
  return rows.map((r) => {
    const owner = n(r.owner_char_id), place = nOrNull(r.facility_id) ?? nOrNull(r.station_id);
    const product = nOrNull(r.product_type_id), blueprint = nOrNull(r.blueprint_type_id);
    return {
      id: n(r.job_id), activity: activityName(n(r.activity_id)), blueprint: blueprint === null ? S06.cell.none : typeName(o.packs, blueprint),
      product: product === null ? null : typeName(o.packs, product), runs: nOrNull(r.runs),
      place: place === null ? S06.cell.none : o.places.get(place) ?? S06.cell.unknownPlace(place), status: String(r.status),
      endAt: nOrNull(r.end_at), completedAt: nOrNull(r.completed_at), owner: holderName(r, o), ownerSince: isCorpRow(r) ? null : o.since.get(owner) ?? null,
      ...jobPics(n(r.activity_id), blueprint, product),
    };
  });
}

/** What the blueprint reads need to place and price a row (all read once per tab read). */
export interface BlueprintCtx {
  packs: Packs | null; places: ReadonlyMap<number, string>; names: ReadonlyMap<number, string>; corps?: ReadonlyMap<number, string>; since: ReadonlyMap<number, number>;
  /** The custom hangar names of each corporation (by corporation id, then division): `Spare hangar` instead of `Division 2`. */
  hangar?: ReadonlyMap<number, ReadonlyMap<number, string>>;
  /** The asset rows a blueprint's place leads through (`blueprints.chain`), by `owner:holder:item`. */
  chain: ReadonlyMap<string, { loc: number; flag: string; type: number; name: string | null }>;
  /** Characters whose rows come from the asset fallback: ME, TE and runs are not known. */
  noDetail: ReadonlySet<number>;
  book: { fetchedAt: number } | null; staleHours: number; now: number; hub?: HubPriceCtx | null;
}
/** The id a blueprint's location leads to, with the container and division steps on the way: `Station › Division 2 › Blueprint Vault`. */
export function blueprintPlace(r: DbRow, c: Pick<BlueprintCtx, 'packs' | 'chain' | 'hangar'>): { root: number; steps: string[] } {
  const owner = n(r.owner_char_id), holder = n(r.holder_id);
  let loc = n(r.location_id), flag = String(r.location_flag ?? '');
  const steps: string[] = [];
  for (let guard = 0; guard < 16; guard++) {
    const node = c.chain.get(`${owner}:${holder}:${loc}`);
    if (!node) break;
    const hf = hangarFlag(flag);
    if (node.flag === 'OfficeFolder') { if (hf.kind === 'division') steps.unshift(divisionLabel(c.hangar?.get(holder)?.get(hf.division), hf.division)); } // the office adds nothing itself: `Office › Division 3` is `Division 3` here
    else steps.unshift(node.name !== null && node.name.trim() !== '' ? node.name.trim() : typeName(c.packs, node.type));
    flag = node.flag; loc = node.loc;
  }
  return { root: loc, steps };
}
/** The blueprints of `rows` (the `blueprints.*` page columns) as the table's lines. */
export function blueprintLines(rows: readonly DbRow[], o: BlueprintCtx): BlueprintLine[] {
  return rows.map((r) => {
    const owner = n(r.owner_char_id), q = n(r.quantity), copy = q === -2, stack = q > 0 ? q : 1;
    const type = n(r.type_id);
    const custom = r.custom === null || r.custom === undefined ? undefined : n(r.custom);
    const price = unitPrice({
      typeId: type, isCopy: copy, quantity: stack, custom: (t, variant) => (t === type && variant === (copy ? 'copy' : 'item') ? custom : undefined), book: o.book, // the row's `custom` is the price of its own variant (the query picks it)
      price: { average: nOrNull(r.average), adjusted: nOrNull(r.adjusted) }, now: o.now, staleHours: o.staleHours, hub: o.hub ?? null,
    });
    const p = blueprintPlace(r, o);
    const detail = !o.noDetail.has(owner) || isCorpRow(r);
    const me = nOrNull(r.me), te = nOrNull(r.te), runs = nOrNull(r.runs);
    return {
      id: n(r.item_id), name: typeName(o.packs, type), typeId: type, copy, stack, me: detail ? me : null, te: detail ? te : null, runs: detail && runs !== null && runs >= 0 ? runs : null, detail,
      place: [o.places.get(p.root) ?? S06.cell.unknownPlace(p.root), ...p.steps].join(S06.cell.pathSep),
      owner: holderName(r, o), ownerSince: isCorpRow(r) ? null : o.since.get(owner) ?? null,
      value: Number.isFinite(price.value) ? price.value : null, ps: price.state,
    };
  });
}
/**
 * The corporations of the scope that give no blueprints: a corporation is readable when one of its readers has an `ok` read; else a reader without the
 * corporation scope is `No permission` (the user can turn it on for that character), else a refused one is `No role`. Others (pending, errors) show no line.
 */
export function corpBlueprintNotes(rows: readonly DbRow[], corpIds: readonly number[], o: { names: ReadonlyMap<number, string>; chars: ReadonlyMap<number, string> }): CorpNote[] {
  const out: CorpNote[] = [];
  for (const id of corpIds) {
    const mine = rows.filter((r) => n(r.subject_id) === id);
    if (mine.some((r) => r.state === 'ok')) continue;
    const denied = mine.find((r) => r.state === 'scope_missing');
    const name = o.names.get(id);
    if (name === undefined) continue;
    if (denied) { const reader = n(denied.owner_char_id); out.push({ name, state: 'no_permission', reader: o.chars.get(reader) ?? null, readerId: o.chars.has(reader) ? reader : null }); continue; }
    if (mine.some((r) => r.state === 'no_role')) out.push({ name, state: 'no_role', reader: null, readerId: null });
  }
  return out;
}

/** The wallet balances as lines (the reads keep the listed characters only). */
export function balanceLines(rows: readonly DbRow[], o: { names: ReadonlyMap<number, string>; since: ReadonlyMap<number, number> }): BalanceLine[] {
  return rows.map((r) => {
    const owner = n(r.owner_char_id);
    return { owner: ownerName(o.names, owner), balance: n(r.balance), asOf: n(r.as_of), ownerSince: o.since.get(owner) ?? null };
  });
}
/** the divisions of the corporations as balance lines, `Corp: <name> · <division name>` or `Division <n>`; the corporation's own data time is each line's. */
export function corpBalanceLines(rows: readonly DbRow[], c: CorpScope): BalanceLine[] {
  return rows.flatMap((r) => {
    const holder = n(r.holder_id), div = n(r.division);
    const name = c.names.get(holder);
    if (name === undefined) return [];
    return [{ owner: S32.corpDivision(name, divisionLabel(c.wallet.get(holder)?.get(div), div)), balance: n(r.balance), asOf: n(r.as_of), ownerSince: null, corp: { rank: c.rank.get(holder) ?? 0, division: div } }];
  });
}
/** The journal entries (the `business.journal` columns) as lines. */
export function journalLines(rows: readonly DbRow[], names: ReadonlyMap<number, string>): JournalLine[] {
  return rows.map((r) => ({
    id: n(r.id), owner: ownerName(names, n(r.owner_char_id)), at: n(r.at), refType: String(r.ref_type), amount: nOrNull(r.amount), balance: nOrNull(r.balance),
    description: textOrNull(r.description), reason: textOrNull(r.reason),
  }));
}
/** The wallet transactions (the `business.txn` columns) as lines. */
export function txnLines(rows: readonly DbRow[], o: { packs: Packs | null; places: ReadonlyMap<number, string>; names: ReadonlyMap<number, string>; clients: ReadonlyMap<number, string> }): TxnLine[] {
  return rows.map((r) => {
    const loc = nOrNull(r.location_id), client = nOrNull(r.client_id);
    return {
      id: n(r.id), owner: ownerName(o.names, n(r.owner_char_id)), at: n(r.at), item: typeName(o.packs, n(r.type_id)), typeId: n(r.type_id), variant: picVariant(o.packs?.types.type(n(r.type_id))?.category), quantity: n(r.quantity),
      unitPrice: n(r.unit_price), buy: n(r.is_buy) !== 0, place: loc === null ? null : o.places.get(loc) ?? S06.cell.unknownPlace(loc), client: client === null ? null : o.clients.get(client) ?? null,
    };
  });
}
/**
 * One row per contract (the `business.contracts` rows): a contract between two listed characters is in the rows of both; the issuer's row is kept (its owner
 * is the issuer, as the escrow line counts it). A contract whose issuer's row is not read (the issuer is not listed, or not synced) keeps the assignee's row.
 */
export function contractsOnce(rows: readonly DbRow[]): DbRow[] {
  const issued = (r: DbRow): boolean => r.issuer_id !== null && r.issuer_id !== undefined && n(r.issuer_id) === n(r.holder_id);
  const byIssuer = new Set(rows.filter(issued).map((r) => n(r.contract_id)));
  const seen = new Set<number>();
  return rows.filter((r) => {
    const id = n(r.contract_id);
    if (seen.has(id) || (!issued(r) && byIssuer.has(id))) return false;
    seen.add(id);
    return true;
  });
}
/**
 * One row per corporation contract (`business.corporationContracts`). The listing character is not a party, so the issuer rule of `contractsOnce` does not apply:
 * a contract on the lists of two listed characters keeps the row of the lowest owner id (deterministic, whatever order the store answers in).
 */
export function corporationContractsOnce(rows: readonly DbRow[]): DbRow[] {
  const best = new Map<number, DbRow>();
  for (const r of rows) {
    const id = n(r.contract_id), at = best.get(id);
    if (at === undefined || n(r.owner_char_id) < n(at.owner_char_id)) best.set(id, r);
  }
  return [...best.values()];
}
/** The contracts (the `business.contracts` columns) as lines; on the Corporation sub-tab (`corporation`) the Issuer is the issuing corporation (board `Corporation contracts`), never the listed character; an issuer or assignee without a name is a dash (as the Transactions client), never its id. */
export function contractLines(rows: readonly DbRow[], o: { places: ReadonlyMap<number, string>; names: ReadonlyMap<number, string>; clients: ReadonlyMap<number, string>; since: ReadonlyMap<number, number> }, opts: { corporation?: boolean } = {}): ContractLine[] {
  const who = (id: number | null): string | null => (id === null ? null : o.clients.get(id) ?? o.names.get(id) ?? null);
  const where = (id: number | null): string | null => (id === null ? null : o.places.get(id) ?? S06.cell.unknownPlace(id));
  return rows.map((r) => {
    const owner = n(r.owner_char_id);
    return {
      id: n(r.contract_id), type: String(r.contract_type), status: String(r.status), title: textOrNull(r.title), issuer: who(nOrNull(opts.corporation ? r.issuer_corporation_id : r.issuer_id)) ?? S06.cell.none,
      assignee: who(nOrNull(r.assignee_id)), price: nOrNull(r.price), buyout: nOrNull(r.buyout), reward: nOrNull(r.reward), collateral: nOrNull(r.collateral), volume: nOrNull(r.volume),
      issuedAt: nOrNull(r.issued_at), expiresAt: nOrNull(r.expires_at), from: where(nOrNull(r.start_location_id)), to: where(nOrNull(r.end_location_id)),
      owner: ownerName(o.names, owner), ownerSince: o.since.get(owner) ?? null,
    };
  });
}
/** The names ESI gave, by entity id over all owners (an empty name is none). */
export function nameMap(rows: readonly DbRow[]): Map<number, string> {
  const m = new Map<number, string>();
  for (const r of rows) if (String(r.name) !== '' && !m.has(n(r.entity_id))) m.set(n(r.entity_id), String(r.name));
  return m;
}
const textOrNull = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

// ---- the tabs ----------------------------------------------------------------------------------------------------------------------
/** The characters the host lists now: their names, and their ids for the reads (an owner it no longer lists is hidden at once). */
async function listedOwners(e: Pick<TabEnv, 'host' | 'members' | 'corp'>, view: ScopeTab): Promise<{ names: Map<number, string>; ids: number[]; all: number[]; chars: { id: number; name: string }[] }> {
  const chars = await e.host.characters.list();
  const all = chars.map((c) => c.id);
  const members = e.members(view);
  // a corporation scope holds no character of its own: its members are that corporation's id
  const ids = e.corp(view) !== null ? [] : members === null ? all : all.filter((id) => members.includes(id));
  return { names: new Map(chars.map((c) => [c.id, c.name])), ids, all, chars };
}
/** Remembers whose each line is (the owner condition of a filter reads it), outside the line: no cell and no mapper output holds a character id. */
function tagged<L extends object>(lines: L[], rows: readonly DbRow[]): L[] {
  lines.forEach((l, i) => lineOwner.set(l, n(rows[i]!.owner_char_id)));
  return lines;
}
/** As `tagged`, for the lines of corporations: the owner of such a line is the corporation (a filter on a character never matches it). */
function taggedCorp<L extends object>(lines: L[], rows: readonly DbRow[]): L[] {
  lines.forEach((l, i) => lineOwner.set(l, n(rows[i]!.holder_id)));
  return lines;
}
/** The corporations a tab shows: none under a scope of characters, every listed corporation under All, the one corporation under a corporation scope. */
export interface CorpScope { ids: number[]; names: Map<number, string>; rank: Map<number, number>; wallet: Map<number, Map<number, string>>; hangar: Map<number, Map<number, string>>; readers: number[] }
const NO_CORPS: CorpScope = { ids: [], names: new Map(), rank: new Map(), wallet: new Map(), hangar: new Map(), readers: [] };
async function corpScope(e: Pick<TabEnv, 'store' | 'members' | 'corp'>, view: ScopeTab, chars: readonly { id: number; name: string }[]): Promise<CorpScope> {
  const only = e.corp(view);
  if (e.members(view) !== null && only === null) return NO_CORPS;
  const w = await readCorporations(e.store, chars, false);
  const entries = only === null ? w.entries : w.entries.filter((c) => c.id === only);
  return {
    ids: entries.map((c) => c.id), names: new Map(entries.map((c) => [c.id, S22.corp(c.name)])), rank: new Map(w.entries.map((c, i) => [c.id, i])), wallet: w.wallet, hangar: w.hangar,
    readers: [...new Set(chars.map((c) => c.id))],
  };
}
/** The tab each filtered view belongs to. */
const TAB_OF: Readonly<Record<BusinessView, string>> = { orders: 'orders', jobs: 'jobs', blueprints: 'blueprints', journal: 'wallet', transactions: 'wallet' };
/** The listed characters as the filter's owner choices. */
const owners = (names: ReadonlyMap<number, string>, ids: readonly number[]): { id: number; name: string }[] => ids.map((id) => ({ id, name: names.get(id) ?? S06.cell.none }));
interface TabEnv {
  host: HostPort;
  store: Pick<Store, 'all' | 'write'>;
  /** the outbid switch writes meta `outbid_on` and the tab reads again; `Stations…` and the help are the page's dialogs. */
  setOutbid(on: boolean): Promise<void>;
  bookStop?: () => string | null;
  openStations(opener: any): void;
  openHelp(anchor: any): void;
  doc: DocLike;
  main: any;
  /** The member ids of a tab's scope, or null (All). */
  members(view: ScopeTab): number[] | null;
  /** the corporation of a corporation scope, else null. */
  corp(view: ScopeTab): number | null;
  packs(): Promise<Packs | null>;
  time(): Promise<TimeOpts>;
  wantItems(owner: number, contractId: number): void;
  announce(text: string): void;
  /** A table's Ctrl+C: writes the clipboard and announces the result. */
  copy(text: string, rows: number): void;
  /** The filter of a view; `redraw` draws the tab again from the lines it holds. */
  filter(view: BusinessView, tab: string, redraw: () => void): TabFilter;
  /** The Export menu's Copy selected rows: the table's copy, with a copied result handed to `onCopied` (the status line, 1.4) instead of announced. */
  copySelected(table: Table, onCopied: (line: CopyLine) => void): void;
  /** The sync details and Sync now (main.ts; a test may leave them out). */
  onDetails?(): void;
  onSyncNow?(): void;
}
export interface BusinessTab {
  /** The run kinds whose end (ok) makes this tab read again. */
  kinds: ReadonlySet<string>;
  /** The shell cleared the panel. */
  detach(): void;
  /** The page is torn down: the tab's tables stop watching their viewports. */
  stop(): void;
  /** Reads; the closure draws the result. */
  read(): Promise<() => void>;
  /** the rows the tab shows, for the Export menu. */
  exportView(): ExportView;
  /** the focus of a closing Stations dialog whose opener left the page (Orders: the checked switch radio, else `Stations…`). */
  focusBack?(): void;
}

/**
 * The Export menu over a table and the lines it shows, in its order (logic/business-csv.ts makes the cells). The lines and the selection are both read
 * when the menu opens: a redraw before the pick changes neither, so the selection always indexes the lines it was made on.
 */
function tableExport<T>(e: TabEnv, tab: string, header: readonly string[], lines: readonly T[], row: (x: T) => CsvCell[], table: Table): ExportView {
  const selection = table.selectedRanges();
  return {
    canView: lines.length > 0,
    selected: table.selectedCount(),
    copy: (onCopied) => e.copySelected(table, onCopied),
    source(selectedOnly) {
      const ranges = selectedOnly ? selection : lines.length > 0 ? [[0, lines.length - 1] as const] : [];
      return arraySource(tab, header, ranges.flatMap(([lo, hi]) => lines.slice(lo, hi + 1).map(row)));
    },
  };
}

/**
 * the station marks of the open orders. Off: no mark cells and no station-book read. On: the watched NPC stations, their books and the stop of the last
 * cycle; a hub order has no mark (the switch drives station marks only). `lines[i]` is the line of `rows[i]`.
 */
export async function outbidModel(store: Pick<Store, 'all'>, lines: readonly OrderLine[], rows: readonly DbRow[], places: ReadonlyMap<number, string>, now: number, bookStop?: () => string | null): Promise<OutbidModel> {
  if (!(await outbidOn(store))) return { on: false, stations: 0, marks: new Map() };
  const watched = new Set((await watchedStations(store)).map((w) => w.locationId)); // stations and structures
  if (watched.size === 0) return { on: true, stations: 0, marks: new Map() };
  const [book, stop, status] = await Promise.all([store.all(stationBookQuery), store.all(stationStopQuery), structureStatuses(store)]);
  const books = new Map<string, StationBookRow>(book.rows.map((r) => [bookKey(Number(r[0]), Number(r[1])), { bestSell: r[2] === null ? null : Number(r[2]), bestBuy: r[3] === null ? null : Number(r[3]), asOf: Number(r[4]) }]));
  const open = lines.flatMap((line, i) => (line.state !== 'open' ? [] : [{
    key: line, typeId: n(rows[i]!.type_id),
    input: { isBuy: line.buy, price: line.price, locationId: n(rows[i]!.location_id), issuedAtMs: line.issuedAt ?? 0, corporation: isCorpRow(rows[i]!) },
  }]));
  const stopped = stop.rows[0]?.[0];
  const noAccess = new Set([...status].filter(([, s]) => s.kind === 'no_access').map(([id]) => id));
  const marks = stationMarks(open, { watched, books, stop: bookStop?.() ?? (typeof stopped === 'string' ? stopped : null), noAccess, now, placeName: (id) => places.get(id) ?? '' });
  return { on: true, stations: watched.size, marks };
}

export const TAB_FACTORIES: Readonly<Record<string, (e: TabEnv) => BusinessTab>> = {
  orders(e) {
    let redraw = (): void => undefined;
    const tf = e.filter('orders', 'Orders', () => redraw());
    const view = createOrdersView(e.doc, e.main, {
      announce: e.announce, onCopy: e.copy, filter: tf.ui,
      outbid: { onSwitch: (on) => { void e.setOutbid(on).catch(() => undefined); }, onStations: (opener) => e.openStations(opener), onHelp: (anchor) => e.openHelp(anchor) },
    });
    return {
      kinds: new Set(['orders', 'orders_history', 'corp_orders', 'station_book']),
      detach: () => view.detach(),
      stop: () => view.stop(),
      exportView: () => tableExport(e, 'orders', ORDERS_CSV_HEADER, view.shownLines(), ordersCsvRow, view.table),
      focusBack: () => { view.focusOutbid(); },
      async read() {
        const { names, ids, all, chars } = await listedOwners(e, 'orders');
        await tf.load();
        const corp = await corpScope(e, 'orders', chars);
        const [personal, corpRows, states, packs, time, settings, book] = await Promise.all([
          rowsOf(e.store, ordersPageQuery(ids)), corp.ids.length === 0 ? [] : rowsOf(e.store, corpOrdersPageQuery(corp.readers, corp.ids)), rowsOf(e.store, kindStateQuery('orders', ids)),
          e.packs(), e.time(), e.host.settings.get(), rowsOf(e.store, bookQuery()),
        ]);
        const rows = [...personal, ...corpRows];
        const holders = [...new Set(rows.map((r) => `${n(r.owner_char_id)}:${n(r.holder_id)}`))];
        const snaps = await Promise.all(holders.map(async (k) => {
          const [owner, holder] = k.split(':').map(Number) as [number, number];
          return [k, nOrNull((await rowsOf(e.store, snapshotQuery(owner, holder, owner !== holder)))[0]?.data_as_of)] as const;
        }));
        const places = await placeLabels(e.store, packs, rows.map((r) => n(r.location_id)), all);
        const st = ownerStates(states);
        const personalLines = tagged(orderLines(personal, { packs, places, names, since: st.since }), personal);
        const corpLines = taggedCorp(orderLines(corpRows, { packs, places, names, since: st.since, corps: corp.names }), corpRows);
        const outbid = await outbidModel(e.store, [...personalLines, ...corpLines], rows, places, time.now, e.bookStop);
        const model: OrdersModel = {
          rows: [...personalLines, ...corpLines], notGranted: st.notGranted, time, outbid,
          foot: ordersFoot(rows, { snapshots: new Map(snaps), bookFetchedAt: nOrNull(book[0]?.fetched_at), staleHours: Number(settings.priceStaleHours ?? 6), now: time.now, hub: hubCtxOf(await readHubFeed(e.store)) }),
        };
        tf.sync(owners(names, all), time, ids, [...corp.names].map(([id, name]) => ({ id, name }))); // `Owner is one of` takes Corp: <name>; in memory only, never stored
        redraw = () => view.render({ ...model, pass: tf.pass(model.rows, orderRow) });
        return () => redraw();
      },
    };
  },
  blueprints(e) {
    let redraw = (): void => undefined;
    const tf = e.filter('blueprints', 'Blueprints', () => redraw());
    // `Allow blueprint details` and `Turn on` open the Characters page for the character (the character, never a re-authorisation)
    const open = (characterId: number): Promise<unknown> | void => e.host.characters.open?.({ characterId });
    const view = createBlueprintsView(e.doc, e.main, { announce: e.announce, onCopy: e.copy, filter: tf.ui, onAllow: open, onTurnOn: open, onDetails: () => e.onDetails?.(), onSyncNow: () => e.onSyncNow?.() });
    return {
      kinds: new Set(['blueprints', 'corp_blueprints', 'assets']),
      detach: () => view.detach(),
      stop: () => view.stop(),
      exportView: () => tableExport(e, 'blueprints', BLUEPRINTS_CSV_HEADER, view.shownLines(), blueprintsCsvRow, view.table),
      async read() {
        const { names, ids, all, chars } = await listedOwners(e, 'blueprints');
        await tf.load();
        const corp = await corpScope(e, 'blueprints', chars);
        const [states, packs, time, settings, book] = await Promise.all([
          rowsOf(e.store, blueprintStatesQuery(ids)), e.packs(), e.time(), e.host.settings.get(), rowsOf(e.store, bookQuery()),
        ]);
        const types = packs ? packs.types.typeIds().filter((t) => packs.types.type(t)?.category === BLUEPRINT_CATEGORY) : [];
        const personal = await rowsOf(e.store, blueprintsPersonalQuery(ids));
        const have = new Set(personal.map((r) => n(r.owner_char_id)));
        // a character without the blueprint scope shows its asset rows of blueprint types, without ME, TE and runs
        const fallbackOwners = ids.filter((id) => states.some((r) => n(r.owner_char_id) === id && r.state === 'scope_missing') && !have.has(id));
        const [fallback, corpRows, corpStates, chain, fchain] = await Promise.all([
          fallbackOwners.length === 0 || types.length === 0 ? [] : rowsOf(e.store, blueprintsFallbackQuery(fallbackOwners, types)),
          corp.ids.length === 0 ? [] : rowsOf(e.store, blueprintsCorpQuery(corp.readers, corp.ids)),
          corp.ids.length === 0 ? [] : rowsOf(e.store, blueprintCorpStatesQuery(corp.ids)),
          rowsOf(e.store, blueprintChainQuery(corp.ids.length === 0 ? ids : [...new Set([...ids, ...corp.readers])])),
          fallbackOwners.length === 0 || types.length === 0 ? [] : rowsOf(e.store, blueprintFallbackChainQuery(fallbackOwners, types)),
        ]);
        const rows = [...personal, ...fallback, ...corpRows];
        const links = new Map<string, { loc: number; flag: string; type: number; name: string | null }>();
        for (const c of [...chain, ...fchain]) links.set(`${n(c.owner_char_id)}:${n(c.holder_id)}:${n(c.item_id)}`, { loc: n(c.location_id), flag: String(c.location_flag ?? ''), type: n(c.type_id), name: textOrNull(c.name) });
        const ctx0 = { packs, chain: links, hangar: corp.hangar };
        const places = await placeLabels(e.store, packs, rows.map((r) => blueprintPlace(r, ctx0).root), all);
        const st = ownerStates(states);
        const ctx: BlueprintCtx = {
          ...ctx0, places, names, since: st.since, noDetail: new Set(fallbackOwners), book: nOrNull(book[0]?.fetched_at) === null ? null : { fetchedAt: n(book[0]!.fetched_at) },
          staleHours: Number(settings.priceStaleHours ?? 6), now: time.now, hub: hubCtxOf(await readHubFeed(e.store)),
        };
        const chosen = new Set(fallbackOwners);
        // the characters that read blueprints (a missing scope or a dead token reads none); one row each
        const readers = states.filter((r) => r.state !== 'scope_missing' && r.state !== 'reauth');
        const firstSync = readers.some((r) => r.last_ok_at === null);
        const notRead = readers.filter((r) => r.state === 'incomplete' || r.state === 'error').length;
        const model: BlueprintsModel = {
          rows: [...tagged(blueprintLines(personal, ctx), personal), ...tagged(blueprintLines(fallback, ctx), fallback), ...taggedCorp(blueprintLines(corpRows, { ...ctx, corps: corp.names }), corpRows)],
          time, corpTotal: corp.ids.length, corpNotes: corpBlueprintNotes(corpStates, corp.ids, { names: corp.names, chars: names }),
          noDetail: ids.filter((id) => chosen.has(id)).map((id) => ({ id, name: names.get(id) ?? S06.cell.none })),
          firstSync,
          progress: firstSync ? { done: readers.filter((r) => r.last_ok_at !== null).length, total: readers.length } : null,
          partial: !firstSync && notRead > 0 ? { count: notRead, total: readers.length } : null,
        };
        tf.sync(owners(names, all), time, ids, [...corp.names].map(([id, name]) => ({ id, name }))); // in memory only, never stored
        redraw = () => view.render({ ...model, pass: tf.pass(model.rows, blueprintRow) });
        return () => redraw();
      },
    };
  },
  wallet(e) {
    let redraw = (): void => undefined;
    const filters = { journal: e.filter('journal', 'Wallet', () => redraw()), transactions: e.filter('transactions', 'Wallet', () => redraw()) };
    const view = createWalletView(e.doc, e.main, { announce: e.announce, onCopy: e.copy, onTab: () => redraw(), filters: { journal: filters.journal.ui, transactions: filters.transactions.ui } });
    return {
      kinds: new Set(['wallet', 'journal', 'transactions', 'corp_wallets']),
      detach: () => view.detach(),
      stop: () => view.stop(),
      exportView: () => (view.tab() === 'journal'
        ? tableExport(e, 'wallet-journal', JOURNAL_CSV_HEADER, view.shownJournal(), journalCsvRow, view.journal)
        : tableExport(e, 'wallet-transactions', TRANSACTIONS_CSV_HEADER, view.shownTransactions(), transactionsCsvRow, view.transactions)),
      async read() {
        const { names, ids, all, chars } = await listedOwners(e, 'wallet');
        await Promise.all([filters.journal.load(), filters.transactions.load()]);
        const corp = await corpScope(e, 'wallet', chars);
        const [bal, corpBal, journal, txn, states, packs, time, ents, first] = await Promise.all([
          rowsOf(e.store, walletBalancesQuery(ids)), corp.ids.length === 0 ? [] : rowsOf(e.store, corpWalletBalancesQuery(corp.readers, corp.ids)), rowsOf(e.store, journalPageQuery(ids)), rowsOf(e.store, txnPageQuery(ids)), rowsOf(e.store, kindStateQuery('wallet', ids)),
          e.packs(), e.time(), rowsOf(e.store, entityNamesQuery(all)), rowsOf(e.store, firstRunQuery()),
        ]);
        const places = await placeLabels(e.store, packs, txn.map((r) => nOrNull(r.location_id)).filter((x): x is number => x !== null), all);
        const st = ownerStates(states);
        const since = nOrNull(first[0]?.value);
        const model: WalletModel = {
          balances: [...balanceLines(bal, { names, since: st.since }), ...corpBalanceLines(corpBal, corp)], corpHeader: corp.ids.length > 0, journal: tagged(journalLines(journal, names), journal),
          transactions: tagged(txnLines(txn, { packs, places, names, clients: nameMap(ents) }), txn), since: since !== null && Number.isFinite(since) ? since : null, time,
        };
        for (const f of [filters.journal, filters.transactions]) f.sync(owners(names, all), time, ids);
        // only the open sub-tab's filter runs: the other one runs when its sub-tab opens (the view's onTab asks for a draw then)
        redraw = () => view.render(view.tab() === 'journal' ? { ...model, passJournal: filters.journal.pass(model.journal, journalRow) } : { ...model, passTransactions: filters.transactions.pass(model.transactions, txnRow) });
        return () => redraw();
      },
    };
  },
  contracts(e) {
    // an opened row shows its items. `detail` reads the stored items of the listed owners; `ask` (the first read after the open only) makes the items run
    // read a contract whose items are not read yet. Only the contract types the runner reads have items; a loan shows the plain empty line.
    const detail = async (c: { id: number; title: string; type: string }, owners: readonly number[], ask: boolean): Promise<ContractDetail> => {
      const base = { id: c.id, title: c.title, note: null, give: [], ask: [] };
      if (!ITEM_TYPES.has(c.type)) return { ...base, state: 'ok' };
      const states = await rowsOf(e.store, contractItemStatesQuery(owners, c.id));
      const by = (s: string): DbRow[] => states.filter((r) => r.items_state === s).sort((a, b) => owners.indexOf(n(a.owner_char_id)) - owners.indexOf(n(b.owner_char_id)));
      const oks = by('ok');
      if (oks.length > 0) {
        // The rows say what the ISSUER includes. When the character whose read is shown only received the contract (assignee, not issuer), the sides swap so that
        // `You give` is what that character hands over. An ok read by the issuer wins over the assignee's (the first listed issuer; deterministic).
        // Which listed owner's read is used does not change the lines: every party reads the same ESI item list of the contract.
        const chosen = oks.find((r) => nOrNull(r.issuer_id) === n(r.owner_char_id)) ?? oks[0]!;
        const asAssignee = nOrNull(chosen.issuer_id) !== n(chosen.owner_char_id) && nOrNull(chosen.assignee_id) === n(chosen.owner_char_id);
        const [items, packs] = await Promise.all([rowsOf(e.store, contractItemsOfQuery([n(chosen.owner_char_id)], c.id)), e.packs()]);
        // ESI lists one record per stack: the records of one type in a section are one line with the summed quantity (as the ship view does); a blueprint copy stays apart.
        const lines = (rows: DbRow[]) => {
          const by = new Map<string, ItemLine>();
          for (const r of rows) {
            const copy = nOrNull(r.raw_quantity) === -2, key = `${n(r.type_id)}:${copy ? 'c' : 'o'}`, at = by.get(key);
            if (at) at.quantity += n(r.quantity); else by.set(key, { name: typeName(packs, n(r.type_id)), quantity: n(r.quantity), copy, typeId: n(r.type_id), variant: picVariant(packs?.types.type(n(r.type_id))?.category, copy) });
          }
          return [...by.values()];
        };
        const included = lines(items.filter((r) => n(r.is_included) === 1)), excluded = lines(items.filter((r) => n(r.is_included) !== 1));
        return { ...base, state: 'ok', give: asAssignee ? excluded : included, ask: asAssignee ? included : excluded };
      }
      const none = by('none')[0];
      if (none) { if (ask) e.wantItems(n(none.owner_char_id), c.id); return { ...base, state: 'none' }; }
      const err = by('error')[0];
      if (err) return { ...base, state: 'error', note: textOrNull(err.items_note) };
      const gone = by('gone')[0]; // its stored note (`refused` for a 403, `ESI error 404`) picks the text of the panel
      return { ...base, state: states.length > 0 ? 'gone' : 'ok', note: gone ? textOrNull(gone.items_note) : null }; // no listed owner holds the row any more: the plain empty line, not a load that never ends
    };
    const view = createContractsView(e.doc, e.main, {
      announce: e.announce, onCopy: e.copy,
      onOpen(c) {
        void (async () => {
          const { ids } = await listedOwners(e, 'contracts');
          const d = await detail({ id: c.id, title: contractTitle(c), type: c.type }, ids, true);
          view.setDetail(d);
        })().catch(() => undefined);
      },
    });
    return {
      kinds: new Set(['contracts', 'contract_items']),
      detach: () => view.detach(),
      stop: () => view.stop(),
      exportView: () => tableExport(e, 'contracts', CONTRACTS_CSV_HEADER, view.shownLines(), contractsCsvRow, view.table),
      async read() {
        const { names, ids: owners, all: listed } = await listedOwners(e, 'contracts');
        const [all, states, packs, time, ents] = await Promise.all([
          rowsOf(e.store, contractsPageQuery(owners)), rowsOf(e.store, kindStateQuery('contracts', owners)), e.packs(), e.time(), rowsOf(e.store, entityNamesQuery(listed)),
        ]);
        const corpRows = corporationContractsOnce(await rowsOf(e.store, corporationContractsPageQuery(owners)));
        const rows = contractsOnce(all);
        const ids = [...rows, ...corpRows].flatMap((r) => [nOrNull(r.start_location_id), nOrNull(r.end_location_id)]).filter((x): x is number => x !== null);
        const places = await placeLabels(e.store, packs, ids, listed);
        const st = ownerStates(states);
        const lineOpts = { places, names, clients: nameMap(ents), since: st.since };
        const model: ContractsModel = { rows: contractLines(rows, lineOpts), corp: contractLines(corpRows, lineOpts, { corporation: true }), time };
        const openId = view.detailId();
        const open = openId === null ? undefined : (view.sub() === 'corporation' ? model.corp! : model.rows).find((c) => c.id === openId);
        const d = open ? await detail({ id: open.id, title: contractTitle(open), type: open.type }, owners, false) : null;
        return () => { view.render(model); if (d) view.setDetail(d); };
      },
    };
  },
  jobs(e) {
    let redraw = (): void => undefined;
    const tf = e.filter('jobs', 'Jobs', () => redraw());
    const view = createJobsView(e.doc, e.main, { announce: e.announce, onCopy: e.copy, filter: tf.ui });
    return {
      kinds: new Set(['jobs', 'corp_jobs']),
      detach: () => view.detach(),
      stop: () => view.stop(),
      exportView: () => tableExport(e, 'jobs', JOBS_CSV_HEADER, view.shownLines(), jobsCsvRow, view.table),
      async read() {
        const { names, ids, all, chars } = await listedOwners(e, 'jobs');
        await tf.load();
        const corp = await corpScope(e, 'jobs', chars);
        const [personal, corpRows, states, packs, time] = await Promise.all([
          rowsOf(e.store, jobsPageQuery(ids)), corp.ids.length === 0 ? [] : rowsOf(e.store, corpJobsPageQuery(corp.readers, corp.ids)), rowsOf(e.store, kindStateQuery('jobs', ids)), e.packs(), e.time(),
        ]);
        const rows = [...personal, ...corpRows];
        const places = await placeLabels(e.store, packs, rows.map((r) => nOrNull(r.facility_id) ?? nOrNull(r.station_id)).filter((x): x is number => x !== null), all);
        const st = ownerStates(states);
        const model: JobsModel = { rows: [...tagged(jobLines(personal, { packs, places, names, since: st.since }), personal), ...taggedCorp(jobLines(corpRows, { packs, places, names, since: st.since, corps: corp.names }), corpRows)], time };
        tf.sync(owners(names, all), time, ids, [...corp.names].map(([id, name]) => ({ id, name }))); // `Owner is one of` takes Corp: <name>; in memory only, never stored
        redraw = () => view.render({ ...model, pass: tf.pass(model.rows, (j) => jobRow(j, time.now)) });
        return () => redraw();
      },
    };
  },
};

// ---- the page ----------------------------------------------------------------------------------------------------------------------
export function createBusinessPage(d: BusinessPageDeps): BusinessPage {
  const { host, store, doc, shell, events } = d;
  const loadPacks = d.packs ?? packsLoader(host.data);
  const tabs = new Map<string, BusinessTab>();
  let shown: string | null = null;
  let dead = false;
  let gen = 0;
  let timer: unknown = null;
  let tick: unknown = null;
  /** True once a read that started after the last `show` or `refresh` is drawn: until then the view's lines may be stale (a hidden owner's), so nothing exports. */
  let fresh = false;
  /** The filters of the tabs made so far (stopped with the page). */
  const filters: TabFilter[] = [];
  /** Set while the Export menu's copy runs: where `copy` hands its result. */
  let menuCopied: ((line: CopyLine) => void) | null = null;

  let stations: (StationsDialog & { refresh(): Promise<void> }) | null = null;
  let stationsOpening = false;
  let outbidHelp: HubHelp | null = null;
  const env: TabEnv = {
    host, store, doc, main: shell.main, ...(d.bookStop ? { bookStop: d.bookStop } : {}),
    async setOutbid(on) { const b = setOutbidBatch(on); await store.write(b.name, [...b.statements]); d.onOutbidChanged?.(); request(0); },
    openStations(opener) {
      if (dead || stations?.isOpen || stationsOpening) return;
      stationsOpening = true; // a second press before the dialog is built must not open another
      outbidHelp?.close(false);
      void openStationsDialog({
        doc, store, host, root: shell.root ?? shell.main, before: shell.announcer.region ?? null, packs: () => loadPacks().catch(() => null),
        onClose: () => {
          stations = null;
          // A re-read while the dialog was open may have taken the opener (the notice's Stations… goes once a station is added): a detached node takes no focus,
          // which would leave it on body, so the open tab hands it to the control it shows.
          opener?.focus?.();
          if (opener == null || (doc as any).activeElement !== opener) { const t = shown === null ? undefined : tabs.get(shown); t?.focusBack?.(); }
          request(0);
        },
        nudge: d.nudge ?? (async () => {}), ...(d.bookStop ? { bookStop: d.bookStop } : {}),
      }).then((dlg) => { stationsOpening = false; if (dead) dlg.close(); else stations = dlg; }, () => { stationsOpening = false; });
    },
    openHelp(anchor) {
      if (outbidHelp?.isOpen) { outbidHelp.close(false); return; }
      outbidHelp = openHubHelp(doc, { host: shell.root ?? shell.main, before: shell.announcer.region ?? null, anchor, link: () => anchor, onClose: () => { outbidHelp = null; }, label: S52.helpLabel, text: S52.help });
    },
    members: (v) => d.scope?.members(v) ?? null,
    corp: (v) => d.scope?.corp?.(v) ?? null,
    packs: () => loadPacks().catch(() => null),
    wantItems: d.wantContractItems ?? wantContractItemsDefault,
    ...(d.onDetails ? { onDetails: d.onDetails } : {}), ...(d.onSyncNow ? { onSyncNow: d.onSyncNow } : {}),
    async time() {
      const s = await host.settings.get();
      const basis: TimeBasis = s.timeBasis === 'utc' ? 'utc' : 'local';
      return { basis, now: host.clock.now(), timeZone: host.clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone };
    },
    announce: (t) => shell.announcer.polite(t),
    filter(view, tab, redraw) {
      const f = createTabFilter({
        doc, store, clock: host.clock, view, tab, root: () => shell.root ?? shell.main, before: () => shell.announcer.region ?? null, announce: (t) => shell.announcer.polite(t), isDead: () => dead,
        // a filter changed: the open tab, if it is this one, draws again from the lines it holds
        changed: () => { if (!dead && shown === TAB_OF[view]) redraw(); },
      });
      filters.push(f);
      return f;
    },
    copy(text, rows) {
      if (!fresh) return; // Ctrl+C before the first draw after a show or refresh: the lines on screen may hold an owner the host no longer lists
      const onCopied = menuCopied; // the table calls this inside copySelected, synchronously
      void writeClipboard(text).then((ok) => {
        if (dead) return;
        if (ok && onCopied) onCopied({ kind: 'copied', rows });
        else shell.announcer.polite(ok ? LIST_TEXT.copied(rows) : LIST_TEXT.copyFailed);
      });
    },
    copySelected(table, onCopied) {
      menuCopied = onCopied;
      try { table.copySelected(); } finally { menuCopied = null; }
    },
  };

  function request(wait = BUSINESS_DEBOUNCE_MS): void {
    if (shown === null || dead) return;
    if (timer !== null) host.clock.clearTimeout(timer);
    timer = host.clock.setTimeout(() => { timer = null; void run().catch(() => undefined); }, wait);
  }
  async function run(): Promise<void> {
    const id = shown;
    const tab = id === null ? undefined : tabs.get(id);
    if (!tab || dead) return;
    const mine = ++gen;
    try {
      const draw = await tab.read();
      if (mine !== gen || shown !== id || dead) return;
      draw();
      fresh = true;
    } finally {
      // a failed read (the host's list, the store) keeps the chain: the times move on and the next privacy re-read comes in a minute
      if (mine === gen && shown === id && !dead) armTick();
    }
  }
  function stopTick(): void { if (tick !== null) { host.clock.clearTimeout(tick); tick = null; } }
  /** One timer for the page: every minute the open tab is read and drawn again, so its relative times (`in 3 h`) stay true. */
  function armTick(): void {
    stopTick();
    if (shown === null || dead) return;
    tick = host.clock.setTimeout(() => { tick = null; request(0); }, RELATIVE_REDRAW_MS);
  }

  const off = events.on((e: EngineEvent) => {
    if (e.type === 'run-end' && e.job.kind === 'station_book') void stations?.refresh().catch(() => undefined); // the open Stations dialog shows the new book ages and states
    if (e.type !== 'run-end' || shown === null) return;
    // an ok run changes the rows; so does a failed run that deleted them (scope_missing: the Blueprints runner drops the rows) or kept part of them (incomplete: incomplete banner; the engine sends state 'error' with incomplete: true);
    // a failed station-book run wrote its stop (meta station_book_stop, e.g. bad_params), which turns the marks into dashes
    if (e.result !== 'ok' && !(e.result === 'failed' && (e.state === 'scope_missing' || e.incomplete === true || e.job.kind === 'station_book'))) return;
    if (tabs.get(shown)?.kinds.has(e.job.kind)) request();
  });

  // a changed time basis redraws the open tab at once (headers, <time> markers, foot)
  host.settings.onChanged((c) => { if (c.key === 'timeBasis') request(0); });

  function closeAllDialogs(): void { stations?.close(); outbidHelp?.close(false); for (const f of filters) while (f.closeDialog()) { /* every open dialog of the filter */ } }
  function hide(): void { closeAllDialogs(); if (shown !== null) tabs.get(shown)?.detach(); shown = null; gen++; stopTick(); if (timer !== null) { host.clock.clearTimeout(timer); timer = null; } }

  return {
    show(tab) {
      const make = TAB_FACTORIES[tab];
      if (!make) { hide(); return false; }
      if (dead) return true;
      if (shown !== null && shown !== tab) tabs.get(shown)?.detach(); // the panel of the tab that goes (the Contracts items panel is not inside .as-main)
      shown = tab;
      gen++; // a read started before this show draws nothing
      fresh = false;
      let t = tabs.get(tab);
      if (!t) tabs.set(tab, t = make(env));
      t.detach();
      request(0);
      return true;
    },
    hide,
    dataChanged() { gen++; fresh = false; request(); }, // a scope change lands here: until the new read is drawn nothing exports the old lines (a read in flight is dropped)
    refresh() { gen++; fresh = false; request(0); },
    exportView() { return shown === null || dead || !fresh ? null : (tabs.get(shown)?.exportView() ?? null); },
    isDialogOpen: () => stations?.isOpen === true || filters.some((f) => f.isBusy()),
    closeDialog: () => { if (stations?.isOpen) { stations.close(); return true; } return filters.some((f) => f.closeDialog()); },
    stop() { dead = true; shown = null; stations?.close(); outbidHelp?.close(false); stopTick(); off(); for (const f of filters) f.stop(); for (const t of tabs.values()) t.stop(); if (timer !== null) host.clock.clearTimeout(timer); },
  };
}
