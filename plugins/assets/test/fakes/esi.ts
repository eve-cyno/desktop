// Fake ESI broker. Implements EsiPort with the broker's rules so the sync engine can be tested against them:
// paging with consistent or inconsistent Last-Modified, partial failures, 304 / fromCache, the per-plugin rate share,
// structure 403/404, the error-limit pauses and per-call latency on the injected clock.
// A 304 revalidation answers the cached body with the cached X-Pages, as the broker does (eve-cyno-data esi/client.go entry.revalidated refreshes
// Expires, Last-Modified, Date, Cache-Control and ETag only): a list that grows past an unchanged full last page keeps the old count on those pages.
// Two defaults differ from that broker. A 304 keeps the cached Last-Modified (`lastModifiedOn304: 'refreshed'` gives the broker's: the 304's own),
// and every answer gets its own Expires, its time + cacheAgeMs (`expires: 'generation'` gives one Expires per list version, shared by its pages, as
// ESI is assumed to stamp it). The fake's generations follow mutate(), not ESI's cache time: two of them may be seconds apart.
// Business routes: wallet, wallet/journal ?page, wallet/transactions ?from_id, orders, industry/jobs ?include_completed and contracts ?page of
// a character, each with its scope and its own cache age (BUSINESS_CACHE_MS, option businessCacheMs). The world is set with business()/mutateBusiness(); the
// lists are served newest id first, paged at pageSize where ESI pages (journal, contracts); transactions come as one page of at most pageSize rows with an id
// below from_id (pages null), so a reader walks back with from_id; jobs without include_completed=true are the active ones only.
// Corporation routes: GET /characters/{id} (public), /characters/{id}/roles, /corporations/{cid}/assets ?page, divisions, orders ?page,
// industry/jobs ?page&include_completed, wallets, and the lookups corporation_asset_names/locations (`corporationId`). The world: account(..., { corporationId, roles })
// and corporation(cid, {...}). The local scope check is the same as for a character route (not_permitted "has not granted", no call logged). A call that passes it
// reaches ESI and is logged; ESI answers 403 when the character is not a member of the corporation or holds none of the roles the route needs (CORP_ROLES).
import type { Clock, EsiPort } from '../../src/ports.js';

export const SCOPE_ASSETS = 'esi-assets.read_assets.v1';
export const SCOPE_CORP_ASSETS = 'esi-assets.read_corporation_assets.v1';
export const SCOPE_STRUCTURES = 'esi-universe.read_structures.v1';
export const SCOPE_WALLET = 'esi-wallet.read_character_wallet.v1';
export const SCOPE_ORDERS = 'esi-markets.read_character_orders.v1';
export const SCOPE_JOBS = 'esi-industry.read_character_jobs.v1';
export const SCOPE_CONTRACTS = 'esi-contracts.read_character_contracts.v1';
export const SCOPE_CORP_ROLES = 'esi-characters.read_corporation_roles.v1';
export const SCOPE_CORP_DIVISIONS = 'esi-corporations.read_divisions.v1';
/** The optional per-character group `structure markets`. */
export const SCOPE_STRUCTURE_MARKETS = 'esi-markets.structure_markets.v1';
export const SCOPE_CORP_ORDERS = 'esi-markets.read_corporation_orders.v1';
export const SCOPE_CORP_JOBS = 'esi-industry.read_corporation_jobs.v1';
export const SCOPE_CORP_WALLETS = 'esi-wallet.read_corporation_wallets.v1';
export const SCOPE_BLUEPRINTS = 'esi-characters.read_blueprints.v1';
export const SCOPE_CORP_BLUEPRINTS = 'esi-corporations.read_blueprints.v1';

