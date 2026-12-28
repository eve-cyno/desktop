// The hub order books as one public file (host pack `market.depth`, the server's `hub-depth.json`): the sell ladder of every type and the
// best buy with its units, for up to five hubs. The reader keeps only the asked hub's section and answers `Depth` values that
// `toPriceEntry` and `bidOf` take as they take a read from ESI, so a price from the file and a price from ESI are the same number.
//
// One `snapshot` per request, never one `getPack` per type. `take` answers `undefined` when the file cannot say (read ESI for the type) and an
// empty ladder when the file says there are no orders. A file is used only while its hub's `asOf` is at most 30 minutes old and at most
// 5 minutes ahead of this clock. A newer file is taken only when the caller asks for it (`newer`) and the held file's `nextBuildAt` has
// passed; without `newer` the held file stays, so a request in between never swaps the books a view shows. Nothing is asked before a
// `retryAt` the host named. Any damage, a missing file or no answer gives `null`: never a price from a file that failed a check.
import type { DataPack, DataPackId } from '@eve-cyno/plugin-api';
import type { Clock } from './bucket.js';
import type { Depth, LadderStep, Market } from './depth.js';
import { HUBS, MAX_HUNDREDTHS } from './hubs.js';
import type { Hub } from './hubs.js';

type DepthPackId = Extract<DataPackId, 'market.depth'>;

/** The part of the host's `data` namespace the reader uses. */
export interface DepthPackPort {
  getPack(p: { id: DepthPackId }): Promise<Pick<DataPack, 'version' | 'bytes' | 'retryAt'>>;
}

/** Which pack holds a hub's ladder. One file holds all five hubs today; this is the only place that says so. */
export const packOf = (_hub: Hub): DepthPackId => 'market.depth';

/** A file book is read at its `asOf` and counts as read for this long. */
export const FILE_MAX_AGE_MS = 30 * 60_000;
/** A file whose `asOf` is further ahead of this clock than this is not used. */
export const FILE_MAX_AHEAD_MS = 5 * 60_000;
/** Without a time from the host, the wait before the pack is asked again after a failure (a `newer` request may skip it). */
export const OWN_BACKOFF_MS = 60_000;

/** One request's view of the file. `take` never throws. */
export interface DepthFile {
  /** The depth of one type at one market: `undefined` to read ESI, an empty ladder for no orders, else the ladder and the best buy. */
  take(market: Market, typeId: number): Depth | undefined;
  /** The hub's `asOf` and the file's `nextBuildAt`, ISO times. */
  readonly asOf: string;
  readonly nextBuildAt: string;
}

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const timeOf = (v: unknown): number | null => (typeof v === 'string' && TIME_RE.test(v) && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isIntArray = (v: unknown): v is number[] => Array.isArray(v) && v.every(isInt);
const MAX = Number(MAX_HUNDREDTHS);

interface Section {
  asOf: number;
  asOfText: string;
  index: Map<number, number>;
  skip: Set<number>;
  /** The first step of type i is `start[i]`, its steps end at `start[i + 1]`. */
  start: number[];
  buy: number[];
  buyQty: number[];
  price: number[];
  qty: number[];
}

/** One hub's section checked as the server's rules say; null refuses it. */
function sectionOf(raw: Record<string, unknown>, builtAt: number): Section | null {
  const asOf = timeOf(raw.asOf);
  if (asOf === null || asOf > builtAt) return null;
  const t = raw.types, s = raw.steps;
  if (!isRec(t) || !isRec(s) || !isIntArray(raw.skip)) return null;
  const { id, n, buy, buyQty } = t;
  const { price, qty } = s;
  if (!isIntArray(id) || !isIntArray(n) || !isIntArray(buy) || !isIntArray(buyQty) || !isIntArray(price) || !isIntArray(qty)) return null;
  if (n.length !== id.length || buy.length !== id.length || buyQty.length !== id.length || price.length !== qty.length) return null;
  const index = new Map<number, number>();
  const start: number[] = [0];
  let last = 0;
  for (let i = 0; i < id.length; i++) {
    if (id[i]! <= last || n[i]! < 0) return null;
    last = id[i]!;
    index.set(last, i);
    start.push(start[i]! + n[i]!);
    const b = buy[i]!, q = buyQty[i]!;
    if (b < 0 || b > MAX || q < 0 || q > MAX || (b === 0) !== (q === 0)) return null;
  }
  if (start[id.length] !== price.length) return null;
  for (let i = 0; i < id.length; i++) {
    let p = 0;
    for (let j = start[i]!; j < start[i + 1]!; j++) {
      p = j === start[i] ? price[j]! : p + price[j]!;
      if (price[j]! < (j === start[i] ? 1 : 0) || p > MAX || qty[j]! < 1 || qty[j]! > MAX) return null;
    }
  }
  const skip = new Set<number>();
  for (const k of raw.skip as number[]) {
    if (k <= 0 || index.has(k)) return null; // a `skip` type is never in `types`
    skip.add(k);
  }
  return { asOf, asOfText: raw.asOf as string, index, skip, start, buy, buyQty, price, qty };
}

interface Parsed { nextBuildAt: number; nextBuildAtText: string; section: Section | null }

/** The file's header and the asked hub's section; null refuses the file. A hub with no section is `section: null` (a valid file). */
function parse(bytes: Uint8Array, hub: Hub): Parsed | null {
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(bytes)) as unknown; } catch { return null; }
  if (!isRec(body) || body.format !== 'hub-depth' || body.version !== 1 || !Array.isArray(body.hubs)) return null;
  const builtAt = timeOf(body.builtAt), nextBuildAt = timeOf(body.nextBuildAt);
  if (builtAt === null || nextBuildAt === null || body.hubs.length < 1 || body.hubs.length > HUBS.length) return null;
  const seen = new Set<string>();
  let mine: Section | null = null;
  for (const h of body.hubs as unknown[]) {
    if (!isRec(h)) return null;
    const known = HUBS.find((x) => x.key === h.key);
    if (!known || h.region !== known.region || h.station !== known.station || seen.has(known.key)) return null;
    seen.add(known.key);
    if (known.key === hub.key) {
      mine = sectionOf(h, builtAt);
      if (!mine) return null;
    } else {
      const other = timeOf(h.asOf);
      if (other === null || other > builtAt) return null;
    }
  }
  return { nextBuildAt, nextBuildAtText: body.nextBuildAt as string, section: mine };
}

