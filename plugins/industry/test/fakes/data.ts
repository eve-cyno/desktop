// Fakes for the price sources: the host's `data` namespace serving the `market.hubs` table, and an orders book that answers
// `/markets/{region_id}/orders` through the FakeBroker (so every page still spends a share token and keeps the broker's latency).
// The table shape copies packages/plugin-api (`DataNamespace.getPack`, `DataPack`) and the server's `hubprices` JSON as
// plugins/assets/src/logic/hubtable.ts validates it: format "market-hubs", version 1, the five hubs in order, parallel arrays.
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import type { EsiPort } from '../../src/prices/gateway.js';
import type { FakeClock, FakeBroker } from './esi.js';

export const HUB_ROWS = [
  { key: 'jita', region: 10000002, station: 60003760 }, { key: 'amarr', region: 10000043, station: 60008494 },
  { key: 'dodixie', region: 10000032, station: 60011866 }, { key: 'rens', region: 10000030, station: 60004588 },
  { key: 'hek', region: 10000042, station: 60005686 },
] as const;

export const JITA_REGION = 10000002;
export const JITA_STATION = 60003760;
export const AS_OF = '2026-12-04T12:00:00Z';

/** The buy side of the Jita rows; a type not named has no buy price, sell volume 1 and buy volume 0. */
export interface HubBuySide { buy?: Record<number, number | null>; sellVolume?: Record<number, number>; buyVolume?: Record<number, number> }

/** Sell prices (ISK floats, or null) per type for the Jita hub; the other hubs are empty. */
export function hubTable(sell: Record<number, number | null>, asOf = AS_OF, more: HubBuySide = {}): unknown {
  const ids = Object.keys(sell).map(Number).sort((a, b) => a - b);
  return {
    format: 'market-hubs', version: 1, builtAt: asOf, nextBuildAt: '2026-12-04T12:15:00Z', source: 'esi',
    hubs: HUB_ROWS.map((h) => {
      const own = h.key === 'jita' ? ids : [];
      return {
        key: h.key, region: h.region, station: h.station, asOf,
        types: { id: own, sell: own.map((i) => sell[i] ?? null), buy: own.map((i) => more.buy?.[i] ?? null),
          sellVolume: own.map((i) => more.sellVolume?.[i] ?? 1), buyVolume: own.map((i) => more.buyVolume?.[i] ?? 0) },
      };
    }),
  };
}

const isoSecond = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const hundredths = (isk: number): number => Math.round(isk * 100);

/**
 * The server's `hub-depth` file made from sell and buy orders, one section for each hub asked for: equal prices are one step, a later step
 * holds the difference to the one before, the buy side is the best price with its units. `skip`: types the server read badly.
 */
export function depthFile(orders: readonly Order[], o: { asOf: number; nextBuildAt?: number; hubs?: readonly string[]; skip?: readonly number[] }): unknown {
  return {
    format: 'hub-depth', version: 1, builtAt: isoSecond(o.asOf), nextBuildAt: isoSecond(o.nextBuildAt ?? o.asOf + 900_000), source: 'esi',
    hubs: HUB_ROWS.filter((h) => (o.hubs ?? ['jita']).includes(h.key)).map((h) => {
      const here = orders.filter((x) => x.location_id === h.station && !(o.skip ?? []).includes(x.type_id));
      const types = { id: [] as number[], n: [] as number[], buy: [] as number[], buyQty: [] as number[] }, steps = { price: [] as number[], qty: [] as number[] };
      for (const id of [...new Set(here.map((x) => x.type_id))].sort((a, b) => a - b)) {
        const at = new Map<number, number>();
        const buys = here.filter((x) => x.type_id === id && x.is_buy_order);
        for (const x of here) if (x.type_id === id && !x.is_buy_order) at.set(hundredths(x.price), (at.get(hundredths(x.price)) ?? 0) + x.volume_remain);
        const best = Math.max(0, ...buys.map((x) => hundredths(x.price)));
        types.id.push(id); types.n.push(at.size); types.buy.push(best);
        types.buyQty.push(buys.filter((x) => hundredths(x.price) === best).reduce((n, x) => n + x.volume_remain, 0));
        let last = 0;
        for (const [price, qty] of [...at].sort((a, b) => a[0] - b[0])) { steps.price.push(price - last); steps.qty.push(qty); last = price; }
      }
      return { key: h.key, region: h.region, station: h.station, asOf: isoSecond(o.asOf), types, steps, skip: [...(o.skip ?? [])] };
    }),
  };
}

type Coded = Error & { code: string };
export const codedError = (code: string, message = code): Coded => Object.assign(new Error(message), { code });