export interface EsiAssetRow {
  item_id: number; type_id: number; quantity: number; location_id: number; location_type: string; location_flag: string;
  is_singleton: boolean; is_blueprint_copy?: boolean;
}
// Business rows in the ESI shape (dates are ISO strings, ids are numbers).
export interface EsiJournalRow {
  id: number; date: string; ref_type: string; amount?: number; balance?: number; description: string; reason?: string;
  context_id?: number; context_id_type?: string; first_party_id?: number; second_party_id?: number; tax?: number; tax_receiver_id?: number;
}
export interface EsiTransactionRow {
  transaction_id: number; date: string; type_id: number; quantity: number; unit_price: number; client_id: number; location_id: number;
  is_buy: boolean; is_personal: boolean; journal_ref_id: number;
}
export interface EsiOrderRow {
  order_id: number; type_id: number; region_id: number; location_id: number; range: string; is_buy_order?: boolean; price: number;
  volume_total: number; volume_remain: number; issued: string; min_volume?: number; duration: number; escrow?: number; is_corporation: boolean;
  /** Corporation routes only. */
  issued_by?: number; wallet_division?: number;
}
export interface EsiJobRow {
  job_id: number; installer_id: number; facility_id: number; station_id?: number; activity_id: number; blueprint_id: number; blueprint_type_id: number;
  blueprint_location_id: number; output_location_id: number; runs: number; status: string; duration: number; start_date: string; end_date: string;
  pause_date?: string; completed_date?: string; completed_character_id?: number; cost?: number; licensed_runs?: number; probability?: number;
  product_type_id?: number; successful_runs?: number;
}
/** A row of GET /characters/{id}/blueprints and /corporations/{cid}/blueprints: `quantity` -1 original, -2 copy, n > 0 a stack of n originals; `runs` -1 for an original. */
export interface EsiBlueprintRow {
  item_id: number; type_id: number; location_id: number; location_flag: string; quantity: number; material_efficiency: number; time_efficiency: number; runs: number;
}
export interface EsiContractRow {
  contract_id: number; issuer_id: number; issuer_corporation_id: number; assignee_id: number; acceptor_id: number; for_corporation: boolean;
  availability: string; status: string; type: string; date_issued: string; date_expired: string; date_accepted?: string; date_completed?: string;
  price?: number; reward?: number; collateral?: number; buyout?: number; volume?: number; title?: string;
  start_location_id?: number; end_location_id?: number; days_to_complete?: number;
}
/** A row of GET /characters/{id}/orders/history: an order row plus its final state. */
export interface EsiOrderHistory extends EsiOrderRow { state: string }
/** A row of GET /characters/{id}/contracts/{cid}/items. `raw_quantity` -2 is a blueprint copy. */
export interface EsiContractItem { record_id: number; type_id: number; quantity: number; is_included: boolean; is_singleton?: boolean; raw_quantity?: number }
/** GET /corporations/{cid}/divisions: a division without a name has none in the answer. */
export interface EsiDivisions { hangar: { division: number; name?: string }[]; wallet: { division: number; name?: string }[] }
/** A row of GET /corporations/{cid}/wallets. */
export interface EsiWalletDivision { division: number; balance: number }
/** What a corporation holds on the fake: its public name, assets, the names of its assets, divisions, wallets, orders and jobs. */
export interface CorporationSpec {
  name?: string; assets?: EsiAssetRow[]; names?: Record<number, string>; divisions?: EsiDivisions; wallets?: EsiWalletDivision[]; orders?: EsiOrderRow[]; jobs?: EsiJobRow[]; blueprints?: EsiBlueprintRow[];
}
export interface BusinessData {
  wallet?: number; journal?: EsiJournalRow[]; transactions?: EsiTransactionRow[]; orders?: EsiOrderRow[]; jobs?: EsiJobRow[]; contracts?: EsiContractRow[]; blueprints?: EsiBlueprintRow[];
}
export type CorpKind = 'assets' | 'divisions' | 'orders' | 'jobs' | 'wallets' | 'blueprints';
/** The cache age ESI gives each corporation route (its timers), in ms; the public character answer is cached a day. */
export const CORP_CACHE_MS: Record<CorpKind | 'public' | 'roles', number> = {
  public: 86_400_000, roles: 3_600_000, assets: 3_600_000, divisions: 3_600_000, orders: 1_200_000, jobs: 300_000, wallets: 300_000, blueprints: 3_600_000,
};
const CORP_SCOPE: Record<CorpKind, string> = { assets: SCOPE_CORP_ASSETS, divisions: SCOPE_CORP_DIVISIONS, orders: SCOPE_CORP_ORDERS, jobs: SCOPE_CORP_JOBS, wallets: SCOPE_CORP_WALLETS, blueprints: SCOPE_CORP_BLUEPRINTS };
/** Any one of these roles lets a character read the route (several roles for one route are "any one"). */
export const CORP_ROLES: Record<CorpKind, string[]> = {
  assets: ['Director'], divisions: ['Director'], orders: ['Accountant', 'Trader'], jobs: ['Factory_Manager'], wallets: ['Accountant', 'Junior_Accountant'], blueprints: ['Director'],
};
/** A Director reads every corporation route; otherwise any one of the route's roles is enough. */
const rolesAllow = (roles: readonly string[], what: CorpKind): boolean => roles.includes('Director') || CORP_ROLES[what].some((r) => roles.includes(r));
const CORP_QUERY: Record<CorpKind, string[]> = { assets: ['page'], divisions: [], orders: ['page'], jobs: ['page', 'include_completed'], wallets: [], blueprints: ['page'] };
export type BizKind = 'wallet' | 'journal' | 'transactions' | 'orders' | 'jobs' | 'contracts' | 'blueprints';
/** A deep copy of a JSON body: the cache keeps its own, so a later mutate()/mutateBusiness() never changes a cached answer. */
const copy = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);

/** The cache age ESI gives each business route (its timers), in ms. */
export const BUSINESS_CACHE_MS: Record<BizKind, number> = { wallet: 120_000, journal: 3_600_000, transactions: 3_600_000, orders: 1_200_000, jobs: 300_000, contracts: 300_000, blueprints: 3_600_000 };
const BIZ_PATH: Record<string, BizKind> = { wallet: 'wallet', 'wallet/journal': 'journal', 'wallet/transactions': 'transactions', orders: 'orders', 'industry/jobs': 'jobs', 'contracts': 'contracts', blueprints: 'blueprints' };
const BIZ_SCOPE: Record<BizKind, string> = { wallet: SCOPE_WALLET, journal: SCOPE_WALLET, transactions: SCOPE_WALLET, orders: SCOPE_ORDERS, jobs: SCOPE_JOBS, contracts: SCOPE_CONTRACTS, blueprints: SCOPE_BLUEPRINTS };
const BIZ_QUERY: Record<BizKind, string[]> = { wallet: [], journal: ['page'], transactions: ['from_id'], orders: [], jobs: ['include_completed'], contracts: ['page'], blueprints: ['page'] };
const BIZ_ID_KEY: Record<'journal' | 'transactions' | 'contracts', string> = { journal: 'id', transactions: 'transaction_id', contracts: 'contract_id' };

export type EsiCode = 'not_permitted' | 'bad_params' | 'not_found' | 'unavailable' | 'timeout' | 'rate_limited' | 'internal';
export type EsiError = Error & { code: EsiCode };
export type LookupKind = 'character_asset_names' | 'character_asset_locations' | 'corporation_asset_names' | 'corporation_asset_locations' | 'universe_names';
type Query = Record<string, string | number | boolean>;
type GetParams = { characterId: number; path: string; query?: Query };
type GetResult = { status: number; body: unknown; pages: number | null; lastModified: number | null; etag: string | null; expiresAt: number | null; fromCache: boolean };
type LookupParams = { kind: LookupKind; characterId: number; corporationId?: number; ids: number[] };

