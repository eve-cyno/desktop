// Prices of the open fit. With the setting `showPrices` on, the items of ONE fit go to the data API's
// `appraise_items` as `Name xN` lines: names and counts, never the fit's name, description, owner, source, a character or a skill. The answer is page memory (a small
// cache by the items); nothing is stored. The same prices feed `solve` for ties (the `[typeId, isk]` pairs). Requests wait for 1 s of quiet, so typing does not spend the
// keyless limit; an unavailable answer is not asked again for a minute.
import type { AppraiseOutcome } from '../adapters/dataapi.js';
import type { EngineFit } from '../engine/types.js';

/** Control characters and line separators (written as a string: a literal U+2028 in a regex literal breaks the compiled file). */
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g');
export const PRICE_DEBOUNCE_MS = 1000;
const RETRY_MS = 60_000;
const CACHE_MAX = 50;
/** The API takes at most 512 pairs (`FitSolveOptions.prices`). */
const PAIRS_MAX = 512;

export type PriceState =
  | { kind: 'off' } | { kind: 'loading' } | { kind: 'unavailable' }
  | { kind: 'ready'; total: number; unpriced: number; pairs: Array<[typeId: number, isk: number]>; /** the name the answer gives its figure ("ESI average prices"); absent when it gives none */ source?: string };

export interface PriceItem { typeId: number; qty: number }

/** The item types of a fit and how many of each: the hull, every module, a charge per loaded module, drones and cargo by quantity, implants. A type id once. */
export function priceItems(fit: EngineFit): PriceItem[] {
  const counts = new Map<number, number>();
  const add = (typeId: number, n: number): void => { if (n > 0) counts.set(typeId, (counts.get(typeId) ?? 0) + n); };
  add(fit.hullTypeId, 1);
  for (const m of fit.modules) { add(m.typeId, 1); if (m.chargeTypeId !== undefined) add(m.chargeTypeId, 1); }
  for (const d of fit.drones) add(d.typeId, d.quantity);
  for (const c of fit.cargo) add(c.typeId, c.quantity);
  for (const i of fit.implants) add(i, 1);
  return [...counts].map(([typeId, qty]) => ({ typeId, qty }));
}

/** One line is `Name xN`. A name never carries a line break or a control character (it could add a line to the request); an item without a name is left out. */
export function priceLines(items: PriceItem[], names: ReadonlyMap<number, string>): string[] {
  const out: string[] = [];
  for (const it of items) {
    const name = names.get(it.typeId)?.replace(CONTROL, ' ').trim();
    if (name !== undefined && name !== '') out.push(`${name} x${it.qty}`);
  }
  return out;
}

export interface PricesDeps {
  clock: { now(): number; setTimeout(fn: () => void, ms: number): number; clearTimeout(h: number | undefined): void };
  /** The `showPrices` setting, read at each call. */
  enabled(): boolean;
  appraise(lines: string[]): Promise<AppraiseOutcome>;
  itemInfo(typeIds: number[]): Promise<ReadonlyMap<number, { name: string }>>;
}
export interface Prices {
  /** The price of this fit for the rail: what is known now. A fit not known yet is `loading`, and its request starts after the debounce; `onChange` tells when it is in. */
  state(fit: EngineFit): PriceState;
  /** The price of this fit now (Compare columns): asks at once when it is not known. Never rejects. */
  get(fit: EngineFit): Promise<PriceState>;
  /** The `[typeId, isk]` pairs for `solve` (ties): the fit's priced items; empty when there is no price. */
  pairs(fit: EngineFit): Promise<Array<[number, number]>>;
  onChange(fn: () => void): () => void;
  /** The setting changed: every view asks again. */
  notify(): void;
  stop(): void;
}

export function createPrices(deps: PricesDeps): Prices {
  const { clock } = deps;
  const cache = new Map<string, { state: Exclude<PriceState, { kind: 'off' | 'loading' }>; at: number }>();
  const inflight = new Map<string, Promise<PriceState>>();
  const listeners = new Set<() => void>();
  const names = new Map<number, string>();
  let timer: number | undefined; let wanted: { key: string; fit: EngineFit } | null = null;
  let stopped = false;
  const emit = (): void => { for (const f of [...listeners]) f(); };

  const known = (key: string): PriceState | null => {
    const c = cache.get(key);
    if (c === undefined) return null;
    if (c.state.kind === 'unavailable' && clock.now() - c.at >= RETRY_MS) { cache.delete(key); return null; }
    return c.state;
  };

  async function run(key: string, fit: EngineFit): Promise<PriceState> {
    const items = priceItems(fit);
    let state: PriceState;
    try {
      const need = items.map((i) => i.typeId).filter((id) => !names.has(id));
      if (need.length > 0) for (const [id, info] of await deps.itemInfo(need)) names.set(id, info.name);
      const lines = priceLines(items, names);
      const a = await deps.appraise(lines);
      if (a.kind !== 'priced') state = { kind: 'unavailable' };
      else {
        const unit = new Map(a.units.map((u) => [u.name, u.unit]));
        const pairs: Array<[number, number]> = [];
        for (const it of items) {
          const p = unit.get(names.get(it.typeId) ?? '');
          if (p !== undefined && pairs.length < PAIRS_MAX) pairs.push([it.typeId, p]);
        }
        state = { kind: 'ready', total: a.total, unpriced: a.unpriced, pairs, ...(a.source === undefined ? {} : { source: a.source }) };
      }
    } catch { state = { kind: 'unavailable' }; }
    if (stopped || !deps.enabled()) return { kind: 'off' };
    cache.set(key, { state, at: clock.now() });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    return state;
  }
  function start(key: string, fit: EngineFit): Promise<PriceState> {
    let p = inflight.get(key);
    if (p === undefined) {
      p = run(key, fit).finally(() => { inflight.delete(key); });
      inflight.set(key, p);
    }
    return p;
  }
  const keyOf = (fit: EngineFit): string => JSON.stringify(priceItems(fit));
  function disabled(): boolean {
    if (deps.enabled()) return false;
    cache.clear(); names.clear(); wanted = null; clock.clearTimeout(timer); timer = undefined;       // nothing is kept while the setting is off
    return true;
  }

  return {
    state(fit) {
      if (disabled()) return { kind: 'off' };
      const key = keyOf(fit);
      const k = known(key);
      if (k !== null) return k;
      if (inflight.has(key)) return { kind: 'loading' };
      if (wanted?.key !== key) {
        clock.clearTimeout(timer);
        wanted = { key, fit: structuredClone(fit) };
        timer = clock.setTimeout(() => {
          timer = undefined; const w = wanted; wanted = null;
          if (w !== null && !stopped && deps.enabled()) void start(w.key, w.fit).then(() => { if (!stopped) emit(); });
        }, PRICE_DEBOUNCE_MS);
      }
      return { kind: 'loading' };
    },
    async get(fit) {
      if (disabled()) return { kind: 'off' };
      const key = keyOf(fit);
      return known(key) ?? await start(key, structuredClone(fit));
    },
    async pairs(fit) {
      const s = await this.get(fit);
      return s.kind === 'ready' ? s.pairs.map((p) => [p[0], p[1]] as [number, number]) : [];
    },
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    notify: emit,
    stop() { stopped = true; clock.clearTimeout(timer); timer = undefined; listeners.clear(); },
  };
}
