// Messages between the page and the list Worker and the condition union. Types plus a validator; no I/O.
// Every message is a plain object whose `type` names it. The page drops answers whose `gen` is lower than the newest it sent per channel.
import type { FilterCond, FilterEntry, FilterSpec } from '../logic/filter.js';
import type { PlaceKind } from '../logic/places.js';
import { HUB_KEYS, type HubKey, type PriceState } from '../logic/prices.js';
import type { HubFeed } from '../store/hub-basis.js';
import type { LineKey, WorthCounts } from '../logic/worth.js';
import type { CsvCell } from '../logic/csv.js';

/** Column id of the grid. The set of ids belongs to the grid; the protocol only checks for a non-empty string. */
export type ColId = string;
export type SortDir = 'asc' | 'desc';
export interface SortKey { col: ColId; dir: SortDir }
export type TimeBasis = 'local' | 'utc';
export type TreeMode = 'place' | 'owner';

/** `placeIn` carries exactly one of its three selectors. `flag` is an index into the flag table the page built from `flagNames`. */
export type Cond =
  | { k: 'placeIn'; rootIds: number[] }
  | { k: 'placeIn'; systemId: number }
  | { k: 'placeIn'; regionId: number }
  | { k: 'containerIs'; itemId: number; holder: number }
  | { k: 'flagIs'; flag: number }
  | { k: 'ownerIn'; ownerIds: number[] }
  | { k: 'itemIs'; typeId: number }
  /** The conditions of the filter bar, run by logic/filter.ts over the columns the entries name. */
  | { k: 'filter'; spec: FilterSpec };

export interface CustomPrice { typeId: number; variant: string; isk: number; setAt: number }
export interface PlaceRootMsg { id: number; kind: PlaceKind; label: string; systemId: number | null }
/**
 * `ownerId` is the character id, or the corporation id of a corporation holder; `corpRank` is set for a corporation holder only: its place among the corporations in the order
 * of the scope menu (0 first). `name` is what the Owner column and the owner row say: the character's name or `Corp: <name>`.
 */
export interface HolderMsg { idx: number; ownerId: number; name: string; attention: boolean; dataAsOf: number | null; corpRank?: number }

// Page -> Worker.
export interface InitMsg { type: 'init'; types: ArrayBuffer; universe: ArrayBuffer; timeZone: string; timeBasis: TimeBasis; now: number }
export interface PricesMsg {
  type: 'prices'; typeIds: Int32Array; average: Float64Array; adjusted: Float64Array;
  fetchedAt: number | null; staleHours: number; failed: boolean; custom: CustomPrice[];
  /** A hub price basis in force (the chosen hub's table, or none held); absent or null = the ESI basis. */
  hub?: HubFeed | null;
}
export interface PlacesMsg { type: 'places'; roots: PlaceRootMsg[] }
export interface HoldersMsg { type: 'holders'; holders: HolderMsg[] }
export interface LoadBeginMsg { type: 'load-begin'; gen: number; total: number }
export interface HolderChunkMsg {
  type: 'holder-chunk'; gen: number; holder: number;
  itemId: Float64Array; typeId: Int32Array; quantity: Float64Array; locationId: Float64Array; rootId: Float64Array;
  rootType: Uint8Array; flag: Uint16Array; flagNames: string[]; bits: Uint8Array; depth: Uint8Array;
  names: [number, string][];
  /** The label of each new flag of `flagNames`, where the page knows it better than the ESI name does (a corporation's division name); '' = derive it from the name. */
  flagLabels?: string[];
}
export interface HolderDropMsg { type: 'holder-drop'; holder: number }
/** `anchor`: item id of the row the grid shows on top. It replaces the anchor of the last query for the re-run at load-end. */
export interface LoadEndMsg { type: 'load-end'; gen: number; anchor?: number }
/** `anchor`: item id whose new index `result` returns. */
export interface QueryMsg { type: 'query'; gen: number; search?: string; conds?: Cond[]; sort: SortKey[]; anchor?: number }
export interface WindowMsg { type: 'window'; gen: number; start: number; count: number; cols: ColId[] }
/**
 * One row, by index (what the grid shows) or by identity (`holder` + `itemId`): a row index names another item once a swap moved the rows, so a panel that
 * is open while the data changes asks again by identity. An item that is not (or no longer) in the list is answered with an `error` (`bad_row`).
 */