export interface FakeEsiOptions {
  pageSize?: number;
  latencyMs?: number;
  /** A structure 403 stays out of the 30-in-60 s error budget (it has its own 20-in-60 s window). */
  h3?: boolean;
  /** Cache age in ms; null switches Expires off (expiresAt null, no cache hits, revalidation by ETag only). */
  cacheAgeMs?: number | null;
  /** The Last-Modified of a 304: 'cached' (default) keeps the cached answer's, 'refreshed' gives the list's current one (the broker's way). */
  lastModifiedOn304?: 'cached' | 'refreshed';
  /**
   * The Expires of an asset page: 'request' (default) the answer's time + cacheAgeMs; 'generation' one per list version: set by the first answer
   * after a mutate() or after the last one passed, and shared by every page answered until it passes.
   */
  expires?: 'request' | 'generation';
  /** Cache age per business route (default BUSINESS_CACHE_MS); cacheAgeMs null still switches Expires off. */
  businessCacheMs?: Partial<Record<BizKind, number>>;
  /** GET /characters/{id}/orders/history ?page: the rows per character id (scope read_character_orders), paged at `orderHistoryPage`. */
  orderHistory?: Record<number, EsiOrderHistory[]>;
  /** Rows per page of the order history (default 50). */
  orderHistoryPage?: number;
  /** GET /characters/{id}/contracts/{cid}/items: the items per contract id, or `{ status }` to force that status. A contract not listed answers 404. */
  contractItems?: Record<number, EsiContractItem[] | { status: number }>;
  /**
   * The broker's public region-book query table (GET /markets/{region_id}/orders, `type_id` required, `page` 1-100000, `order_type` only as the broker's fixed `all`, no token). The plugin itself never sends `order_type`.
   * Default false = a host without the broker change: the route is not allow-listed and answers `bad_params`.
   */
  regionBooks?: boolean;
  /** Orders per page of a region book (default 1000, ESI's page size). */
  bookPageSize?: number;
}
/** One order of a region book (ESI /markets/{region_id}/orders). */
export interface EsiBookOrder {
  order_id: number; type_id: number; location_id: number; price: number; is_buy_order: boolean; volume_remain: number; volume_total: number;
  range: string; issued: string; duration: number; min_volume: number; system_id?: number;
}
/** The broker's own answers (eve-cyno-data esi/client.go) as far as the fake models them: the options for runs with both models. */
export const BROKER_MODEL: FakeEsiOptions = { lastModifiedOn304: 'refreshed', expires: 'generation' };
export interface AccountSpec {
  scopes: string[]; token?: 'ok' | 'dead'; assets?: EsiAssetRow[]; lastModified?: number; business?: BusinessData;
  /** The corporation the character belongs to (the public answer and the membership check of the corporation routes), its roles, and the public `name` and `birthday`. */
  corporationId?: number; roles?: string[]; name?: string; birthday?: string;
}
export type FaultMatch = { path: RegExp; page?: number; nth?: number; times?: number };
export type FaultAction = { status: number } | { reject: EsiCode; message?: string } | { delayMs: number };
export interface RequestRecord { at: number; kind: 'get' | 'lookup'; characterId: number; path: string; query: Query | undefined; status: number }
export interface PauseRecord { at: number; until: number; reason: 'error_budget' | 'structure_deny' }

interface Account {
  scopes: Set<string>; token: 'ok' | 'dead'; assets: EsiAssetRow[]; lastModified: number; skew: Map<number, number>; names: Map<number, string>;
  /** `expires: 'generation'`: the Expires of the current list version, null until its first answer. */
  genExpires: number | null;
  biz: Required<BusinessData>; bizLm: Map<BizKind, number>;
  corporationId: number | null; roles: string[]; name: string; birthday: string;
}
interface Corporation {
  name: string; assets: EsiAssetRow[]; names: Map<number, string>; divisions: EsiDivisions; wallets: EsiWalletDivision[]; orders: EsiOrderRow[]; jobs: EsiJobRow[]; blueprints: EsiBlueprintRow[]; lastModified: number;
}
interface CacheEntry { etag: string; body: unknown; pages: number | null; lastModified: number | null; expiresAt: number | null }
interface FaultRule { m: FaultMatch; a: FaultAction; seen: number; applied: number }
type Route = { kind: 'assets'; id: number } | { kind: 'structure'; sid: number } | { kind: 'prices' } | { kind: 'rbook'; region: number; typeId: number } | { kind: 'sbook'; sid: number } | { kind: 'biz'; what: BizKind; id: number }
  | { kind: 'ohist'; id: number } | { kind: 'citems'; id: number; cid: number }
  | { kind: 'cpublic'; id: number } | { kind: 'roles'; id: number } | { kind: 'corp'; what: CorpKind; cid: number };
type Built = { status: number; body: unknown; pages: number | null; lastModified: number | null; etag: string | null };

const INFLIGHT_MAX = 4;
const BURST = 20;
const WINDOW_MS = 60_000;
const PAUSE_MS = 60_000;
const ERROR_BUDGET = 30;
/** The broker's StructureDenyBudget (cynod budget.go), pinned by structure-deny-pin.test.ts. */
export const STRUCTURE_DENY_BUDGET = 20;
const LOOKUP_KINDS: Record<LookupKind, { scope: string | null; public: boolean }> = {
  character_asset_names: { scope: SCOPE_ASSETS, public: false },
  character_asset_locations: { scope: SCOPE_ASSETS, public: false },
  corporation_asset_names: { scope: SCOPE_CORP_ASSETS, public: false },
  corporation_asset_locations: { scope: SCOPE_CORP_ASSETS, public: false },
  universe_names: { scope: null, public: true },
};

const fail = (code: EsiCode, message: string): never => { throw Object.assign(new Error(message), { code }) as EsiError; };
const hash = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `"${h.toString(16).padStart(8, '0')}"`;
};

export class FakeEsi implements EsiPort {
  /** Real ESI requests (cache hits excluded; a 304 revalidation is one, with status 304). Rejections never reach ESI and are not listed. */
  readonly requests: RequestRecord[] = [];
  cacheHits = 0;
  revalidations = 0;
  maxInFlight = 0;
  readonly pauses: PauseRecord[] = [];
  /** Mutable: a test may switch Expires off or change the age between calls. */
  cacheAgeMs: number | null;
  private readonly pageSize: number;
  private readonly latencyMs: number;
  private readonly h3: boolean;
  private readonly lmOn304: 'cached' | 'refreshed';
  private readonly expiresMode: 'request' | 'generation';
  private readonly bizCacheMs: Record<BizKind, number>;
  private readonly orderHistory: Record<number, EsiOrderHistory[]>;
  private readonly orderHistoryPage: number;
  private readonly contractItems: Record<number, EsiContractItem[] | { status: number }>;
  private readonly regionBooks: boolean;
  private readonly bookPageSize: number;
  private readonly books = new Map<string, EsiBookOrder[]>();
  private readonly structureBooks = new Map<number, { orders: EsiBookOrder[]; access: ReadonlySet<number> }>();
  private inFlight = 0;
  private pausedUntil = 0;
  private readonly accounts = new Map<number, Account>();
  private readonly structures = new Map<number, { name: string; access: 'ok' | 'forbidden' }>();
  private priceBook: unknown[] = [];
  private readonly universeNames = new Map<number, { name: string; category: string }>();
  private readonly cache = new Map<string, CacheEntry>();
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly nonOk: number[] = [];
  private readonly structureDeny: number[] = [];
  private faults: FaultRule[] = [];
  private readonly corporations = new Map<number, Corporation>();
  /**
   * The plugin-level grant, as the broker checks it before the token: null (default) = no check; a function = the scopes the plugin holds now (the permissions
   * fake wires it in fakeHost). A scope outside it is `not_permitted` "the plugin's manifest does not list <scope>", before anything is logged.
   */
  pluginScopes: (() => ReadonlySet<string>) | null = null;

