// Price book parsing and the unit price rules.
export interface PriceEntry { typeId: number; average: number | null; adjusted: number | null }

export type BookParse = { ok: true; entries: PriceEntry[] } | { ok: false; reason: string };

/**
 * All or nothing: an array of objects with an integer type_id >= 1 and optional finite average_price / adjusted_price.
 * One malformed entry refuses the whole book.
 */
export function parseBook(body: unknown): BookParse {
  if (!Array.isArray(body)) return { ok: false, reason: 'not an array' };
  const entries: PriceEntry[] = [];
  const opt = (v: unknown): number | null | undefined => (v === undefined || v === null ? null : typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  for (let i = 0; i < body.length; i++) {
    const e: unknown = body[i];
    if (!e || typeof e !== 'object' || Array.isArray(e)) return { ok: false, reason: `entry ${i} is not an object` };
    const o = e as Record<string, unknown>;
    const id = o.type_id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return { ok: false, reason: `entry ${i} has a bad type_id` };
    const average = opt(o.average_price);
    const adjusted = opt(o.adjusted_price);
    if (average === undefined || adjusted === undefined) return { ok: false, reason: `entry ${i} has a bad price` };
    entries.push({ typeId: id, average, adjusted });
  }
  return { ok: true, entries };
}

/** Keeps the old book unless the answer parses in full. errorCode 'bad_book' on a refusal. */
export function refreshBook(current: PriceEntry[] | null, body: unknown): { book: PriceEntry[] | null; replaced: boolean; errorCode: string | null } {
  const r = parseBook(body);
  if (!r.ok) return { book: current, replaced: false, errorCode: 'bad_book' };
  return { book: r.entries, replaced: true, errorCode: null };
}

export type PriceState = 'custom' | 'estimated' | 'pending' | 'fresh' | 'stale' | 'missing';

/** The price basis: the ESI average (default) or the best sell or buy price at one hub. */
export type PriceBasis = 'esi_average' | 'hub_sell' | 'hub_buy';
export const PRICE_BASES: readonly PriceBasis[] = ['esi_average', 'hub_sell', 'hub_buy'];
export type HubKey = 'jita' | 'amarr' | 'dodixie' | 'rens' | 'hek';
export const HUB_KEYS: readonly HubKey[] = ['jita', 'amarr', 'dodixie', 'rens', 'hek'];
export type HubSide = 'sell' | 'buy';
export const DEFAULT_BASIS: PriceBasis = 'esi_average';
export const DEFAULT_HUB: HubKey = 'jita';

/** A stored `price_basis` meta value; anything else is the default. */
export const parseBasis = (v: unknown): PriceBasis => (PRICE_BASES as readonly unknown[]).includes(v) ? v as PriceBasis : DEFAULT_BASIS;
/** A stored `price_hub` meta value; anything else is the default. */
export const parseHub = (v: unknown): HubKey => (HUB_KEYS as readonly unknown[]).includes(v) ? v as HubKey : DEFAULT_HUB;
/** The side of a hub basis, or null for the ESI basis. */
export const sideOf = (b: PriceBasis): HubSide | null => (b === 'hub_sell' ? 'sell' : b === 'hub_buy' ? 'buy' : null);

/**
 * A hub basis in force: the chosen hub and side, and the held table's rows of that hub. `table` null = no table is held (yet): every price is then the ESI
 * result with its ESI state, and `hubBasisWithoutTable` tells the price status line so. `asOf` is the hub's own time in ms (the age the user sees), not the fetch time.
 */
export interface HubPriceCtx {
  key: HubKey;
  side: HubSide;
  table: { asOf: number; price(typeId: number): number | null | undefined } | null;
}

/** True when a hub basis is chosen but no table is held: the price status line says the prices are the ESI average for now. */
export const hubBasisWithoutTable = (h: HubPriceCtx | null | undefined): boolean => h !== undefined && h !== null && h.table === null;

/** The CSV `price_basis` word of a hub price: `jita_sell`, `amarr_buy`, ... */
export const hubBasisName = (key: HubKey, side: HubSide): string => `${key}_${side}`;

/** Where a hub-basis price came from: the hub itself (fresh, stale), or the ESI price used because the hub had no orders on that side (estimated). */
export interface HubVia { hub: HubKey; side: HubSide; from: 'hub' | 'average' | 'adjusted' }

export interface UnitPrice {
  state: PriceState;
  /** estimated only: 'copy' (0 ISK), 'adjusted', or 'hub_fallback' (the hub had no price for the side: `via` says which ESI price stands in). */
  reason: 'copy' | 'adjusted' | 'hub_fallback' | null;
  /** NaN when there is no value (pending, missing): never 0. */
  unit: number;
  /** quantity * unit; NaN when unit is NaN. */
  value: number;
  /** Set only under a hub basis with a table held, on a price that is neither custom nor a copy. */
  via?: HubVia;
}

/**
 * The price rules: the first that applies wins. `book` null = no price book yet. `price` undefined = the book has no entry for the type.
 * `hub`: after rules 1 and 2, a hub price above 0 for the chosen side wins (fresh, or stale when the hub's own `asOf` is older than `staleHours`);
 * otherwise rules 3-6 give the ESI price and a priced result becomes estimated, reason `hub_fallback`. Pending and missing stay as the ESI rules give them.
 * No hub, or a hub without a table: exactly the ESI rules.
 */
export function unitPrice(p: {
  typeId: number; isCopy: boolean; quantity: number;
  custom: (typeId: number, variant: 'item' | 'copy') => number | undefined;
  book: { fetchedAt: number } | null;
  price: { average: number | null; adjusted: number | null } | undefined;
  now: number; staleHours: number;
  hub?: HubPriceCtx | null;
}): UnitPrice {
  const none = (state: PriceState): UnitPrice => ({ state, reason: null, unit: Number.NaN, value: Number.NaN });
  const has = (state: PriceState, reason: UnitPrice['reason'], unit: number, via?: HubVia): UnitPrice =>
    via === undefined ? { state, reason, unit, value: p.quantity * unit } : { state, reason, unit, value: p.quantity * unit, via };
  const custom = p.custom(p.typeId, p.isCopy ? 'copy' : 'item');
  if (custom !== undefined) return has('custom', null, custom);
  if (p.isCopy) return has('estimated', 'copy', 0);
  const hub = p.hub?.table ? p.hub : null;
  if (hub) {
    const hp = hub.table!.price(p.typeId);
    if (hp !== null && hp !== undefined && hp > 0) {
      return has(p.now - hub.table!.asOf > p.staleHours * 3_600_000 ? 'stale' : 'fresh', null, hp, { hub: hub.key, side: hub.side, from: 'hub' });
    }
  }
  if (p.book === null) return none('pending');
  const avg = p.price?.average;
  if (avg !== null && avg !== undefined && avg > 0) {
    if (hub) return has('estimated', 'hub_fallback', avg, { hub: hub.key, side: hub.side, from: 'average' });
    return has(p.now - p.book.fetchedAt > p.staleHours * 3_600_000 ? 'stale' : 'fresh', null, avg);
  }
  const adj = p.price?.adjusted;
  if (adj !== null && adj !== undefined && adj > 0) {
    return hub ? has('estimated', 'hub_fallback', adj, { hub: hub.key, side: hub.side, from: 'adjusted' }) : has('estimated', 'adjusted', adj);
  }
  return none('missing');
}