export type DetailReqMsg = { type: 'detail'; gen: number; row: number } | { type: 'detail'; gen: number; holder: number; itemId: number };
export interface TreeModeMsg { type: 'tree-mode'; gen: number; mode: TreeMode }
export interface TreeToggleMsg { type: 'tree-toggle'; gen: number; key: string; open: boolean; all?: boolean }
/** Expand all (`all: true`) or Collapse all (`all: false`) of the tree; the reply is the window 0..80 like `tree-toggle`. */
export interface TreeExpandMsg { type: 'tree-expand'; gen: number; all: boolean }
export interface TreeWindowMsg { type: 'tree-window'; gen: number; start: number; count: number }
export interface HolderTotalsMsg { type: 'holder-totals'; gen: number; holder: number }

/** An order of one holder as the page reads it from `market_order` (times epoch ms). `locationId` is the place of the order (the by-place breakdown). */
export interface WorthOrder {
  typeId: number; isBuy: boolean; volumeRemain: number; escrow: number | null; issuedAt: number; state: string; isCorporation: boolean; locationId: number;
}
/** A contract of one holder as the page reads it from `contract`. `startLocationId` is the place of the by-place breakdown (null = unknown). */
export interface WorthContract {
  contractId: number; contractType: string; status: string; issuerId: number; assigneeId: number | null; acceptorId: number | null; forCorporation: boolean;
  price: number; buyout: number | null; issuedAt: number; expiresAt: number | null; startLocationId: number | null;
  /** The included items when known (`items_state = 'ok'`), else null: the contract then counts its asking price (logic/worth.ts ContractRow.items). */
  items: { typeId: number; isCopy: boolean; quantity: number }[] | null;
}
/** The entry of a holder is present when the endpoint has data for it; a holder with no entry has `null` (no data), not 0. */
export interface WorthHolderOrders { holder: number; rows: WorthOrder[] }
export interface WorthHolderContracts { holder: number; rows: WorthContract[] }
export interface WorthWallet { holder: number; balance: number }
export type WorthBy = 'owner' | 'place' | 'category';
/**
 * The Worth tab: totals per line and the rows of one breakdown for the holders in `mask` (holder indexes of the `holders` message).
 * `lines` are the toggles (they decide the total, the counts and the breakdown, never the line values). Items come from the rows in the Worker.
 */
export interface WorthMsg {
  type: 'worth'; gen: number; lines: Record<LineKey, boolean>; by: WorthBy; mask: number[];
  orders: WorthHolderOrders[]; contracts: WorthHolderContracts[]; wallets: WorthWallet[];
}
export interface SettingsMsg { type: 'settings'; timeBasis: TimeBasis; staleHours: number; now: number }
/** Raw Items CSV rows of `order[start .. start + count)` of the query `gen` (the `window` of an export; count <= MAX_EXPORT_WINDOW). */
export interface ExportRowsMsg { type: 'export-rows'; gen: number; start: number; count: number }
/**
 * The scope of a view: the holder indexes whose rows the view shows; `null` is every holder. A state message: the client keeps the last one
 * of each view and sends it again to a new Worker. The Items view narrows its result (the count and the total); the Tree view its top level.
 */
export interface ScopeMsg { type: 'scope'; view: ScopeView; mask: number[] | null }
export type ScopeView = 'items' | 'tree';
/** The search text of the Tree tab (state: no reply, the newest is kept). The page asks for the tree window afterwards. */
export interface TreeSearchMsg { type: 'tree-search'; text: string }
/** The type and quantity of everything inside the tree node `key` (a place, a region, an owner, a flag folder or a container), for `Reprocess…` in the Tree toolbar. The node's own container row is not inside it. */
export interface TreeContentsMsg { type: 'tree-contents'; gen: number; key: string }

export type Msg =
  | InitMsg | PricesMsg | PlacesMsg | HoldersMsg | LoadBeginMsg | HolderChunkMsg | HolderDropMsg | LoadEndMsg
  | QueryMsg | WindowMsg | DetailReqMsg | TreeModeMsg | TreeToggleMsg | TreeExpandMsg | TreeWindowMsg | HolderTotalsMsg | WorthMsg | SettingsMsg | ExportRowsMsg | ScopeMsg | TreeSearchMsg | TreeContentsMsg;