  constructor(private readonly clock: Clock, opts: FakeEsiOptions = {}) {
    this.pageSize = opts.pageSize ?? 1000;
    this.latencyMs = opts.latencyMs ?? 200;
    this.h3 = opts.h3 ?? true;
    this.cacheAgeMs = opts.cacheAgeMs === undefined ? 3_600_000 : opts.cacheAgeMs;
    this.lmOn304 = opts.lastModifiedOn304 ?? 'cached';
    this.expiresMode = opts.expires ?? 'request';
    this.bizCacheMs = { ...BUSINESS_CACHE_MS, ...opts.businessCacheMs };
    this.orderHistory = copy(opts.orderHistory ?? {});
    this.orderHistoryPage = opts.orderHistoryPage ?? 50;
    this.contractItems = copy(opts.contractItems ?? {});
    this.regionBooks = opts.regionBooks ?? false;
    this.bookPageSize = opts.bookPageSize ?? 1000;
  }

  // ---- world
  account(charId: number, spec: AccountSpec): void {
    this.accounts.set(charId, {
      scopes: new Set(spec.scopes), token: spec.token ?? 'ok', assets: spec.assets ? [...spec.assets] : [],
      lastModified: spec.lastModified ?? this.clock.now(), skew: new Map(), names: new Map(), genExpires: null,
      biz: { wallet: 0, journal: [], transactions: [], orders: [], jobs: [], contracts: [], blueprints: [] }, bizLm: new Map(),
      corporationId: spec.corporationId ?? 1_000_125 /* every character has a corporation (the NPC one by default), as on ESI */, roles: [...(spec.roles ?? [])], name: spec.name ?? `Test Pilot ${charId}`, birthday: spec.birthday ?? '2019-01-01T00:00:00Z',
    });
    if (spec.business) this.business(charId, spec.business);
  }
  /** A corporation's data. Replaces the corporation of that id. */
  corporation(cid: number, spec: CorporationSpec = {}): void {
    this.corporations.set(cid, {
      name: spec.name ?? `Testcorp ${cid}`, assets: copy(spec.assets ?? []), names: new Map(Object.entries(spec.names ?? {}).map(([k, v]) => [Number(k), v])),
      divisions: copy(spec.divisions ?? { hangar: [], wallet: [] }), wallets: copy(spec.wallets ?? []), orders: copy(spec.orders ?? []), jobs: copy(spec.jobs ?? []), blueprints: copy(spec.blueprints ?? []),
      lastModified: this.clock.now(),
    });
  }
  /** Changes a corporation's lists in place and bumps its Last-Modified (to at least 1 s later). */
  mutateCorporation(cid: number, fn: (c: Corporation) => void): void {
    const c = this.mustCorporation(cid);
    fn(c);
    c.lastModified = Math.max(this.clock.now(), c.lastModified + 1000);
  }
  /** A character's roles change (a promotion, a demotion); the next real call sees them. */
  setRoles(charId: number, roles: string[]): void { this.mustAccount(charId).roles = [...roles]; }
  /** The token's scopes change (the user turned a group off and re-authorised); the next real call sees them. */
  setScopes(charId: number, scopes: string[]): void { this.mustAccount(charId).scopes = new Set(scopes); }
  /** The character moves to another corporation (or none). */
  setCorporation(charId: number, corporationId: number | null): void { this.mustAccount(charId).corporationId = corporationId; }
  /** Replaces the business data of the kinds given and bumps their Last-Modified (to at least 1 s later). */
  business(charId: number, data: BusinessData): void {
    const a = this.mustAccount(charId);
    for (const k of Object.keys(data) as BizKind[]) {
      (a.biz as Record<BizKind, unknown>)[k] = data[k] === undefined ? a.biz[k] : JSON.parse(JSON.stringify(data[k]));
      this.touchBiz(a, k);
    }
  }
  /** Changes one business list in place (a new row, a status change) and bumps its Last-Modified. */
  mutateBusiness<K extends Exclude<BizKind, 'wallet'>>(charId: number, kind: K, fn: (rows: Required<BusinessData>[K]) => void): void {
    const a = this.mustAccount(charId);
    fn(a.biz[kind]);
    this.touchBiz(a, kind);
  }
  private touchBiz(a: Account, k: BizKind): void { a.bizLm.set(k, Math.max(this.clock.now(), (a.bizLm.get(k) ?? a.lastModified) + 1000)); }
  /** Changes the list in place and bumps lastModified (to at least 1 s later, like a header with second resolution); starts a new generation. */
  mutate(charId: number, fn: (assets: EsiAssetRow[]) => void): void {
    const a = this.mustAccount(charId);
    fn(a.assets);
    a.lastModified = Math.max(this.clock.now(), a.lastModified + 1000);
    a.genExpires = null;
  }
  /** Makes one page answer another Last-Modified without touching the list. */
  skewLastModified(charId: number, page: number, lastModified: number): void { this.mustAccount(charId).skew.set(page, lastModified); }
  names(charId: number, names: Record<number, string>): void {
    for (const [id, n] of Object.entries(names)) this.mustAccount(charId).names.set(Number(id), n);
  }
  structure(sid: number, s: { name: string; access: 'ok' | 'forbidden' }): void { this.structures.set(sid, s); }
  prices(book: unknown[]): void { this.priceBook = book; }
  /** The orders of one (region, type) book. A (region, type) never set answers 404 (ESI: the type is not traded there). Replaces the held book. */
  regionBook(region: number, typeId: number, orders: EsiBookOrder[]): void { this.books.set(`${region}:${typeId}`, copy(orders)); }
  /**
   * The orders of one structure market (GET /markets/structures/{id}, scope `structure_markets`, `page` only, paged at `bookPageSize`). `access` = the characters
   * that may dock there: any other answers 403 (ESI: no docking or market access). A structure never set answers 404. Needs `regionBooks` (the host with the broker change).
   */
  structureBook(sid: number, orders: EsiBookOrder[], access: readonly number[]): void { this.structureBooks.set(sid, { orders: copy(orders), access: new Set(access) }); }
  universe(id: number, name: string, category: string): void { this.universeNames.set(id, { name, category }); }
  fault(m: FaultMatch, a: FaultAction): void { this.faults.push({ m, a, seen: 0, applied: 0 }); }
  clearFaults(): void { this.faults = []; }