function fileOf(p: Parsed, hub: Hub): DepthFile | null {
  const s = p.section;
  if (!s) return null;
  const fetchedAt = new Date(s.asOf).toISOString(), expiresAt = new Date(s.asOf + FILE_MAX_AGE_MS).toISOString();
  return {
    asOf: s.asOfText,
    nextBuildAt: p.nextBuildAtText,
    take(market, typeId): Depth | undefined {
      if (market.station !== hub.station || market.region !== hub.region) return undefined;
      if (s.skip.has(typeId)) return undefined;
      const i = s.index.get(typeId);
      if (i === undefined) return { ladder: [], buyLadder: [], fetchedAt, expiresAt, pages: 1 };
      const ladder: LadderStep[] = [];
      let price = 0;
      for (let j = s.start[i]!; j < s.start[i + 1]!; j++) {
        price = j === s.start[i] ? s.price[j]! : price + s.price[j]!;
        ladder.push({ price: BigInt(price), qty: BigInt(s.qty[j]!) });
      }
      const buyLadder: LadderStep[] = s.buy[i]! > 0 ? [{ price: BigInt(s.buy[i]!), qty: BigInt(s.buyQty[i]!) }] : [];
      return { ladder, buyLadder, fetchedAt, expiresAt, pages: 1 };
    },
  };
}

const codeOf = (e: unknown): string => {
  const c = isRec(e) || e instanceof Error ? (e as { code?: unknown }).code : undefined;
  return typeof c === 'string' ? c : '';
};
const retryOf = (e: unknown): number | undefined => {
  const r = isRec(e) || e instanceof Error ? (e as { retryAt?: unknown }).retryAt : undefined;
  return typeof r === 'number' && Number.isFinite(r) ? r : undefined;
};

/** The reader of one hub's ladders. Without a `data` namespace every `snapshot` is null. */
export class DepthPackReader {
  private held: { version: string; nextBuildAt: number; file: DepthFile | null } | null = null;
  private asOfHeld = 0;
  private badVersion: string | null = null;
  private hostRetryAt = 0;
  private ownRetryAt = 0;
  private unsupported = false;
  private inflight: Promise<void> | null = null;

  constructor(private readonly data: DepthPackPort | undefined, readonly hub: Hub, private readonly clock: Clock) {}

  /** The file for this request, or null (read ESI for every type). Never rejects. `newer`: take a newer file when the held one is due; without it that happens only once the held one is past its age. */
  async snapshot(o: { newer?: boolean } = {}): Promise<DepthFile | null> {
    if (!this.data || this.unsupported) return null;
    const now = this.clock.now();
    // A held file that can be used no more is as good as none, once the next one can be there.
    const due = this.held === null || (now >= this.held.nextBuildAt && (o.newer === true || this.usable() === null));
    const blocked = now < this.hostRetryAt || (!o.newer && now < this.ownRetryAt);
    if (due && !blocked) {
      this.inflight ??= this.load().finally(() => { this.inflight = null; });
      await this.inflight;
      // The server has no file that can be used (it stopped building): a plain request looks again after a minute, not each time.
      if (this.held !== null && this.usable() === null) this.ownRetryAt = this.clock.now() + OWN_BACKOFF_MS;
    }
    return this.usable();
  }

  private usable(): DepthFile | null {
    const f = this.held?.file ?? null;
    if (!f) return null;
    const now = this.clock.now();
    if (now - this.asOfHeld > FILE_MAX_AGE_MS || this.asOfHeld - now > FILE_MAX_AHEAD_MS) return null;
    return f;
  }

  private async load(): Promise<void> {
    try {
      const pack = await this.data!.getPack({ id: packOf(this.hub) });
      if (typeof pack.retryAt === 'number' && Number.isFinite(pack.retryAt)) this.hostRetryAt = pack.retryAt;
      this.ownRetryAt = 0;
      if (this.held?.version === pack.version) return;
      const parsed = this.badVersion === pack.version ? null : parse(pack.bytes, this.hub);
      if (!parsed) { // damaged: no file, and the same version is not read again
        this.badVersion = pack.version;
        this.held = null;
        this.ownRetryAt = this.clock.now() + OWN_BACKOFF_MS;
        return;
      }
      this.held = { version: pack.version, nextBuildAt: parsed.nextBuildAt, file: fileOf(parsed, this.hub) };
      this.asOfHeld = parsed.section?.asOf ?? 0;
      this.hostRetryAt = typeof pack.retryAt === 'number' && Number.isFinite(pack.retryAt) ? pack.retryAt : 0;
    } catch (e) {
      const code = codeOf(e);
      if (code === 'bad_params') { this.unsupported = true; return; } // an older host: remembered for the session
      if (code === 'not_found') this.held = null; // the host dropped its copy
      const at = retryOf(e);
      if (at !== undefined) this.hostRetryAt = at;
      else this.ownRetryAt = this.clock.now() + OWN_BACKOFF_MS;
    }
  }
}