/** Every page -> Worker message type. The compile-time check below fails when this tuple and `Msg` drift apart (the protocol test compares its samples with it). */
export const MSG_TYPES = [
  'init', 'prices', 'places', 'holders', 'load-begin', 'holder-chunk', 'holder-drop', 'load-end', 'query', 'window', 'detail',
  'tree-mode', 'tree-toggle', 'tree-expand', 'tree-window', 'holder-totals', 'worth', 'settings', 'export-rows', 'scope', 'tree-search', 'tree-contents',
] as const;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const msgTypesMatch: Same<(typeof MSG_TYPES)[number], Msg['type']> = true;
void msgTypesMatch;

// Worker -> page.
export interface ReadyMsg {
  type: 'ready';
  packIndex: { stationIds: Float64Array; systemIds: Int32Array; shipOrContainerTypeIds: Int32Array };
  typesVersion: string;
}
export interface LoadedMsg { type: 'loaded'; gen: number; rows: number; total: number }
/** `anchor`: present only when the query had one; the index of that item in the result's order, or -1 when it is not in the result. */
export interface ResultMsg { type: 'result'; gen: number; count: number; total: number; anchor?: number }
/** `typeId` and `variant` (`bp` an original, `bpc` a copy, else `icon`) say which picture the row shows; a stub or a test may leave them out (no picture). */
export interface RowOut { row: number; itemId: number; typeId?: number; variant?: import('../logic/pictures.js').PicVariant; cells: string[]; labels: (string | null)[]; titles: (string | null)[]; state: string }
export interface RowsMsg { type: 'rows'; gen: number; start: number; rows: RowOut[] }
/** `fields` is defined by the detail view; the protocol does not look inside. */
export interface DetailMsg { type: 'detail'; gen: number; fields: unknown }
export interface TreeRowOut {
  key: string; level: number; setSize: number; posInSet: number; folder: boolean; open: boolean; label: string; meta: string; title: string;
  /** The title of the name where it is not the label: the office of a corporation reads `Office of Corp: <name>`. */
  tip?: string;
  /** Leaf rows only: the price state of the row, an index in `PRICE_STATES` (as for grid rows); the view draws the price marks from it. */
  ps?: number;
  /** Item rows: the item's type and the kind of picture (as for grid rows). A folder carries them only when it is an item (a ship, a container), never a place, flag or owner. */
  typeId?: number; variant?: import('../logic/pictures.js').PicVariant;
}
/** `priceState` column: the index in this list (0 = not priced yet). Shared by the engine, the grid rows and the tree rows. */
export const PRICE_STATES: readonly (PriceState | '')[] = ['', 'custom', 'estimated', 'pending', 'fresh', 'stale', 'missing'];
export interface TreeRowsMsg { type: 'tree-rows'; gen: number; start: number; total: number; rows: TreeRowOut[] }
export interface TotalsNode { kind: string; id: number; items: number; value: number; unpriced: number; volume: number }
export interface TotalsMsg { type: 'totals'; gen: number; holder: number; nodes: TotalsNode[] }
/** `key` names the row for the view (`h:<holder idx>`, `p:<place id>`, `c:<category>`, or `wallet`, `escrow`, `contracts`); `items` and `volume` are null where the Worth tab shows `–`. `share` is value / total (0 when the total is not above 0). */
export interface WorthRow { key: string; name: string; value: number | null; share: number; items: number | null; volume: number | null }
/** `lines` holds all five lines whatever the toggles (null = no data); `total` and `counts` follow the toggles (coverage). Rows are ordered by value, largest first. */
export interface WorthResultMsg {
  type: 'worth-result'; gen: number; by: WorthBy; lines: Record<LineKey, number | null>; total: number | null; counts: WorthCounts; rows: WorthRow[];
  /** The Items without a price: one entry per item type and holder, the UNPRICED_TOP with the most units first, and how many there are in all. */
  unpriced: UnpricedList;
}
/** One item type of one holder that no price book entry or custom price covers. `holder` is the holder's name as the list shows it. */
export interface UnpricedItem { typeId: number; name: string; quantity: number; holder: string }
export interface UnpricedList { total: number; top: UnpricedItem[] }
/** How many unpriced items the list names; the rest is `and N more`. */
export const UNPRICED_TOP = 20;
/** `of` is `worth` when the answer belongs to a `worth` request (the Worth page and the list page count `gen` apart, so `gen` alone does not say whose it is). `text` is set for a refused or stopped pattern (`pattern_invalid`, `pattern_timeout`): the pattern-error sentence, ready to show. */
export interface ErrorMsg { type: 'error'; gen: number; code: string; text?: string; of?: 'worth' }

