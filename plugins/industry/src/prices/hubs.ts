// The hub estimate: the instant price of a type is the lowest sell at one trade hub station, read from the
// host's `market.hubs` table through the `data` namespace. It costs no ESI token. The table is the server's `hubprices` JSON, checked here
// as plugins/assets/src/logic/hubtable.ts checks it (format "market-hubs", version 1, the five hubs in order, parallel arrays), for the
// one hub this plugin reads. Without a `data` namespace (a developer-folder install) every type is `estimate_unavailable`.

export type HubKey = 'jita' | 'amarr' | 'dodixie' | 'rens' | 'hek';
export interface Hub { key: HubKey; region: number; station: number }

/** The five hubs in the order, with the region and station ids, that the server publishes (`hubprices.Hubs()`). */
export const HUBS: readonly Hub[] = [
  { key: 'jita', region: 10000002, station: 60003760 }, { key: 'amarr', region: 10000043, station: 60008494 },
  { key: 'dodixie', region: 10000032, station: 60011866 }, { key: 'rens', region: 10000030, station: 60004588 },
  { key: 'hek', region: 10000042, station: 60005686 },
];

export const hubOf = (key: HubKey): Hub => HUBS.find((h) => h.key === key)!;

/** The part of the host's `data` namespace the estimate reads (packages/plugin-api `DataNamespace.getPack`). */
export interface HubPort { getPack(p: { id: 'market.hubs' }): Promise<{ version: string; bytes: Uint8Array }> }

/** Why a type has no estimate: no `data` namespace; the host refused or the table failed its checks; the table holds no sell for it. */
export type EstimateReason = 'estimate_unavailable' | 'estimate_failed' | 'estimate_missing';
/**
 * The rest of the hub row: the highest buy in hundredths, or `estimate_missing` when the table holds no buy the engine takes, and the
 * table's two volumes as given (whether they count the best price or the whole station is not verified).
 */
export interface HubBook { buy: bigint | 'estimate_missing'; sellVolume: number; buyVolume: number }
/** `unit` is the lowest sell. `book` is set on every estimate `HubEstimates` reads. */
export interface Estimate { unit: bigint; asOf: string; hub: HubKey; book?: HubBook }
/**
 * Why the read was `estimate_failed`: the host's error `code` (`data_error` when it names none) and, when the host names one
 * (`HostError.retryAt` on `unavailable`), the earliest time it downloads the table again, as an ISO time; `bad_table` when the table
 * failed its checks. For a line such as "trying again at <time>".
 */
export interface EstimateFailure { code: string; retryAt?: string }
/** A hub row with no sell the engine takes: the rest of it, for a view that shows the buy. Not a price of the type. */
export interface BuyOnly { asOf: string; hub: HubKey; book: HubBook }
/** `buyOnly` holds the asked types with such a row; their `prices` entry is `estimate_missing`. */
export interface EstimateRead { prices: Map<number, Estimate | EstimateReason>; buyOnly?: Map<number, BuyOnly>; failure?: EstimateFailure }

/** The engine's price bound (industry/plan_stock.go maxISK): 1e15 hundredths. */
export const MAX_HUNDREDTHS = 1_000_000_000_000_000n;

/**
 * An ISK price as ESI and the hub table write it (a JSON number) to whole hundredths, or null when it is not a price the engine takes
 * (not a finite number above 0, under half a hundredth, or above MAX_HUNDREDTHS). The digits are taken from `String(p)`, the shortest
 * text that reads back as the same double, so the decimal the server wrote is rounded half up exactly: 1.005 is 101, where
 * `Math.round(1.005 * 100)` gives 100.
 */
export function toHundredths(p: unknown): bigint | null {
  if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0) return null;
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(p));
  if (!m) return null;
  const frac = m[2] ?? '';
  const n = BigInt(m[1]! + frac);
  const exp = (m[3] === undefined ? 0 : Number(m[3])) - frac.length + 2; // the value times 100 is n * 10^exp
  let v: bigint;
  if (exp >= 0) {
    if (exp > 40) return null; // far past the bound; keeps the power small
    v = n * 10n ** BigInt(exp);
  } else {
    const d = 10n ** BigInt(-exp);
    v = n / d;
    if ((n % d) * 2n >= d) v += 1n;
  }
  return v >= 1n && v <= MAX_HUNDREDTHS ? v : null;
}

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

type HubSlice = { asOf: string; index: Map<number, number>; sell: unknown[]; buy: unknown[]; sellVolume: number[]; buyVolume: number[] };

