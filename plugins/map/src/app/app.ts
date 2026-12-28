// The main page's brain: reads the pack, decodes it, registers the service handlers, owns the layer store and its one expiry timer, and reports its state in
// data-* attributes on the root (the test mode and the page's own checks read them). It draws nothing itself (the views do).
import type { EveCyno } from '@eve-cyno/plugin-api';
import { decodePack } from '../data/pack.js';
import type { Universe } from '../data/universe.js';
import { adjacency, parseJumpBridges } from '../logic/jumpbridges.js';
import type { SkippedLine } from '../logic/jumpbridges.js';
import { LayerStore } from '../logic/layers.js';
import { ConnectionStore } from '../logic/connections.js';
import { buildBorders } from '../logic/borders.js';
import type { Borders } from '../logic/borders.js';
import { registerHandlers } from '../service/handlers.js';
import { parsePrefs, PREFS_KEY } from './prefs.js';

const PACK = 'sde.universe';
export const WATCH_MS = 10_000;
export const JB_SETTING = 'jumpBridges';
export const SHORTCUTS_SETTING = 'clickShortcuts';
export const ANIMATE_SETTING = 'animateMap';
/** The user's jump bridge network as the setting `jumpBridges` describes it, parsed against the loaded universe. */
export interface Bridges { edges: [number, number][]; adj: Map<number, number[]>; skipped: SkippedLine[] }
const RETRY_MS = [1000, 3000, 10_000];
const NO_BRIDGES: Bridges = { edges: [], adj: new Map(), skipped: [] };
type Root = { dataset: Record<string, string | undefined> };

export class MapApp {
  universe: Universe | null = null;
  store: LayerStore | null = null;
  /** Wormhole connections pushed by built-in or first-party consumers (contract 1.3.0); in memory only, built with the store. */
  connections: ConnectionStore | null = null;
  /** Border gates per region, built once per decoded universe (null until ready). */
  borders: Borders | null = null;
  bridges: Bridges = NO_BRIDGES;
  /** Which hops of the user's route (the route panel's result) are jump bridges; set by the panel just before it stores the route layer. */
  routeBridges: readonly boolean[] | null = null;
  /** The same for the wormhole hops of the route on show (per hop of the drawn path), and the Thera jumps as pairs of exits ("via Thera"). */
  routeWormholes: readonly boolean[] | null = null;
  routeVias: readonly (readonly [number, number])[] = [];
  /** The owners whose connections source is hidden in the Layers panel (set by it); a route search leaves their connections out. */
  hiddenSources: ReadonlySet<string> = new Set();
  private bridgeText = '';
  private shortcuts = true;   // the clickShortcuts setting; on until a read says otherwise
  private shortcutSeq = 0;
  private animate = true;     // the animateMap setting; on until a read says otherwise
  private animateSeq = 0;
  private bridgeSeq = 0;      // the number of the newest settings read
  private bridgeApplied = 0;  // the number of the read whose text is in use: an older answer never replaces it
  private cancelRetry: (() => void) | null = null;
  private disposed = false;
  private readonly api: EveCyno;
  private readonly root: Root;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private readonly listeners: (() => void)[] = [];
  private cancelTimer: (() => void) | null = null;
  private inflight: Promise<void> | null = null;
  private seq = 0;   // the newest load wins: a slow older one is dropped