/**
 * The answer to `export-rows`: the CSV cells of each row (logic/csv.ts CsvCell: numbers, strings, `{ utcMs }`, null). `version` counts the times the engine's
 * order was replaced (a query, a load, a holder dropped): an export whose answers do not share one version read two different lists. `count` is the length of
 * that order. No rows when there is no order for `gen`.
 */
export interface ExportRowsReply { type: 'export-rows'; gen: number; start: number; version: number; count: number; rows: CsvCell[][] }

/** The answer to `tree-contents`: `items` rows inside the node (what its totals count), as `stacks` of [type id, quantity], one per type. `found` is false for a key that names no folder (a node that is gone): it answers 0 and no stacks. */
export interface TreeContentsReply { type: 'tree-contents'; gen: number; key: string; found: boolean; items: number; stacks: Array<[number, number]> }
export type WorkerMsg = ReadyMsg | LoadedMsg | ResultMsg | RowsMsg | DetailMsg | TreeRowsMsg | TotalsMsg | WorthResultMsg | ExportRowsReply | TreeContentsReply | ErrorMsg;

export const BAD_MESSAGE = 'bad_message';
/** Most rows one `window` or `tree-window` may ask for. */
export const MAX_WINDOW = 80;
/** Most rows one `tree-window` may ask for: more than `MAX_WINDOW`, so a tall panel of short rows (a 2160 px screen of 22 px rows, a 2400 px pop-out of 40 px leaves) is covered. */
export const MAX_TREE_WINDOW = 200;
/** Most rows of one `export-rows` request. */
export const MAX_EXPORT_WINDOW = 1000;
/** Most rows the list holds (the loader refuses a scope above it): a `load-begin` total is checked against it, so a forged total cannot reserve gigabytes. */
export const MAX_ROWS = 2_000_000;
const MAX_HOLDER = 0xffff;
const MAX_FLAG = 0xffff;
/** Most order and contract rows one `worth` message may carry in all (the page sends open orders and outstanding contracts, far below this). */
export const MAX_WORTH_ROWS = 200_000;
const LINE_KEYS: readonly LineKey[] = ['items', 'wallet', 'sellOrders', 'escrow', 'contracts'];
/** Longest text of a message (a place label, a holder name, a search); the page cuts a longer label (`clip`) before it sends it. */
export const MAX_TEXT = 4096;
const PLACE_KINDS: ReadonlySet<string> = new Set(['station', 'system', 'structure', 'no_access', 'named', 'unknown']);

/** The error answer for a message that failed `parseMessage`. `gen` is taken from the input when it carries one, else 0. */
export function badMessage(input: unknown): ErrorMsg {
  const g = isRecord(input) ? input.gen : undefined;
  const worth = isRecord(input) && input.type === 'worth';
  return { type: 'error', gen: isUint(g) ? g : 0, code: BAD_MESSAGE, ...(worth ? { of: 'worth' as const } : {}) };
}

// Checks. All return false on anything off; none throws.
function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
function isUint(x: unknown, max = Number.MAX_SAFE_INTEGER): x is number { return typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max; }
function isId(x: unknown): x is number { return isUint(x); }
function isStr(x: unknown, max = MAX_TEXT): x is string { return typeof x === 'string' && x.length <= max; }
function isNum(x: unknown): x is number { return typeof x === 'number' && Number.isFinite(x); }
function isBasis(x: unknown): x is TimeBasis { return x === 'local' || x === 'utc'; }
function isList<T>(x: unknown, ok: (e: unknown) => boolean): x is T[] { return Array.isArray(x) && x.every(ok); }

