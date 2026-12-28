// Page side of the list load: reads each holder's rows from the store and posts them to the list Worker as
// load-begin, holder-chunk (one chunk per `db.query` page, which the host caps at 1 MiB), load-end. Also: the loading counts, the too-large check
// (count before load, over MAX_ROWS nothing is loaded), the reload of one holder after a swap (holder-drop, then fresh chunks) and the
// anchor (the item the grid shows on top, sent with load-end so the re-run query answers its new index).
// Loads run one at a time, in the order asked. A store failure ends the load in the `error` state with the port's code; it never throws.
import type { SqlValue } from '../ports.js';
import type { NamedQuery } from '../store/queries.js';
import type { Store } from '../store/store.js';
import type { EventBus } from '../sync/events.js';
import { BIT_COPY, BIT_SINGLETON } from '../worker/columns.js';
import type { HolderChunkMsg, LoadEndMsg, Msg } from '../worker/protocol.js';

/** The most rows one view holds. */
export const MAX_ROWS = 2_000_000;

/** A holder of the list: `idx` is its index in the Worker's holder table (the `holders` message). */
export interface LoaderHolder {
  idx: number; ownerCharId: number; holderId: number;
  /**
   * a corporation holder. Its flags are its own entries in the Worker's flag table (a corporation's `Deliveries` is not a character's), and `flagLabels` maps an ESI flag name to the
   * label it shows (`CorpSAG3` to the division's name, else `Division 3`); a flag not in the map is derived from its name as for a character.
   */
  corp?: { flagLabels: ReadonlyMap<string, string> };
}

export type LoadState =
  | { state: 'idle' }
  | { state: 'loading'; loaded: number; total: number }
  | { state: 'ready'; rows: number }
  /** the scope holds `total` rows, more than the cap; nothing is loaded. */
  | { state: 'too_many'; total: number }
  | { state: 'error'; code: string };

export interface LoaderOptions {
  store: Store;
  /** Posts a message to the list client (`ListClient.send`). */
  send(m: Msg): void;
  /** The page's generation counter; the default counts from 1. */
  nextGen?: () => number;
  /** rows loaded and the total of this load, after every chunk (and 0 of total at the start). */
  onProgress?(loaded: number, total: number): void;
  onState?(s: LoadState): void;
  /** Reload a holder when its asset swap commits. */
  events?: EventBus;
  /** Test seam; the default is MAX_ROWS. */
  maxRows?: number;
}

/** The `asset` table joined with `item_name`: one row per item of the holder, in item id order. */
const ROW_COLUMNS = 'a.item_id, a.type_id, a.quantity, a.location_id, a.root_id, a.root_type, a.location_flag, a.is_singleton, a.is_copy, a.depth, n.name';

export function holderCount(owner: number, holder: number): NamedQuery {
  return { name: 'assets.list.count', sql: 'SELECT count(*) FROM asset WHERE owner_char_id = ?1 AND holder_id = ?2', params: [owner, holder] };
}
/**
 * A holder can pass the host's one-page limit (10 000 rows, 1 MiB), so the query pages by `keyset`: the host orders by `item_id` (unique within a
 * holder, never NULL) and continues from the last one. The query has no ORDER BY of its own; the host's wrapper adds it.
 */
export function holderRows(owner: number, holder: number): NamedQuery {
  return {
    name: 'assets.list.rows',
    sql: `SELECT ${ROW_COLUMNS} FROM asset a LEFT JOIN item_name n ON n.owner_char_id = a.owner_char_id AND n.holder_id = a.holder_id AND n.item_id = a.item_id
 WHERE a.owner_char_id = ?1 AND a.holder_id = ?2`,
    params: [owner, holder],
    keyset: ['item_id'],
  };
}

/** `rootType` column of a chunk: the index in this list; anything else is 4. */
const ROOT_TYPES = ['station', 'solar_system', 'item', 'other', 'unknown'];

const num = (v: SqlValue | undefined): number => (typeof v === 'number' ? v : 0);

/** Thrown inside a load that `engineReset` cut short. */
class EngineReset extends Error {}

export class ListLoader {
  state: LoadState = { state: 'idle' };

