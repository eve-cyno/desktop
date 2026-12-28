// The map's saved view state (`eveCyno.storage` key `ui:v1`): which view, region, distance centre, list or graph on the Regions tab, the hidden layers, the kind and tag filters, the route form (from, to, mode, avoid list, the jump bridge switch).
// Whatever is stored is untrusted on the way back in: parsePrefs rebuilds the object field by field and falls back to the default of any field that is wrong.
import type { StorageNamespace } from '@eve-cyno/plugin-api';
import type { MarkerKind, RouteMode } from '../contract/types.js';
import { LIMITS, STR } from '../logic/limits.js';

export type ViewKind = 'universe' | 'regions' | 'region' | 'distance';
/** How the Regions tab shows the regions: the list (the default) or the graph. */
export type RegionsMode = 'list' | 'graph';
export interface UiPrefs {
  v: 1; view: ViewKind; regionId: number | null; distance: { center: number | null; jumps: number }; regionsMode: RegionsMode;
  hidden: string[]; kinds: MarkerKind[] | null; tags: string[] | null;
  route: { from: number | null; to: number | null; mode: RouteMode; avoid: number[]; useJb: boolean; throughZarzakh: boolean };
  /** The followed character (the Characters box): the vault id, or none, and whether Active mode is on. */
  follow: { characterId: number | null; mode: 'char' | 'active' };
  /** Send to EVE (the route panel): the characters ticked as targets (at most 20) and the every-jump switch. */
  send: { characterIds: number[]; every: boolean };
}
export const PREFS_KEY = 'ui:v1';
export const HIDDEN_MAX = 256, TAGS_MAX = 64;

/** Which of the three filter fields the user changed by hand before the saved prefs arrived. */
export interface Touched { hidden: boolean; kinds: boolean; tags: boolean }
export interface FilterFields { hidden: string[]; kinds: MarkerKind[] | null; tags: string[] | null }
/** A late prefs load never overwrites what the user did meanwhile: hidden layers are the union (stored first, then current, newest kept); a touched kind or tag filter keeps the current value, an untouched one takes the stored value. */
export function mergeLate(current: FilterFields, late: FilterFields, touched: Touched): FilterFields {
  const hidden = touched.hidden ? [...new Set([...late.hidden, ...current.hidden])].slice(-HIDDEN_MAX) : late.hidden;
  return { hidden, kinds: touched.kinds ? current.kinds : late.kinds, tags: touched.tags ? current.tags : late.tags };
}
const VIEWS: readonly ViewKind[] = ['universe', 'regions', 'region', 'distance'];
const KINDS: readonly MarkerKind[] = ['report', 'hostile', 'friendly', 'ping', 'status', 'info'];
const KEY_MAX = 200;   // a layer key is a JSON pair of a plugin id and a layer id (at most 32)

export function defaultPrefs(): UiPrefs {
  return { v: 1, view: 'universe', regionId: null, distance: { center: null, jumps: 5 }, regionsMode: 'list', hidden: [], kinds: null, tags: null,
    route: { from: null, to: null, mode: 'fastest', avoid: [], useJb: true, throughZarzakh: false }, follow: { characterId: null, mode: 'char' }, send: { characterIds: [], every: false } };
}

const obj = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? x as Record<string, unknown> : {});
const sysId = (x: unknown): number | null => (typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 99_999_999 ? x : null);
/** A character id: a positive safe integer (what the vault holds), else none. */
const charId = (x: unknown): number | null => (typeof x === 'number' && Number.isSafeInteger(x) && x >= 1 ? x : null);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

export function parsePrefs(raw: unknown): UiPrefs {
  const d = defaultPrefs(), r = obj(raw);
  if (r.v !== 1) return d;
  const regionId = sysId(r.regionId);
  let view = VIEWS.includes(r.view as ViewKind) ? r.view as ViewKind : d.view;
  if (view === 'region' && regionId === null) view = 'universe';
  const dist = obj(r.distance);
  const jumps = typeof dist.jumps === 'number' && Number.isInteger(dist.jumps) && dist.jumps >= 1 && dist.jumps <= LIMITS.withinMaxJumps ? dist.jumps : d.distance.jumps;
  const hidden = [...new Set(list(r.hidden).filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= KEY_MAX))].slice(-HIDDEN_MAX);
  const kinds = [...new Set(list(r.kinds).filter((k): k is MarkerKind => KINDS.includes(k as MarkerKind)))];
  const tags = [...new Set(list(r.tags).filter((t): t is string => typeof t === 'string' && t.length > 0 && t.length <= STR.tag))].slice(0, TAGS_MAX);
  const route = obj(r.route);
  const avoid = [...new Set(list(route.avoid).map(sysId).filter((x): x is number => x !== null))].slice(0, LIMITS.avoid);
  return { v: 1, view, regionId, distance: { center: sysId(dist.center), jumps }, regionsMode: r.regionsMode === 'graph' ? 'graph' : 'list', hidden,
    kinds: Array.isArray(r.kinds) && kinds.length ? kinds : null, tags: Array.isArray(r.tags) && tags.length ? tags : null,
    route: { from: sysId(route.from), to: sysId(route.to), mode: route.mode === 'safest' ? 'safest' : 'fastest', avoid, useJb: route.useJb !== false, throughZarzakh: route.throughZarzakh === true },
    follow: { characterId: charId(obj(r.follow).characterId), mode: obj(r.follow).mode === 'active' ? 'active' : 'char' },
    send: { characterIds: [...new Set(list(obj(r.send).characterIds).map(charId).filter((x): x is number => x !== null))].slice(0, 20), every: obj(r.send).every === true } };
}

const DEBOUNCE_MS = 500;

export class Prefs {
  private pending: UiPrefs | null = null;
  private cancel: (() => void) | null = null;
  private chain: Promise<void> = Promise.resolve();
  private settled = false;

  constructor(private readonly storage: Pick<StorageNamespace, 'get' | 'set'>,
    private readonly schedule: (fn: () => void, ms: number) => () => void = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }) {}

  /** True once load() has finished (with the stored state or the defaults). */
  get loaded(): boolean { return this.settled; }

  /** Never rejects: storage that fails or holds rubbish gives the defaults. */
  async load(): Promise<UiPrefs> {
    try { return parsePrefs(await this.storage.get({ key: PREFS_KEY })); } catch { return defaultPrefs(); } finally { this.settled = true; }
  }

  /** One write, 500 ms after the last call. */
  save(p: UiPrefs): void {
    if (!this.settled) return;   // before the stored state is read, what the page holds is only defaults: writing them would erase the stored state
    this.pending = p;
    this.cancel?.();
    this.cancel = this.schedule(() => { this.cancel = null; void this.write(); }, DEBOUNCE_MS);
  }

  /** Saves and writes at once. For a change the user made on purpose (a layer hidden, a filter, a view): the app may quit within the debounce, and neither the timer nor the
   *  page's pagehide is guaranteed to run before the host exits. The write is one message to the host, which flushes its side on the way out. */
  saveNow(p: UiPrefs): void { this.save(p); void this.flush(); }

  /** Writes what is waiting now (the page is going away, or a test wants the write). */
  async flush(): Promise<void> {
    this.cancel?.(); this.cancel = null;
    await this.write();
  }

  private write(): Promise<void> {
    const p = this.pending; this.pending = null;
    if (!p) return this.chain;
    this.chain = this.chain.then(async () => {
      try { await this.storage.set({ key: PREFS_KEY, value: p }); } catch { if (!this.pending) this.pending = p; }   // kept for the next save or flush
    });
    return this.chain;
  }
}