/** The most entries a filter group (`all`, `anyOf`) may hold in a message. */
export const MAX_ENTRIES = 64;
const NUM_OPS = ['=', '≠', '>', '≥', '<', '≤'];
function parseFilterCond(x: unknown): FilterCond | null {
  if (!isRecord(x)) return null;
  switch (x.type) {
    case 'text':
      return ['contains', 'notContains', 'is', 'isNot', 'matches'].includes(x.op as string) && isStr(x.value) ? { type: 'text', op: x.op as 'is', value: x.value } : null;
    case 'number':
      if (x.op === 'between') return isNum(x.lo) && isNum(x.hi) ? { type: 'number', op: 'between', lo: x.lo, hi: x.hi } : null;
      return NUM_OPS.includes(x.op as string) && isNum(x.value) ? { type: 'number', op: x.op as '=', value: x.value } : null;
    case 'date':
      if (x.op === 'before' || x.op === 'after') return isNum(x.value) && (x.to === undefined || isNum(x.to)) ? { type: 'date', op: x.op, value: x.value, ...(x.to === undefined ? {} : { to: x.to }) } : null;
      return (x.op === 'lastDays' || x.op === 'lastHours') && isNum(x.n) ? { type: 'date', op: x.op, n: x.n } : null;
    case 'owner': return x.op === 'oneOf' && isList<number>(x.ownerIds, isId) && x.ownerIds.length <= MAX_ENTRIES * 16 ? { type: 'owner', op: 'oneOf', ownerIds: x.ownerIds } : null;
    case 'place': return x.op === 'in' && isList<number>(x.placeIds, isId) && x.placeIds.length <= MAX_ENTRIES * 16 ? { type: 'place', op: 'in', placeIds: x.placeIds } : null;
    case 'container': return x.op === 'is' && isId(x.itemId) && isUint(x.holder, MAX_HOLDER) ? { type: 'container', op: 'is', itemId: x.itemId, holder: x.holder } : null;
    case 'yesno': return x.op === 'yes' || x.op === 'no' ? { type: 'yesno', op: x.op } : null;
    default: return null;
  }
}
function parseFilterEntry(x: unknown): FilterEntry | null {
  if (!isRecord(x) || !(x.col === null || (isStr(x.col, 64) && x.col !== '')) || (x.off !== undefined && typeof x.off !== 'boolean')) return null;
  const cond = parseFilterCond(x.cond);
  if (!cond) return null;
  return x.off === undefined ? { col: x.col as string | null, cond } : { col: x.col as string | null, cond, off: x.off };
}
function parseFilterSpec(x: unknown): FilterSpec | null {
  if (!isRecord(x) || !Array.isArray(x.all) || x.all.length > MAX_ENTRIES) return null;
  const all = allOf(x.all, parseFilterEntry);
  if (!all) return null;
  if (x.anyOf === undefined) return { all };
  if (!Array.isArray(x.anyOf) || x.anyOf.length > MAX_ENTRIES) return null;
  const anyOf = allOf(x.anyOf, parseFilterEntry);
  return anyOf ? { all, anyOf } : null;
}

function parseCond(x: unknown): Cond | null {
  if (!isRecord(x)) return null;
  switch (x.k) {
    case 'placeIn': {
      const has = ['rootIds', 'systemId', 'regionId'].filter(f => x[f] !== undefined);
      if (has.length !== 1) return null;
      if (has[0] === 'rootIds') return isList<number>(x.rootIds, isId) ? { k: 'placeIn', rootIds: x.rootIds } : null;
      if (has[0] === 'systemId') return isId(x.systemId) ? { k: 'placeIn', systemId: x.systemId } : null;
      return isId(x.regionId) ? { k: 'placeIn', regionId: x.regionId } : null;
    }
    case 'containerIs': return isId(x.itemId) && isUint(x.holder, MAX_HOLDER) ? { k: 'containerIs', itemId: x.itemId, holder: x.holder } : null;
    case 'flagIs': return isUint(x.flag, MAX_FLAG) ? { k: 'flagIs', flag: x.flag } : null;
    case 'ownerIn': return isList<number>(x.ownerIds, isId) ? { k: 'ownerIn', ownerIds: x.ownerIds } : null;
    case 'filter': { const spec = parseFilterSpec(x.spec); return spec ? { k: 'filter', spec } : null; }
    case 'itemIs': return isId(x.typeId) ? { k: 'itemIs', typeId: x.typeId } : null;
    default: return null;
  }
}

function parseSort(x: unknown): SortKey | null {
  return isRecord(x) && isStr(x.col, 64) && x.col !== '' && (x.dir === 'asc' || x.dir === 'desc') ? { col: x.col, dir: x.dir } : null;
}