  private readonly o: LoaderOptions;
  private readonly max: number;
  private holders: LoaderHolder[] = [];
  /** Holders whose rows are in the Worker. */
  private readonly loaded = new Set<number>();
  /** Flag name -> index in the Worker's flag table, which only grows (a reload keeps it). */
  private flags = new Map<string, number>();
  private anchor: number | null = null;
  private counter = 0;
  /** Counts engine resets; a running load that sees it change has lost its engine and stops sending. */
  private epoch = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly off: (() => void) | null;

  constructor(o: LoaderOptions) {
    this.o = o;
    this.max = o.maxRows ?? MAX_ROWS;
    this.off = o.events?.on(e => {
      if (e.type === 'swap' && (e.job.kind === 'assets' || e.job.kind === 'corp_assets')) void this.reloadHolder(e.job.ownerCharId, e.job.subjectId);
    }) ?? null;
  }

  /** Item id of the row on top of the grid, or null. The next load sends it with `load-end`. */
  setAnchor(itemId: number | null): void { this.anchor = itemId; }

  /**
   * The Worker lost its rows (fallback after a Worker failure, `ListClient.onReset`): forget what was sent and stop the load that is running, which
   * would otherwise feed the new engine chunks of a load it never began (a partial holder, and the reload after the reset rejected). The page then calls `loadAll`.
   */
  engineReset(): void { this.epoch++; this.loaded.clear(); this.flags = new Map(); }

  /** Resolves when every load asked so far is done. */
  async whenIdle(): Promise<void> { await this.tail; }

  close(): void { this.off?.(); }

  /** Loads all `holders`, replacing what the Worker holds of them. */
  loadAll(holders: LoaderHolder[]): Promise<LoadState> {
    return this.enqueue(async () => {
      this.holders = holders;
      return this.fullLoad();
    });
  }

  /** The holder is gone (removal): its rows leave the Worker and it is not reloaded. */
  dropHolder(idx: number): void {
    void this.enqueue(async () => {
      this.holders = this.holders.filter(h => h.idx !== idx);
      this.drop(idx);
      return this.state;
    });
  }

  /**
   * Reloads one holder after its swap. Does nothing for a holder that was not asked to load. `fresh`: the holder as the page reads it now (a corporation's
   * division names arrive after its assets); its flags are registered again so the Worker's table takes the new labels.
   */
  reloadHolder(ownerCharId: number, holderId: number, fresh?: LoaderHolder): Promise<LoadState> {
    return this.enqueue(async () => {
      let h = this.holders.find(x => x.ownerCharId === ownerCharId && x.holderId === holderId);
      if (!h) return this.state;
      if (fresh && fresh.idx === h.idx) {
        this.holders = this.holders.map(x => (x === h ? fresh : x));
        h = fresh;
        for (const k of [...this.flags.keys()]) if (k.startsWith(`${h.idx}|`)) this.flags.delete(k);
      }
      if (this.state.state === 'too_many') return this.fullLoad(); // the scope may have shrunk
      return this.guarded(async () => {
        const counts = await this.counts();
        const total = counts.reduce((s, n) => s + n, 0);
        if (total > this.max) return this.tooMany(total);
        const mine = counts[this.holders.indexOf(h)];
        this.drop(h.idx);
        const gen = this.gen();
        this.o.send({ type: 'load-begin', gen, total: mine });
        const progress = this.startProgress(mine);
        const epoch = this.epoch;
        try {
          await this.sendHolder(h, gen, progress, epoch);
        } finally {
          if (this.epoch === epoch) this.endLoad(gen);
        }
        return this.set({ state: 'ready', rows: total });
      });
    });
  }

  private fullLoad(): Promise<LoadState> {
    return this.guarded(async () => {
      const counts = await this.counts();
      const total = counts.reduce((s, n) => s + n, 0);
      if (total > this.max) return this.tooMany(total);
      for (const idx of [...this.loaded]) this.drop(idx);
      const gen = this.gen();
      this.o.send({ type: 'load-begin', gen, total });
      const progress = this.startProgress(total);
      const epoch = this.epoch;
      try {
        for (const h of this.holders) await this.sendHolder(h, gen, progress, epoch);
      } finally {
        if (this.epoch === epoch) this.endLoad(gen);
      }
      return this.set({ state: 'ready', rows: total });
    });
  }