  // ---- records
  /** Non-2xx real answers (statuses >= 400) in the window (t - 60 s, t]; a structure 403 is excluded when h3. */
  nonOk60s(t: number): number { return this.nonOk.filter((x) => x > t - WINDOW_MS && x <= t).length; }
  isPaused(): boolean { return this.clock.now() < this.pausedUntil; }

  // ---- EsiPort
  async get(p: GetParams): Promise<GetResult> {
    this.enter();
    try { return await this.doGet(p); } finally { this.inFlight--; }
  }
  async lookup(p: LookupParams): Promise<{ status: number; body: unknown }> {
    this.enter();
    try { return await this.doLookup(p); } finally { this.inFlight--; }
  }

  private enter(): void {
    if (this.inFlight >= INFLIGHT_MAX) throw new Error('inflight>4');
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
  }
  private mustAccount(id: number): Account {
    const a = this.accounts.get(id);
    if (!a) return fail('not_found', `character ${id} is unknown`);
    return a;
  }
  private mustCorporation(id: number): Corporation {
    const c = this.corporations.get(id);
    if (!c) return fail('not_found', `corporation ${id} is unknown`);
    return c;
  }
  private checkCharacter(id: number, scope: string | null): void {
    const a = this.mustAccount(id);
    if (scope && this.pluginScopes && !this.pluginScopes().has(scope)) fail('not_permitted', `the plugin's manifest does not list ${scope}`);
    // cynod broker.go: the manifest list, then the access token, then the character's own scopes: a dead token reads `unavailable` whatever the scope.
    if (a.token === 'dead') fail('unavailable', 're-authorization needed');
    if (scope && !a.scopes.has(scope)) fail('not_permitted', `character ${id} has not granted ${scope}; re-authorise it`);
  }
  /** Spends one credit of the share (also for a cache hit: the host spends it before the call), then refuses while paused. */
  private admit(key: string): void {
    const now = this.clock.now();
    const b = this.buckets.get(key) ?? { tokens: BURST, at: now };
    b.tokens = Math.min(BURST, b.tokens + (now - b.at) / 1000);
    b.at = now;
    this.buckets.set(key, b);
    if (b.tokens < 1) fail('rate_limited', 'plugin rate share exhausted');
    b.tokens -= 1;
    if (now < this.pausedUntil) fail('rate_limited', 'plugin paused after too many ESI errors');
  }
  private sleep(ms: number): Promise<void> {
    return ms > 0 ? new Promise((r) => { this.clock.setTimeout(() => r(), ms); }) : Promise.resolve();
  }
  /** The first fault rule matching a real request, advancing its counters. */
  private pickFault(path: string, page: number | undefined): FaultAction | null {
    for (const f of this.faults) {
      if (!f.m.path.test(path)) continue;
      if (f.m.page !== undefined && f.m.page !== page) continue;
      f.seen++;
      if (f.seen < (f.m.nth ?? 1) || f.applied >= (f.m.times ?? Infinity)) continue;
      f.applied++;
      return f.a;
    }
    return null;
  }
  private record(r: RequestRecord): void {
    this.requests.push(r);
    const now = r.at;
    if (r.status < 400) return;
    if (this.h3 && r.status === 403 && /^\/(universe\/structures|markets\/structures)\//.test(r.path)) { // the structure market joins the structure deny budget
      this.structureDeny.push(now);
      if (this.structureDeny.filter((x) => x > now - WINDOW_MS).length >= STRUCTURE_DENY_BUDGET) this.pause(now, 'structure_deny');
    } else {
      this.nonOk.push(now);
      if (this.nonOk60s(now) >= ERROR_BUDGET) this.pause(now, 'error_budget');
    }
  }
  private pause(now: number, reason: PauseRecord['reason']): void {
    if (now < this.pausedUntil) return;
    this.pausedUntil = now + PAUSE_MS;
    this.pauses.push({ at: now, until: this.pausedUntil, reason });
  }