function parseOrder(x: unknown): WorthOrder | null {
  return isRecord(x) && isId(x.typeId) && typeof x.isBuy === 'boolean' && isNum(x.volumeRemain) && (x.escrow === null || isNum(x.escrow)) && isNum(x.issuedAt)
    && isStr(x.state, 32) && typeof x.isCorporation === 'boolean' && isId(x.locationId)
    ? { typeId: x.typeId, isBuy: x.isBuy, volumeRemain: x.volumeRemain, escrow: x.escrow, issuedAt: x.issuedAt, state: x.state, isCorporation: x.isCorporation, locationId: x.locationId } : null;
}
function parseContractItems(x: unknown): WorthContract['items'] | undefined {
  if (x === null) return null;
  const out = allOf(x, e => (isRecord(e) && isId(e.typeId) && typeof e.isCopy === 'boolean' && isNum(e.quantity) ? { typeId: e.typeId, isCopy: e.isCopy, quantity: e.quantity } : null));
  return out ?? undefined;
}
function parseContract(x: unknown): WorthContract | null {
  const items = isRecord(x) ? parseContractItems(x.items) : undefined;
  return isRecord(x) && isId(x.contractId) && isStr(x.contractType, 64) && isStr(x.status, 64) && isId(x.issuerId) && (x.assigneeId === null || isId(x.assigneeId))
    && (x.acceptorId === null || isId(x.acceptorId)) && typeof x.forCorporation === 'boolean' && isNum(x.price) && (x.buyout === null || isNum(x.buyout)) && isNum(x.issuedAt)
    && (x.expiresAt === null || isNum(x.expiresAt)) && (x.startLocationId === null || isId(x.startLocationId)) && items !== undefined
    ? {
      contractId: x.contractId, contractType: x.contractType, status: x.status, issuerId: x.issuerId, assigneeId: x.assigneeId, acceptorId: x.acceptorId,
      forCorporation: x.forCorporation, price: x.price, buyout: x.buyout, issuedAt: x.issuedAt, expiresAt: x.expiresAt, startLocationId: x.startLocationId, items: items ?? null,
    } : null;
}
/** `{ holder, rows }` entries with one entry per holder; false-y on anything off. */
function parseHolderRows<R>(xs: unknown, one: (e: unknown) => R | null): { holder: number; rows: R[] }[] | null {
  const out = allOf(xs, e => {
    if (!isRecord(e) || !isUint(e.holder, MAX_HOLDER)) return null;
    const rows = allOf(e.rows, one);
    return rows ? { holder: e.holder, rows } : null;
  });
  return out && new Set(out.map(e => e.holder)).size === out.length ? out : null;
}
function parseWorth(x: Record<string, unknown>, gen: number): WorthMsg | null {
  const lines = x.lines;
  if (!isRecord(lines) || !LINE_KEYS.every(k => typeof lines[k] === 'boolean')) return null;
  if (x.by !== 'owner' && x.by !== 'place' && x.by !== 'category') return null;
  if (!isList<number>(x.mask, e => isUint(e, MAX_HOLDER)) || new Set(x.mask).size !== x.mask.length) return null;
  const orders = parseHolderRows(x.orders, parseOrder), contracts = parseHolderRows(x.contracts, parseContract);
  const wallets = allOf(x.wallets, e => (isRecord(e) && isUint(e.holder, MAX_HOLDER) && isNum(e.balance) ? { holder: e.holder, balance: e.balance } : null));
  if (!orders || !contracts || !wallets || new Set(wallets.map(w => w.holder)).size !== wallets.length) return null;
  if (orders.reduce((n, e) => n + e.rows.length, 0) + contracts.reduce((n, e) => n + e.rows.reduce((m, c) => m + 1 + (c.items?.length ?? 0), 0), 0) > MAX_WORTH_ROWS) return null;
  const on = {} as Record<LineKey, boolean>;
  for (const k of LINE_KEYS) on[k] = lines[k] as boolean;
  return { type: 'worth', gen, lines: on, by: x.by, mask: x.mask, orders, contracts, wallets };
}

function allOf<T>(xs: unknown, one: (e: unknown) => T | null): T[] | null {
  if (!Array.isArray(xs)) return null;
  const out: T[] = [];
  for (const e of xs) { const v = one(e); if (v === null) return null; out.push(v); }
  return out;
}

function parseCustom(x: unknown): CustomPrice | null {
  return isRecord(x) && isId(x.typeId) && isStr(x.variant, 64) && x.variant !== '' && isNum(x.isk) && isNum(x.setAt)
    ? { typeId: x.typeId, variant: x.variant, isk: x.isk, setAt: x.setAt } : null;
}
/** A label over the limit is cut, not refused: one long name must not reject the whole `places` message. A cut never splits a surrogate pair. */
export function clipText(s: string, max = MAX_TEXT): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
function parseRoot(x: unknown): PlaceRootMsg | null {
  return isRecord(x) && isId(x.id) && isStr(x.kind, 16) && PLACE_KINDS.has(x.kind) && typeof x.label === 'string' && (x.systemId === null || isId(x.systemId))
    ? { id: x.id, kind: x.kind as PlaceKind, label: clipText(x.label), systemId: x.systemId } : null;
}
function parseHolder(x: unknown): HolderMsg | null {
  return isRecord(x) && isUint(x.idx, MAX_HOLDER) && isId(x.ownerId) && isStr(x.name) && typeof x.attention === 'boolean' && (x.dataAsOf === null || isNum(x.dataAsOf))
    && (x.corpRank === undefined || isUint(x.corpRank, MAX_HOLDER))
    ? { idx: x.idx, ownerId: x.ownerId, name: x.name, attention: x.attention, dataAsOf: x.dataAsOf, ...(x.corpRank === undefined ? {} : { corpRank: x.corpRank }) } : null;
}