  /** Runs a load; a store failure becomes the `error` state; an engine reset ends it without a state (the load the page asks next sets it). */
  private async guarded(run: () => Promise<LoadState>): Promise<LoadState> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof EngineReset) return this.state;
      const code = typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : 'internal';
      return this.set({ state: 'error', code });
    }
  }

  private enqueue(job: () => Promise<LoadState>): Promise<LoadState> {
    const next = this.tail.then(job, job);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async counts(): Promise<number[]> {
    const out: number[] = [];
    for (const h of this.holders) out.push(num((await this.o.store.all(holderCount(h.ownerCharId, h.holderId))).rows[0]?.[0]));
    return out;
  }

  /** nothing stays loaded. */
  private tooMany(total: number): LoadState {
    for (const idx of [...this.loaded]) this.drop(idx);
    return this.set({ state: 'too_many', total });
  }

  private drop(idx: number): void {
    if (!this.loaded.delete(idx)) return;
    this.o.send({ type: 'holder-drop', holder: idx });
  }

  private gen(): number { return this.o.nextGen ? this.o.nextGen() : ++this.counter; }

  private startProgress(total: number): (n: number) => void {
    let done = 0;
    const report = (): void => {
      this.o.onProgress?.(done, total);
      this.set({ state: 'loading', loaded: done, total });
    };
    report();
    return n => { done += n; report(); };
  }

  /** Closes the load in the Worker, also after a failure (the partial holder is dropped, so no half holder stays). */
  private endLoad(gen: number): void {
    const end: LoadEndMsg = { type: 'load-end', gen };
    if (this.anchor !== null) end.anchor = this.anchor;
    this.o.send(end);
  }

  private async sendHolder(h: LoaderHolder, gen: number, progress: (n: number) => void, epoch: number): Promise<void> {
    if (this.epoch !== epoch) throw new EngineReset();
    this.loaded.add(h.idx);
    try {
      for await (const page of this.o.store.pages(holderRows(h.ownerCharId, h.holderId))) {
        if (this.epoch !== epoch) throw new EngineReset(); // the page was read from the store, but the engine it was for is gone
        if (page.rows.length === 0) continue;
        this.o.send(this.chunk(h.idx, gen, page.rows));
        progress(page.rows.length);
      }
    } catch (e) {
      this.drop(h.idx);
      throw e;
    }
  }

  private chunk(holder: number, gen: number, rows: SqlValue[][]): HolderChunkMsg {
    const n = rows.length;
    const corp = this.holders.find((h) => h.idx === holder)?.corp;
    const labels: string[] = [];
    const c: HolderChunkMsg = {
      type: 'holder-chunk', gen, holder,
      itemId: new Float64Array(n), typeId: new Int32Array(n), quantity: new Float64Array(n), locationId: new Float64Array(n), rootId: new Float64Array(n),
      rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: [], bits: new Uint8Array(n), depth: new Uint8Array(n), names: [],
    };
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      c.itemId[i] = num(r[0]); c.typeId[i] = num(r[1]); c.quantity[i] = num(r[2]); c.locationId[i] = num(r[3]); c.rootId[i] = num(r[4]);
      const rt = ROOT_TYPES.indexOf(String(r[5]));
      c.rootType[i] = rt < 0 ? ROOT_TYPES.length - 1 : rt;
      const label = String(r[6]);
      const key = corp ? `${holder}|${label}` : label; // the flag table of a corporation holder is its own
      let f = this.flags.get(key);
      if (f === undefined) {
        f = this.flags.size; this.flags.set(key, f); c.flagNames.push(label);
        labels.push(corp?.flagLabels.get(label) ?? '');
      }
      c.flag[i] = f;
      c.bits[i] = (num(r[7]) ? BIT_SINGLETON : 0) | (num(r[8]) ? BIT_COPY : 0);
      c.depth[i] = Math.min(255, num(r[9]));
      if (typeof r[10] === 'string' && r[10] !== '') c.names.push([i, r[10]]);
    }
    if (labels.some((l) => l !== '')) c.flagLabels = labels;
    return c;
  }

  private set(s: LoadState): LoadState {
    this.state = s;
    this.o.onState?.(s);
    return s;
  }
}