  constructor(deps: { api: EveCyno; root: HTMLElement; now?: () => number; schedule?: (fn: () => void, ms: number) => () => void; doc?: Pick<Document, 'addEventListener' | 'visibilityState'>; watch?: (fn: () => void, ms: number) => () => void }) {
    this.api = deps.api;
    this.root = deps.root as unknown as Root;
    this.now = deps.now ?? Date.now;
    this.schedule = deps.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
    this.root.dataset.state = 'loading';
    // A timer is no clock: a machine that slept or a wall clock set forward leaves the expiry timer pending (or throttled in a hidden view). When the page is shown again
    // the store is swept and the timer re-armed from the clock.
    const doc = deps.doc ?? (typeof document === 'undefined' ? undefined : document);
    // The watchdog exists for a map that stays visible across a sleep, so it does not run while the page is hidden (a hidden page, suspended or not, wakes for nothing every 10 s):
    // the show refreshes the store and starts it again.
    this.watchFn = deps.watch ?? ((fn, ms) => { const t = setInterval(fn, ms); (t as { unref?: () => void }).unref?.(); return () => clearInterval(t); });
    doc?.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'hidden') { this.stopWatch?.(); this.stopWatch = null; return; }
      this.refresh();
      this.armWatch();
    });
    if (doc?.visibilityState !== 'hidden') this.armWatch();
  }
  private watchFn: (fn: () => void, ms: number) => () => void = () => () => undefined;
  /** A coarse watchdog compares the wall clock with the time that should have passed and sweeps when it jumped (a sleep, a clock set forward), whatever the monotonic expiry timer says. */
  private armWatch(): void {
    if (this.stopWatch || this.disposed) return;
    let last = this.now();
    this.stopWatch = this.watchFn(() => { const at = this.now(), gap = at - last; last = at; if (Math.abs(gap - WATCH_MS) > WATCH_MS) this.refresh(); }, WATCH_MS);
  }
  private stopWatch: (() => void) | null = null;

  /** Drops what expired by the clock (not by the timer) and re-arms the timer. */
  refresh(): void { this.store?.expire(); this.sync(); }

  onChange(fn: () => void): void { this.listeners.push(fn); }
  private changed(): void { for (const fn of this.listeners) fn(); }

  /** The load in flight (pack -> decode -> store), or null. A service call that arrives while it runs waits for it (see registerHandlers). */
  loading(): Promise<void> | null { return this.inflight; }

  /** The load starts first, so a call held by the host and delivered inside registerHandlers already finds it in flight and waits; a call
   *  answers `unavailable` only after a load has failed. */
  async start(): Promise<void> {
    const { services, data } = this.api;
    const first = this.load();
    if (services) registerHandlers(services, { store: () => this.store, universe: () => this.universe, loading: () => this.loading(), jumpBridges: () => this.bridges.adj, connections: () => this.connections,
      // Only the two route rules leave the saved prefs: a handler never sees the saved ends.
      rules: async () => {
        let raw: unknown = null;
        try { raw = await this.api.storage.get({ key: PREFS_KEY }); } catch { /* the defaults: nothing avoided, Zarzakh closed */ }
        const { avoid, throughZarzakh } = parsePrefs(raw).route;
        return { avoid, throughZarzakh };
      } });
    if (data) data.onPackChanged(() => { void this.load(); });
    const { settings } = this.api;
    if (settings) {
      settings.onChanged(c => { if (c.key === JB_SETTING) void this.readBridges(); else if (c.key === SHORTCUTS_SETTING) void this.readShortcuts(); else if (c.key === ANIMATE_SETTING) void this.readAnimate(); });
      void this.readBridges();
    }
    await first;
  }

  /** The clickShortcuts setting: Ctrl/Shift clicks act as shortcuts and the menu shows their hints. Only `false` turns it off. */
  shortcutsOn(): boolean { return this.shortcuts; }
  /** The animateMap setting ("Animate the map"): with the motion level Full it lets the follow ring play. Only `false` turns it off. */
  animateMapOn(): boolean { return this.animate; }
  private async readAnimate(): Promise<void> {
    const mine = ++this.animateSeq;
    let v: unknown;
    try { v = (await this.api.settings.get())?.[ANIMATE_SETTING]; } catch { return; }
    if (mine !== this.animateSeq || this.disposed) return;
    this.animate = v !== false;
  }
  /** A change of clickShortcuts: one read of the setting; a failed read keeps the value in use; the newest answer wins. */
  private async readShortcuts(): Promise<void> {
    const mine = ++this.shortcutSeq;
    let v: unknown;
    try { v = (await this.api.settings.get())?.[SHORTCUTS_SETTING]; } catch { return; }
    if (mine !== this.shortcutSeq || this.disposed) return;
    this.shortcuts = v !== false;
  }

  /** Reads the jump bridge text from the plugin settings (the user edits it in Settings), then parses it. An answer older than the one applied is dropped (reads can finish out of order);
   *  an odd value is no bridges; a read that fails keeps the network that is loaded and is tried again after 1, 3 and 10 s. */
  private async readBridges(attempt = 0): Promise<void> {
    const mine = ++this.bridgeSeq;
    this.cancelRetry?.(); this.cancelRetry = null;
    let text: string;
    let sc = true;
    try { const all = await this.api.settings.get(); const v = all?.[JB_SETTING]; text = typeof v === 'string' ? v : ''; sc = all?.[SHORTCUTS_SETTING] !== false; if (this.animateSeq === 0) this.animate = all?.[ANIMATE_SETTING] !== false; }
    catch {
      const wait = RETRY_MS[attempt];
      if (wait !== undefined && mine === this.bridgeSeq) this.cancelRetry = this.schedule(() => { this.cancelRetry = null; void this.readBridges(attempt + 1); }, wait);
      return;
    }
    if (mine < this.bridgeApplied || this.disposed) return;   // a newer read has been applied already
    this.bridgeApplied = mine;
    if (this.shortcutSeq === 0) this.shortcuts = sc;   // a change event that already read the setting is newer than this start-up read
    this.bridgeText = text;
    this.parseBridges();
    this.changed();
  }
  private parseBridges(): void {
    const u = this.universe;
    if (!u || this.bridgeText.trim() === '') { this.bridges = NO_BRIDGES; return; }
    const r = parseJumpBridges(this.bridgeText, u);
    this.bridges = { edges: r.edges, adj: adjacency(r.edges), skipped: r.skipped };
  }

  private load(): Promise<void> {
    const p = this.run();
    this.inflight = p;
    void p.finally(() => { if (this.inflight === p) this.inflight = null; });
    return p;
  }

  private async run(): Promise<void> {
    const mine = ++this.seq;
    const d = this.root.dataset;
    try {
      if (!this.api.data) throw { code: 'unavailable' };
      const pack = await this.api.data.getPack({ id: PACK });
      const universe = decodePack(pack.bytes, pack.version);
      if (mine !== this.seq) return;
      this.cancelTimer?.(); this.cancelTimer = null;
      const store = new LayerStore(universe, this.now, undefined, (a, b) => this.bridges.adj.get(a)?.includes(b) ?? false, (a, b) => this.connections?.hopUsable(a, b) ?? false);
      store.onChange(() => { this.sync(); this.changed(); });
      const connections = new ConnectionStore(universe, this.now);
      connections.onChange(() => this.changed());
      this.universe = universe; this.store = store; this.connections = connections; this.borders = buildBorders(universe);
      this.parseBridges();
      d.state = 'ready'; delete d.error; d.systems = String(universe.count); d.drawn = String(universe.drawnCount);
      d.pack = pack.version; d.epoch = store.epoch;
      this.sync();
    } catch (e) {
      if (mine !== this.seq) return;
      this.cancelTimer?.(); this.cancelTimer = null;
      this.universe = null; this.store = null; this.connections = null; this.borders = null; this.bridges = NO_BRIDGES;
      d.state = 'error'; d.error = String((e as { code?: unknown } | null)?.code ?? 'internal');
      // Nothing of the old store may outlive it: a real DOMStringMap would write "undefined" for an undefined value, so the keys are deleted.
      for (const k of ['epoch', 'systems', 'drawn', 'markers', 'pack']) delete d[k];
    }
    this.changed();
  }

  /** Tears the app down without a page unload: the expiry timer, the listeners, and any load still in flight (it is dropped when it lands). */
  dispose(): void {
    this.seq++;
    this.cancelTimer?.(); this.cancelTimer = null;
    this.stopWatch?.(); this.stopWatch = null;
    this.listeners.length = 0;
    this.store = null; this.connections = null; this.universe = null; this.borders = null; this.bridges = NO_BRIDGES; this.bridgeSeq++; this.disposed = true; this.cancelRetry?.(); this.cancelRetry = null;
  }

  // Marker count and the one expiry timer, after every store change.
  private sync(): void {
    const s = this.store; if (!s) return;
    let n = 0; for (const _ of s.markers()) n++;
    this.root.dataset.markers = String(n);
    this.cancelTimer?.(); this.cancelTimer = null;
    const next = s.nextExpiry();
    if (next !== null) this.cancelTimer = this.schedule(() => { this.cancelTimer = null; s.expire(); this.sync(); }, Math.max(0, next - this.now()));
  }
}