  private resolve(p: GetParams): { route: Route; page: number | undefined } {
    const q = p.query ?? {};
    const keys = Object.keys(q);
    if (keys.length > 4) fail('bad_params', 'query holds at most 4 keys');
    for (const k of keys) if (typeof q[k] !== 'number' && typeof q[k] !== 'boolean') fail('bad_params', `query ${k} must be a number or a boolean`);
    // The broker's path rule (cynod broker.go, Broker.get): no trailing slash; ESI's documented `/characters/{id}/assets/` is refused.
    if (p.path.endsWith('/')) fail('bad_params', `invalid ESI path ${JSON.stringify(p.path)}: trailing slash`);
    let route: Route | null = null;
    const m = /^\/characters\/(\d+)\/assets$/.exec(p.path);
    if (m) {
      route = { kind: 'assets', id: Number(m[1]) };
      if (route.id !== p.characterId) fail('bad_params', 'path character is not the calling character');
    } else if ((/^\/characters\/(\d+)\/(wallet|wallet\/journal|wallet\/transactions|orders|industry\/jobs|contracts|blueprints)$/.exec(p.path))) {
      const b = /^\/characters\/(\d+)\/(.+)$/.exec(p.path)!;
      route = { kind: 'biz', what: BIZ_PATH[b[2]!]!, id: Number(b[1]) };
      if (route.id !== p.characterId) fail('bad_params', 'path character is not the calling character');
    } else if ((/^\/characters\/(\d+)\/orders\/history$/.exec(p.path))) {
      route = { kind: 'ohist', id: Number(/(\d+)/.exec(p.path)![1]) };
      if (route.id !== p.characterId) fail('bad_params', 'path character is not the calling character');
    } else if ((/^\/characters\/(\d+)\/contracts\/(\d+)\/items$/.exec(p.path))) {
      const c = /^\/characters\/(\d+)\/contracts\/(\d+)\/items$/.exec(p.path)!;
      route = { kind: 'citems', id: Number(c[1]), cid: Number(c[2]) };
      if (route.id !== p.characterId) fail('bad_params', 'path character is not the calling character');
    } else if ((/^\/characters\/(\d+)\/roles$/.exec(p.path))) {
      route = { kind: 'roles', id: Number(/(\d+)/.exec(p.path)![1]) };
      if (route.id !== p.characterId) fail('bad_params', 'path character is not the calling character');
    } else if ((/^\/characters\/(\d+)$/.exec(p.path))) {
      route = { kind: 'cpublic', id: Number(/(\d+)/.exec(p.path)![1]) };
    } else if ((/^\/corporations\/(\d+)\/(assets|divisions|orders|industry\/jobs|wallets|blueprints)$/.exec(p.path))) {
      const c = /^\/corporations\/(\d+)\/(.+)$/.exec(p.path)!;
      route = { kind: 'corp', what: c[2] === 'industry/jobs' ? 'jobs' : c[2] as CorpKind, cid: Number(c[1]) };
    } else if ((/^\/universe\/structures\/(\d+)$/.exec(p.path))) {
      route = { kind: 'structure', sid: Number(/(\d+)/.exec(p.path)![1]) };
    } else if (p.path === '/markets/prices') route = { kind: 'prices' };
    else if (this.regionBooks && (/^\/markets\/(\d+)\/orders$/.exec(p.path))) {
      // The broker's public template: `type_id` is required and a whole number; `order_type` is the broker's fixed `all` (ESI accepts it), nothing else.
      const t = q.type_id;
      if (q.order_type !== undefined && q.order_type !== 'all') fail('bad_params', 'order_type must be all');
      if (typeof t !== 'number' || !Number.isInteger(t) || t < 1) fail('bad_params', 'type_id is required and must be a positive integer');
      route = { kind: 'rbook', region: Number(/(\d+)/.exec(p.path)![1]), typeId: t as number };
    }
    else if (this.regionBooks && (/^\/markets\/structures\/(\d+)$/.exec(p.path))) route = { kind: 'sbook', sid: Number(/(\d+)$/.exec(p.path)![1]) };
    if (!route) return fail('bad_params', `${p.path} is not an allow-listed route`);
    const allowed = route.kind === 'rbook' ? ['type_id', 'page', 'order_type'] : route.kind === 'sbook' ? ['page'] : route.kind === 'assets' || route.kind === 'ohist' ? ['page'] : route.kind === 'biz' ? BIZ_QUERY[route.what] : route.kind === 'corp' ? CORP_QUERY[route.what] : [];
    for (const k of keys) if (!allowed.includes(k)) fail('bad_params', `query key ${k} is not allowed on ${p.path}`);
    let page: number | undefined;
    if ((route.kind === 'assets' || route.kind === 'rbook' || route.kind === 'sbook' || route.kind === 'biz' || route.kind === 'ohist' || route.kind === 'corp') && q.page !== undefined) {
      if (typeof q.page !== 'number' || !Number.isInteger(q.page) || q.page < 1) fail('bad_params', 'page must be a positive integer');
      page = q.page as number;
    }
    if (q.from_id !== undefined && (typeof q.from_id !== 'number' || !Number.isInteger(q.from_id) || q.from_id < 1)) fail('bad_params', 'from_id must be a positive integer');
    if (q.include_completed !== undefined && typeof q.include_completed !== 'boolean') fail('bad_params', 'include_completed must be a boolean');
    return { route, page };
  }

  private buildBiz(what: BizKind, charId: number, page: number | undefined, query: Query): Built {
    const a = this.mustAccount(charId);
    const lastModified = a.bizLm.get(what) ?? a.lastModified;
    const ok = (body: unknown, pages: number | null): Built => ({ status: 200, body, pages, lastModified, etag: hash(JSON.stringify(body)) });
    if (what === 'wallet') return ok(a.biz.wallet, null);
    if (what === 'orders') return ok(a.biz.orders, null);
    if (what === 'jobs') return ok(query.include_completed === true ? a.biz.jobs : a.biz.jobs.filter((j) => j.status === 'active' || j.status === 'paused' || j.status === 'ready'), null);
    if (what === 'blueprints') {
      const pages = Math.max(1, Math.ceil(a.biz.blueprints.length / this.pageSize));
      const n = page ?? 1;
      if (n > pages) return { status: 404, body: { error: 'Requested page does not exist!' }, pages, lastModified: null, etag: null };
      return ok(a.biz.blueprints.slice((n - 1) * this.pageSize, n * this.pageSize), pages);
    }
    const key = BIZ_ID_KEY[what as 'journal' | 'transactions' | 'contracts'];
    const sorted = [...(a.biz[what as 'journal' | 'transactions' | 'contracts'] as unknown as Record<string, number>[])].sort((x, y) => y[key]! - x[key]!);
    if (what === 'transactions') {
      const from = typeof query.from_id === 'number' ? query.from_id : Infinity;
      return ok(sorted.filter((r) => r[key]! < from).slice(0, this.pageSize), null);
    }
    const pages = Math.max(1, Math.ceil(sorted.length / this.pageSize));
    const n = page ?? 1;
    if (n > pages) return { status: 404, body: { error: 'Requested page does not exist!' }, pages, lastModified: null, etag: null };
    return ok(sorted.slice((n - 1) * this.pageSize, n * this.pageSize), pages);
  }

  private buildOrderHistory(charId: number, page: number | undefined): Built {
    const a = this.mustAccount(charId);
    const rows = this.orderHistory[charId] ?? [];
    const pages = Math.max(1, Math.ceil(rows.length / this.orderHistoryPage));
    const n = page ?? 1;
    if (n > pages) return { status: 404, body: { error: 'Requested page does not exist!' }, pages, lastModified: null, etag: null };
    const body = rows.slice((n - 1) * this.orderHistoryPage, n * this.orderHistoryPage);
    return { status: 200, body, pages, lastModified: a.bizLm.get('orders') ?? a.lastModified, etag: hash(JSON.stringify(body)) };
  }
  private buildContractItems(charId: number, cid: number): Built {
    const a = this.mustAccount(charId);
    const v = this.contractItems[cid];
    if (v === undefined) return { status: 404, body: { error: 'Contract not found' }, pages: null, lastModified: null, etag: null };
    if (!Array.isArray(v)) return { status: v.status, body: { error: `forced ${v.status}` }, pages: null, lastModified: null, etag: null };
    return { status: 200, body: v, pages: null, lastModified: a.bizLm.get('contracts') ?? a.lastModified, etag: hash(JSON.stringify(v)) };
  }