/**
 * The subset of `DataNamespace` the cache reads. Answers after `delayMs` of fake time; `reject` makes every call fail like the host.
 * The order-book file has answers of its own: `depth` unset is a host that does not know the pack (`bad_params`), `depthDelayMs` Infinity never answers.
 */
export class FakeData {
  calls = 0;
  depthCalls = 0;
  depth: unknown = undefined;
  depthReject: Coded | null = null;
  depthDelayMs = 0;
  reject: Coded | null = null;
  version = AS_OF;
  constructor(private readonly clock: FakeClock, public table: unknown, private readonly delayMs = 0) {}
  getPack = (p: { id: 'market.hubs' | 'market.depth' }): Promise<{ id: string; version: string; bytes: Uint8Array }> => {
    if (p.id === 'market.depth') return this.getDepth();
    this.calls++;
    const answer = (): { id: string; version: string; bytes: Uint8Array } => {
      if (this.reject) throw this.reject;
      return { id: p.id, version: this.version, bytes: new TextEncoder().encode(JSON.stringify(this.table)) };
    };
    if (this.delayMs <= 0) return Promise.resolve().then(answer);
    return new Promise((resolve, reject) => {
      this.clock.set(() => { try { resolve(answer()); } catch (e) { reject(e); } }, this.delayMs);
    });
  };
  /** Answers with the file as it is when the answer comes; its version is its text, so another file is another version. */
  private getDepth(): Promise<{ id: string; version: string; bytes: Uint8Array }> {
    this.depthCalls++;
    const answer = (): { id: string; version: string; bytes: Uint8Array } => {
      if (this.depthReject) throw this.depthReject;
      if (this.depth === undefined) throw codedError('bad_params', 'unknown pack');
      const text = typeof this.depth === 'string' ? this.depth : JSON.stringify(this.depth);
      return { id: 'market.depth', version: text, bytes: new TextEncoder().encode(text) };
    };
    if (this.depthDelayMs === Infinity) return new Promise(() => undefined);
    if (this.depthDelayMs <= 0) return Promise.resolve().then(answer);
    return new Promise((resolve, reject) => {
      this.clock.set(() => { try { resolve(answer()); } catch (e) { reject(e); } }, this.depthDelayMs);
    });
  }
}

export interface Order {
  order_id: number; type_id: number; location_id: number; price: number; volume_remain: number; is_buy_order: boolean;
  volume_total?: number; system_id?: number; range?: string; duration?: number; issued?: string; min_volume?: number;
}

/** A sell order at Jita 4-4 unless told otherwise. */
export const order = (o: Partial<Order> & { order_id: number; type_id: number; price: number }): Order =>
  ({ location_id: JITA_STATION, volume_remain: 10, is_buy_order: false, ...o });

/**
 * Orders pages per (region, type). `pagesOverride` makes page answers name more pages than the book holds (the 11-page case without
 * 11 000 orders). Every call goes through `broker.get` first, so the share, the latency and `failNext` apply, then the body, `pages`
 * and `expiresAt` are replaced with the book's.
 */
export class OrdersBook {
  readonly pages = new Map<string, Order[][]>();
  pagesOverride = new Map<number, number>();
  /** Per-path status override (a non-200 answer). */
  status = new Map<number, number>();
  /** The same for one region only, keyed `${region}:${typeId}`: a market read that fails while the hub read of the type answers. */
  regionStatus = new Map<string, number>();
  /** Per-page overrides keyed `${typeId}:${page}`: the status of that one page, and the `pages` that page names (page-count drift). */
  pageStatus = new Map<string, number>();
  pagePages = new Map<string, number>();
  expiresIn = 300_000;
  constructor(private readonly clock: FakeClock, private readonly broker: FakeBroker) {}

  set(typeId: number, pages: Order[][], region = JITA_REGION): void { this.pages.set(`${region}:${typeId}`, pages); }

  port(): EsiPort {
    return {
      get: async (p: EsiGetParams): Promise<EsiResult> => {
        const r = await this.broker.get(p);
        const m = /^\/markets\/(\d+)\/orders$/.exec(p.path);
        if (!m) return r;
        const typeId = Number(p.query?.type_id);
        const page = Number(p.query?.page ?? 1);
        const book = this.pages.get(`${m[1]}:${typeId}`) ?? [[]];
        const key = `${typeId}:${page}`;
        const status = this.pageStatus.get(key) ?? this.regionStatus.get(`${m[1]}:${typeId}`) ?? this.status.get(typeId) ?? 200;
        return {
          ...r, status, body: status === 200 ? (book[page - 1] ?? []) : { error: 'x' },
          pages: this.pagePages.get(key) ?? this.pagesOverride.get(typeId) ?? book.length, expiresAt: this.clock.now() + this.expiresIn,
        };
      },
    };
  }
}