/** All fields of a chunk have one length, and every index it carries is in range. */
function chunkOk(m: Record<string, unknown>): boolean {
  const cols = [m.itemId, m.typeId, m.quantity, m.locationId, m.rootId, m.rootType, m.flag, m.bits, m.depth];
  const kinds = [Float64Array, Int32Array, Float64Array, Float64Array, Float64Array, Uint8Array, Uint16Array, Uint8Array, Uint8Array];
  if (!cols.every((c, i) => c instanceof kinds[i])) return false;
  const n = (cols[0] as Float64Array).length;
  if (!cols.every(c => (c as Float64Array).length === n)) return false;
  if (!isList<string>(m.flagNames, e => isStr(e, 128))) return false;
  if (m.flagLabels !== undefined && !(isList<string>(m.flagLabels, e => isStr(e, 128)) && (m.flagLabels as string[]).length === (m.flagNames as string[]).length)) return false;
  if (!Array.isArray(m.names)) return false;
  return m.names.every(e => Array.isArray(e) && e.length === 2 && isUint(e[0], n - 1) && isStr(e[1]));
}

/** The `hub` field of a prices message: null when absent or null (ESI basis), undefined when malformed. */
function parseHubFeed(x: unknown): HubFeed | null | undefined {
  if (x === undefined || x === null) return null;
  if (!isRecord(x) || (x.basis !== 'hub_sell' && x.basis !== 'hub_buy') || !(HUB_KEYS as readonly unknown[]).includes(x.hub)) return undefined;
  const base = { basis: x.basis as HubFeed['basis'], hub: x.hub as HubKey };
  if (x.table === null) return { ...base, table: null };
  const t = x.table;
  if (!isRecord(t) || !(t.typeIds instanceof Int32Array) || !(t.price instanceof Float64Array) || t.price.length !== t.typeIds.length || !isNum(t.asOf)) return undefined;
  return { ...base, table: { asOf: t.asOf, typeIds: t.typeIds, price: t.price } };
}

/** Validates one message from the page. Returns null for anything unknown or malformed; never throws. */
export function parseMessage(x: unknown): Msg | null {
  try {
    return parse(x);
  } catch {
    return null; // a hostile getter or proxy: treat as malformed
  }
}