  /** ESI's answer to a corporation route: 403 when the character is no member of the corporation or holds none of the roles, else the rows (paged where ESI pages). */
  private buildCorp(what: CorpKind, cid: number, charId: number, page: number | undefined, query: Query): Built {
    const a = this.mustAccount(charId);
    const none = (status: number, error: string): Built => ({ status, body: { error }, pages: null, lastModified: null, etag: null });
    const corp = this.corporations.get(cid);
    if (a.corporationId !== cid || !rolesAllow(a.roles, what)) return none(403, 'Character does not have required role(s)');
    if (!corp) return none(404, 'Corporation not found');
    const ok = (body: unknown, pages: number | null): Built => ({ status: 200, body, pages, lastModified: corp.lastModified, etag: hash(JSON.stringify(body)) });
    if (what === 'divisions') return ok(corp.divisions, null);
    if (what === 'wallets') return ok(corp.wallets, null);
    const rows = what === 'assets' ? corp.assets : what === 'orders' ? corp.orders : what === 'blueprints' ? corp.blueprints
      : query.include_completed === true ? corp.jobs : corp.jobs.filter((j) => j.status === 'active' || j.status === 'paused' || j.status === 'ready');
    const pages = Math.max(1, Math.ceil(rows.length / this.pageSize));
    const n = page ?? 1;
    if (n > pages) return { status: 404, body: { error: 'Requested page does not exist!' }, pages, lastModified: null, etag: null };
    return ok(rows.slice((n - 1) * this.pageSize, n * this.pageSize), pages);
  }

  private build(route: Route, charId: number, page: number | undefined, query: Query = {}): Built {
    if (route.kind === 'cpublic') {
      const t = this.accounts.get(route.id);
      if (!t || t.corporationId === null) return { status: 404, body: { error: 'Character not found' }, pages: null, lastModified: null, etag: null };
      const body = { name: t.name, corporation_id: t.corporationId, birthday: t.birthday };
      return { status: 200, body, pages: null, lastModified: this.clock.now(), etag: hash(JSON.stringify(body)) };
    }
    if (route.kind === 'roles') {
      const a = this.mustAccount(charId);
      const body = { roles: [...a.roles], roles_at_hq: [], roles_at_base: [], roles_at_other: [] };
      return { status: 200, body, pages: null, lastModified: a.lastModified, etag: hash(JSON.stringify(body)) };
    }
    if (route.kind === 'corp') return this.buildCorp(route.what, route.cid, charId, page, query);
    if (route.kind === 'rbook') {
      const all = this.books.get(`${route.region}:${route.typeId}`);
      if (!all) return { status: 404, body: { error: 'Type not found' }, pages: null, lastModified: null, etag: null };
      const pages = Math.max(1, Math.ceil(all.length / this.bookPageSize));
      const n = page ?? 1;
      if (n > pages) return { status: 404, body: { error: 'Requested page does not exist!' }, pages, lastModified: null, etag: null };
      const body = all.slice((n - 1) * this.bookPageSize, n * this.bookPageSize);
      return { status: 200, body, pages, lastModified: this.clock.now(), etag: hash(JSON.stringify(body)) };
    }
    if (route.kind === 'sbook') {
      const sb = this.structureBooks.get(route.sid);
      if (!sb) return { status: 404, body: { error: 'Structure not found' }, pages: null, lastModified: null, etag: null };
      if (!sb.access.has(charId)) return { status: 403, body: { error: 'Forbidden' }, pages: null, lastModified: null, etag: null };
      const pages = Math.max(1, Math.ceil(sb.orders.length / this.bookPageSize));
      const n = page ?? 1;
      if (n > pages) return { status: 404, body: { error: 'Requested page does not exist!' }, pages, lastModified: null, etag: null };
      const body = sb.orders.slice((n - 1) * this.bookPageSize, n * this.bookPageSize);
      return { status: 200, body, pages, lastModified: this.clock.now(), etag: hash(JSON.stringify(body)) };
    }
    if (route.kind === 'prices') return { status: 200, body: this.priceBook, pages: null, lastModified: this.clock.now(), etag: hash(JSON.stringify(this.priceBook)) };
    if (route.kind === 'structure') {
      const s = this.structures.get(route.sid);
      if (!s) return { status: 404, body: { error: 'Structure not found' }, pages: null, lastModified: null, etag: null };
      if (s.access === 'forbidden') return { status: 403, body: { error: 'Forbidden' }, pages: null, lastModified: null, etag: null };
      const body = { name: s.name, solar_system_id: 30000142, type_id: 35834 };
      return { status: 200, body, pages: null, lastModified: this.clock.now(), etag: hash(JSON.stringify(body)) };
    }
    if (route.kind === 'ohist') return this.buildOrderHistory(charId, page);
    if (route.kind === 'citems') return this.buildContractItems(charId, route.cid);
    if (route.kind === 'biz') return this.buildBiz(route.what, charId, page, query);
    const a = this.mustAccount(charId);
    const pages = Math.max(1, Math.ceil(a.assets.length / this.pageSize));
    const n = page ?? 1;
    if (n > pages) return { status: 404, body: { error: 'Requested page does not exist!' }, pages, lastModified: null, etag: null };
    const body = a.assets.slice((n - 1) * this.pageSize, n * this.pageSize);
    return { status: 200, body, pages, lastModified: a.skew.get(n) ?? a.lastModified, etag: hash(JSON.stringify(body)) };
  }

  private async doGet(p: GetParams): Promise<GetResult> {
    const { route, page } = this.resolve(p);
    if (route.kind !== 'prices') this.checkCharacter(p.characterId, this.scopeOf(route));
    const isPublic = route.kind === 'prices' || route.kind === 'cpublic' || route.kind === 'rbook';
    this.admit(isPublic ? 'public' : `char:${p.characterId}`);

    const key = `${isPublic ? 'public' : p.characterId}|${p.path}|${JSON.stringify(p.query ?? {}, Object.keys(p.query ?? {}).sort())}`;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt !== null && this.clock.now() < cached.expiresAt) {
      this.cacheHits++;
      return { status: 200, body: copy(cached.body), pages: cached.pages, lastModified: cached.lastModified, etag: cached.etag, expiresAt: cached.expiresAt, fromCache: true };
    }

