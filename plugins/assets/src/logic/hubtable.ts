// The market hub table parsed all or nothing. Pure: no store, no host. One malformed field, one duplicate (hub, type) or an empty table refuses
// the whole table; the caller keeps the held one.
import type { HubKey } from './prices.js';

export interface HubRow { hub: HubKey; typeId: number; sell: number | null; buy: number | null; sellVolume: number; buyVolume: number; asOf: number }
/** Times in unix seconds, as `hub_book` and `hub_price` keep them. `version` is `builtAt` as the table gave it (the table's identity). */
export interface ParsedHubTable { version: string; builtAt: number; nextBuildAt: number; rows: HubRow[] }
export type HubTableParse = { ok: true; table: ParsedHubTable } | { ok: false; reason: string };

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const secs = (v: unknown): number | null => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
};
const optPrice = (v: unknown): number | null | undefined => (v === null ? null : typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
const volume = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** The five hubs in the order, with the region and station ids, that the server publishes (`hubprices.Hubs()`). */
const HUBS: readonly { key: HubKey; region: number; station: number }[] = [
  { key: 'jita', region: 10000002, station: 60003760 }, { key: 'amarr', region: 10000043, station: 60008494 }, { key: 'dodixie', region: 10000032, station: 60011866 },
  { key: 'rens', region: 10000030, station: 60004588 }, { key: 'hek', region: 10000042, station: 60005686 },
];

/** The station ids of the five hubs (the one list; outbid.ts reads it). */
export const HUB_STATION_IDS: ReadonlySet<number> = new Set(HUBS.map((h) => h.station));

/**
 * The same checks as the server's `hubprices.ValidateJSON`: `format` "market-hubs", integer `version` 1, exactly the five hubs in order with their region
 * and station ids, parallel arrays of one length, type ids ascending and above 0, prices finite and above 0 or null, volumes integers >= 0.
 * One rule more than ValidateJSON: a table with no rows at all is refused (the server would publish it).
 */
export function parseHubTable(body: unknown): HubTableParse {
  const bad = (reason: string): HubTableParse => ({ ok: false, reason });
  if (!isRec(body)) return bad('not an object');
  if (body.format !== 'market-hubs') return bad('format is not market-hubs');
  if (typeof body.version !== 'number' || !Number.isInteger(body.version)) return bad('version is not an integer');
  if (body.version !== 1) return bad(body.version > 1 ? 'published in a newer format' : 'unknown format version');
  const builtAt = secs(body.builtAt), nextBuildAt = secs(body.nextBuildAt);
  if (builtAt === null || nextBuildAt === null) return bad('builtAt or nextBuildAt is not a UTC time');
  if (!Array.isArray(body.hubs)) return bad('hubs is not an array');
  const rows: HubRow[] = [];
  if (body.hubs.length !== HUBS.length) return bad(`the body does not hold the five hubs (${body.hubs.length})`);
  for (const [hi, h] of body.hubs.entries()) {
    if (!isRec(h)) return bad(`hub ${hi} is not an object`);
    const want = HUBS[hi]!;
    if (h.key !== want.key) return bad(`hub ${hi} is not ${want.key}: the hubs must come in order`);
    const key = want.key;
    if (h.region !== want.region) return bad(`hub ${key} has the wrong region`);
    if (h.station !== want.station) return bad(`hub ${key} has the wrong station`);
    const asOf = secs(h.asOf);
    if (asOf === null) return bad(`hub ${key} has a bad asOf`);
    const t = h.types;
    if (!isRec(t) || !Array.isArray(t.id) || !Array.isArray(t.sell) || !Array.isArray(t.buy) || !Array.isArray(t.sellVolume) || !Array.isArray(t.buyVolume)) return bad(`hub ${key} has bad type arrays`);
    const n = t.id.length;
    if (t.sell.length !== n || t.buy.length !== n || t.sellVolume.length !== n || t.buyVolume.length !== n) return bad(`hub ${key} arrays differ in length`);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const id: unknown = t.id[i];
      if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return bad(`hub ${key} row ${i} has a bad type id`);
      if (id <= last) return bad(`hub ${key} type ids are not ascending at row ${i}`);
      last = id;
      const sell = optPrice(t.sell[i]), buy = optPrice(t.buy[i]);
      if (sell === undefined || buy === undefined) return bad(`hub ${key} row ${i} has a bad price`);
      const sv: unknown = t.sellVolume[i], bv: unknown = t.buyVolume[i];
      if (!volume(sv) || !volume(bv)) return bad(`hub ${key} row ${i} has a bad volume`);
      rows.push({ hub: key, typeId: id, sell, buy, sellVolume: sv, buyVolume: bv, asOf });
    }
  }
  if (rows.length === 0) return bad('the table holds no rows');
  return { ok: true, table: { version: body.builtAt as string, builtAt, nextBuildAt, rows } };
}