function parse(x: unknown): Msg | null {
  if (!isRecord(x)) return null;
  const gen = x.gen;
  const g = isUint(gen);
  switch (x.type) {
    case 'init':
      return x.types instanceof ArrayBuffer && x.universe instanceof ArrayBuffer && isStr(x.timeZone, 64) && x.timeZone !== '' && isBasis(x.timeBasis) && isNum(x.now)
        ? { type: 'init', types: x.types, universe: x.universe, timeZone: x.timeZone, timeBasis: x.timeBasis, now: x.now } : null;
    case 'prices': {
      if (!(x.typeIds instanceof Int32Array && x.average instanceof Float64Array && x.adjusted instanceof Float64Array)) return null;
      if (x.average.length !== x.typeIds.length || x.adjusted.length !== x.typeIds.length) return null;
      const custom = allOf(x.custom, parseCustom);
      if (!custom || !(x.fetchedAt === null || isNum(x.fetchedAt)) || !isNum(x.staleHours) || x.staleHours < 0 || typeof x.failed !== 'boolean') return null;
      const hub = parseHubFeed(x.hub);
      if (hub === undefined) return null;
      const out: PricesMsg = { type: 'prices', typeIds: x.typeIds, average: x.average, adjusted: x.adjusted, fetchedAt: x.fetchedAt as number | null, staleHours: x.staleHours, failed: x.failed, custom };
      if (hub !== null) out.hub = hub;
      return out;
    }
    case 'places': { const roots = allOf(x.roots, parseRoot); return roots ? { type: 'places', roots } : null; }
    case 'holders': {
      const holders = allOf(x.holders, parseHolder);
      return holders && new Set(holders.map(h => h.idx)).size === holders.length ? { type: 'holders', holders } : null;
    }
    case 'load-begin': return g && isUint(x.total, MAX_ROWS) ?{ type: 'load-begin', gen, total: x.total } : null;
    case 'holder-chunk':
      if (!g || !isUint(x.holder, MAX_HOLDER) || !chunkOk(x)) return null;
      return x as unknown as HolderChunkMsg;
    case 'holder-drop': return isUint(x.holder, MAX_HOLDER) ? { type: 'holder-drop', holder: x.holder } : null;
    case 'load-end': {
      if (!g || (x.anchor !== undefined && !isId(x.anchor))) return null;
      return x.anchor === undefined ? { type: 'load-end', gen } : { type: 'load-end', gen, anchor: x.anchor as number };
    }
    case 'query': {
      const sort = allOf(x.sort, parseSort);
      if (!g || !sort || sort.length > 8) return null;
      if (x.search !== undefined && !isStr(x.search)) return null;
      if (x.anchor !== undefined && !isId(x.anchor)) return null;
      const out: QueryMsg = { type: 'query', gen, sort };
      if (x.anchor !== undefined) out.anchor = x.anchor as number;
      if (x.search !== undefined) out.search = x.search as string;
      if (x.conds !== undefined) { const conds = allOf(x.conds, parseCond); if (!conds) return null; out.conds = conds; }
      return out;
    }
    case 'window': {
      if (!g || !isUint(x.start) || !isUint(x.count, MAX_WINDOW) || !isList<string>(x.cols, e => isStr(e, 64) && e !== '') || x.cols.length > 64) return null;
      return { type: 'window', gen, start: x.start, count: x.count, cols: x.cols };
    }
    case 'detail': {
      if (!g) return null;
      if (x.holder === undefined && x.itemId === undefined) return isUint(x.row) ? { type: 'detail', gen, row: x.row } : null;
      return x.row === undefined && isUint(x.holder, MAX_HOLDER) && isId(x.itemId) ? { type: 'detail', gen, holder: x.holder, itemId: x.itemId } : null;
    }
    case 'tree-mode': return g && (x.mode === 'place' || x.mode === 'owner') ? { type: 'tree-mode', gen, mode: x.mode } : null;
    case 'tree-toggle': {
      if (!g || !isStr(x.key, 512) || x.key === '' || typeof x.open !== 'boolean' || (x.all !== undefined && typeof x.all !== 'boolean')) return null;
      const out: TreeToggleMsg = { type: 'tree-toggle', gen, key: x.key, open: x.open };
      if (x.all !== undefined) out.all = x.all as boolean;
      return out;
    }
    case 'tree-expand': return g && typeof x.all === 'boolean' ? { type: 'tree-expand', gen, all: x.all } : null;
    case 'tree-window': return g && isUint(x.start) && isUint(x.count, MAX_TREE_WINDOW) ? { type: 'tree-window', gen, start: x.start, count: x.count } : null;
    case 'tree-contents': return g && isStr(x.key, 512) && x.key !== '' ? { type: 'tree-contents', gen, key: x.key } : null;
    case 'holder-totals': return g && isUint(x.holder, MAX_HOLDER) ? { type: 'holder-totals', gen, holder: x.holder } : null;
    case 'worth': return g ? parseWorth(x, gen as number) : null;
    case 'export-rows': return g && isUint(x.start) && isUint(x.count, MAX_EXPORT_WINDOW) ? { type: 'export-rows', gen, start: x.start, count: x.count } : null;
    case 'scope': {
      if (x.view !== 'items' && x.view !== 'tree') return null;
      if (x.mask === null) return { type: 'scope', view: x.view, mask: null };
      if (!Array.isArray(x.mask) || x.mask.length > MAX_HOLDER + 1) return null; // the length first: an oversized mask is not walked
      if (!isList<number>(x.mask, e => isUint(e, MAX_HOLDER)) || new Set(x.mask).size !== x.mask.length) return null;
      return { type: 'scope', view: x.view, mask: x.mask };
    }
    case 'tree-search': return isStr(x.text) ? { type: 'tree-search', text: x.text } : null;
    case 'settings': return isBasis(x.timeBasis) && isNum(x.staleHours) && x.staleHours >= 0 && isNum(x.now) ? { type: 'settings', timeBasis: x.timeBasis, staleHours: x.staleHours, now: x.now } : null;
    default: return null;
  }
}