    const f = this.pickFault(p.path, page ?? (route.kind === 'assets' || route.kind === 'ohist' || (route.kind === 'biz' && BIZ_QUERY[route.what].includes('page')) || (route.kind === 'corp' && CORP_QUERY[route.what].includes('page')) ? 1 : undefined));
    if (f && 'reject' in f) { await this.sleep(this.latencyMs); return fail(f.reject, f.message ?? `fault: ${f.reject}`); }
    await this.sleep(this.latencyMs + (f && 'delayMs' in f ? f.delayMs : 0));
    const at = this.clock.now();
    const rec = { at, kind: 'get' as const, characterId: p.characterId, path: p.path, query: p.query };
    if (f && 'status' in f) {
      this.record({ ...rec, status: f.status });
      return { status: f.status, body: { error: `fault ${f.status}` }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    }
    const b = this.build(route, p.characterId, page, p.query ?? {});
    this.record({ ...rec, status: b.status === 200 && cached && cached.etag === b.etag ? 304 : b.status });
    if (b.status !== 200) return { ...b, expiresAt: null, fromCache: false };
    const expiresAt = this.expiresOf(route, p.characterId, at);
    if (cached && cached.etag === b.etag) {
      this.revalidations++;
      cached.expiresAt = expiresAt;
      if (this.lmOn304 === 'refreshed') cached.lastModified = b.lastModified;
      return { status: 200, body: copy(cached.body), pages: cached.pages, lastModified: cached.lastModified, etag: cached.etag, expiresAt, fromCache: true };
    }
    this.cache.set(key, { etag: b.etag!, body: copy(b.body), pages: b.pages, lastModified: b.lastModified, expiresAt });
    return { ...b, expiresAt, fromCache: false };
  }

  /** The ESI scope a route needs on the token (null: public). */
  private scopeOf(route: Route): string | null {
    switch (route.kind) {
      case 'assets': return SCOPE_ASSETS;
      case 'biz': return BIZ_SCOPE[route.what];
      case 'ohist': return SCOPE_ORDERS;
      case 'citems': return SCOPE_CONTRACTS;
      case 'roles': return SCOPE_CORP_ROLES;
      case 'corp': return CORP_SCOPE[route.what];
      case 'cpublic': case 'rbook': return null;
      case 'sbook': return SCOPE_STRUCTURE_MARKETS;
      default: return SCOPE_STRUCTURES;
    }
  }

  /** The Expires of a 200 or 304 answered at `at` (see FakeEsiOptions.expires). */
  private expiresOf(route: Route, charId: number, at: number): number | null {
    if (this.cacheAgeMs === null) return null;
    if (route.kind === 'biz') return at + this.bizCacheMs[route.what];
    if (route.kind === 'cpublic') return at + CORP_CACHE_MS.public;
    if (route.kind === 'rbook' || route.kind === 'sbook') return at + 300_000; // ESI caches a region book and a structure market 300 s
    if (route.kind === 'roles') return at + CORP_CACHE_MS.roles;
    if (route.kind === 'corp') return at + CORP_CACHE_MS[route.what];
    if (route.kind !== 'assets' || this.expiresMode === 'request') return at + this.cacheAgeMs;
    const a = this.mustAccount(charId);
    if (a.genExpires === null || at >= a.genExpires) a.genExpires = at + this.cacheAgeMs;
    return a.genExpires;
  }

  private async doLookup(p: LookupParams): Promise<{ status: number; body: unknown }> {
    const k = LOOKUP_KINDS[p.kind];
    if (!k) fail('bad_params', `unknown lookup kind ${String(p.kind)}`);
    const ids = p.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 1000 || new Set(ids).size !== ids.length || !ids.every((i) => Number.isSafeInteger(i) && i > 0)) {
      fail('bad_params', 'ids must be 1 to 1000 unique positive integers');
    }
    const corpKind = p.kind === 'corporation_asset_names' || p.kind === 'corporation_asset_locations';
    if (corpKind && (typeof p.corporationId !== 'number' || !Number.isSafeInteger(p.corporationId) || p.corporationId < 1)) fail('bad_params', 'corporationId is required for a corporation lookup');
    if (!corpKind && p.corporationId !== undefined) fail('bad_params', 'corporationId is only for the corporation lookups');
    if (!k.public) this.checkCharacter(p.characterId, k.scope);
    this.admit(k.public ? 'public' : `char:${p.characterId}`);
    const path = `lookup:${p.kind}`;
    const f = this.pickFault(path, undefined);
    if (f && 'reject' in f) { await this.sleep(this.latencyMs); return fail(f.reject, f.message ?? `fault: ${f.reject}`); }
    await this.sleep(this.latencyMs + (f && 'delayMs' in f ? f.delayMs : 0));
    const rec = { at: this.clock.now(), kind: 'lookup' as const, characterId: p.characterId, path, query: undefined };
    const reply = (status: number, body: unknown) => { this.record({ ...rec, status }); return { status, body }; };
    if (f && 'status' in f) return reply(f.status, { error: `fault ${f.status}` });
    if (p.kind === 'universe_names') {
      if (!ids.every((i) => this.universeNames.has(i))) return reply(404, { error: 'Ensure all IDs are valid before resolving.' });
      return reply(200, ids.map((id) => ({ id, ...this.universeNames.get(id)! })));
    }
    if (corpKind) {
      const a = this.mustAccount(p.characterId);
      const corp = this.corporations.get(p.corporationId!);
      if (a.corporationId !== p.corporationId || !rolesAllow(a.roles, 'assets')) return reply(403, { error: 'Character does not have required role(s)' });
      if (!corp || !ids.every((i) => corp.assets.some((r) => r.item_id === i))) return reply(404, { error: 'Invalid IDs in the request' });
      if (p.kind.endsWith('_names')) return reply(200, ids.map((item_id) => ({ item_id, name: corp.names.get(item_id) ?? 'None' })));
      return reply(200, ids.map((item_id) => ({ item_id, position: { x: 0, y: 0, z: 0 } })));
    }
    const a = this.mustAccount(p.characterId);
    const owned = new Set(a.assets.map((r) => r.item_id));
    if (!ids.every((i) => owned.has(i))) return reply(404, { error: 'Invalid IDs in the request' });
    if (p.kind.endsWith('_names')) return reply(200, ids.map((item_id) => ({ item_id, name: a.names.get(item_id) ?? 'None' })));
    return reply(200, ids.map((item_id) => ({ item_id, position: { x: 0, y: 0, z: 0 } })));
  }
}