const isPrice = (v: unknown): boolean => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0);
const isVolume = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** The checks of hubtable.ts for the table header and the one hub read; null refuses the table. */
function sliceOf(body: unknown, hub: Hub): HubSlice | null {
  if (!isRec(body) || body.format !== 'market-hubs' || body.version !== 1 || !Array.isArray(body.hubs) || body.hubs.length !== HUBS.length) return null;
  for (const [i, h] of body.hubs.entries()) {
    const want = HUBS[i]!;
    if (!isRec(h) || h.key !== want.key || h.region !== want.region || h.station !== want.station) return null;
  }
  const h = body.hubs[HUBS.findIndex((x) => x.key === hub.key)] as Record<string, unknown>;
  if (typeof h.asOf !== 'string' || !TIME_RE.test(h.asOf) || !Number.isFinite(Date.parse(h.asOf))) return null;
  const t = h.types;
  if (!isRec(t)) return null;
  const { id: ids, sell, buy, sellVolume, buyVolume } = t;
  if (!Array.isArray(ids) || !Array.isArray(sell) || !Array.isArray(buy) || !Array.isArray(sellVolume) || !Array.isArray(buyVolume)) return null;
  if ([sell, buy, sellVolume, buyVolume].some((a) => a.length !== ids.length)) return null;
  const index = new Map<number, number>();
  let last = 0;
  for (let i = 0; i < ids.length; i++) {
    const id: unknown = ids[i];
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= last) return null;
    if (!isPrice(sell[i]) || !isPrice(buy[i]) || !isVolume(sellVolume[i]) || !isVolume(buyVolume[i])) return null;
    last = id;
    index.set(id, i);
  }
  return { asOf: h.asOf, index, sell, buy, sellVolume: sellVolume as number[], buyVolume: buyVolume as number[] };
}

/** Reads estimates for one hub. The parsed slice is kept per table version, so a request reads the bytes only when the table changed. */
export class HubEstimates {
  private held: { version: string; slice: HubSlice } | null = null;
  constructor(private readonly data: HubPort | undefined, readonly hub: Hub) {}

  /** The estimate of each type, or the reason it has none, with the failure when the reason is `estimate_failed`. Never rejects. */
  async read(typeIds: readonly number[]): Promise<EstimateRead> {
    const out = new Map<number, Estimate | EstimateReason>();
    const all = (r: EstimateReason): Map<number, Estimate | EstimateReason> => { for (const t of typeIds) out.set(t, r); return out; };
    const failed = (failure: EstimateFailure): EstimateRead => ({ prices: all('estimate_failed'), failure });
    if (!this.data) return { prices: all('estimate_unavailable') };
    let slice: HubSlice;
    try {
      const pack = await this.data.getPack({ id: 'market.hubs' });
      if (this.held?.version === pack.version) slice = this.held.slice;
      else {
        let body: unknown;
        try { body = JSON.parse(new TextDecoder().decode(pack.bytes)) as unknown; } catch { body = null; }
        const s = sliceOf(body, this.hub);
        if (!s) return failed({ code: 'bad_table' });
        this.held = { version: pack.version, slice: s };
        slice = s;
      }
    } catch (e) {
      return failed(failureOf(e));
    }
    const buyOnly = new Map<number, BuyOnly>();
    for (const t of typeIds) {
      const i = slice.index.get(t);
      if (i === undefined) { out.set(t, 'estimate_missing'); continue; }
      const unit = toHundredths(slice.sell[i]);
      const book: HubBook = { buy: toHundredths(slice.buy[i]) ?? 'estimate_missing', sellVolume: slice.sellVolume[i]!, buyVolume: slice.buyVolume[i]! };
      if (unit === null) {
        out.set(t, 'estimate_missing');
        buyOnly.set(t, { asOf: slice.asOf, hub: this.hub.key, book });
      } else out.set(t, { unit, asOf: slice.asOf, hub: this.hub.key, book });
    }
    return { prices: out, buyOnly };
  }
}

function failureOf(e: unknown): EstimateFailure {
  const r = isRec(e) || e instanceof Error ? (e as { code?: unknown; retryAt?: unknown }) : {};
  const f: EstimateFailure = { code: typeof r.code === 'string' && r.code !== '' ? r.code : 'data_error' };
  if (typeof r.retryAt === 'number' && Number.isFinite(r.retryAt)) {
    const d = new Date(r.retryAt);
    if (Number.isFinite(d.getTime())) f.retryAt = d.toISOString();
  }
  return f;
}
