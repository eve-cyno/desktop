// The overlays the main page owns: one per client (keyed by character key) or login window (`login:1`..), at most LIMITS.slots of them.
// The decisions are in logic/ (loginKeys, planApply, targetRect, cascadeSpot); this class only holds the host ids and talks to the host and the bus.
//
// Layout delivery. The host refuses a WHOLE main-page `setBounds` batch when one slot would be clipped (a hover-zoomed overlay does that), so a layout
// is delivered as a bus `place {overlayKey, bounds}` to each overlay page, which applies its own base (shrinking the slot first). `apply` is therefore
// one `place` per overlay that is not at its target: NOT atomic, by design. The main page's `setBounds` is not used at all; a new overlay is created with
// its bounds (create takes them).
import type { OverlaysNamespace } from '@eve-cyno/plugin-api';
import { isToOverlay, type ToOverlay } from '../bus.js';
import { isCharKey, isOtherKey, isOverlayKey, otherKey } from '../logic/ids.js';
import { cascadeSpot, loginKeys, planApply, targetRect } from '../logic/layout.js';
import { LIMITS } from '../logic/limits.js';
import type { CharKey, DisplayLite, OverlayKey, Rect, Size, WindowLite } from '../logic/types.js';
import { askAgain, isLimited, jitter, RATE_BACKOFF_MS } from './retry.js';
import type { Timers } from './visibility.js';

export interface OverlayEntry {
  key: OverlayKey;
  id: number; // the host's overlay id
  windowId: number | null; // the window it shows now; null = no window holds the key (the page says "closed")
  bounds: Rect; // the base rect the overlay is at, as far as the main page knows (create result, our last `place`, the page's `placed`)
  visible: boolean;
  gone: number; // 0 while the window is there; else a counter value from when it left (oldest = evicted first)
  bind: string; // the last bind sent, to send again only on change
  label: string | null; // an `other:` overlay's name band text (the window class and its place); null for the other kinds
  hidden: boolean; // its window has been gone for the grace period: not shown (the entry stays so it can re-bind, and it can be evicted)
  timer: unknown; // the grace timer while the window is gone
}
/** How long an overlay whose window is gone stays visible (covers a client restart). */
export const GONE_GRACE_MS = 45_000;
export interface SyncCtx {
  layout: Record<string, Rect>; // the current scope's layout
  displays: DisplayLite[]; // the primary display FIRST (new overlays cascade on displays[0])
  sizeOf(key: OverlayKey): Size; // the overlay size of the profile for a new overlay
  names: Record<CharKey, string>;
  /** Whether a new overlay for this key/window should show now (the hide rules); a new overlay that should not is hidden at once. Default: shown. */
  visible?(key: OverlayKey, windowId: number): boolean;
  /** Row 2: the profile's `other.show`. Off (default) = no overlay for a window of another program, and the ones open are closed. */
  others?: boolean;
}
export interface SyncResult { created: { key: OverlayKey; bounds: Rect; seeded: boolean }[]; closed: OverlayKey[] }

const rank = (k: string): number => (k.startsWith('login:') ? 1 : isOtherKey(k) ? 2 : 0);
const FAR: Rect = { x: -1e9, y: -1e9, width: 1, height: 1 }; // "not where it should be", whatever the target

/** The `other` windows that can have an overlay, in key order: those the host gave a `windowClass` (a plugin that can send data out never gets one, so it draws nothing), grouped by the lowercased class, each group numbered by window id. */
function otherWindows(windows: readonly WindowLite[]): Map<OverlayKey, { w: WindowLite; label: string }> {
  const out = new Map<OverlayKey, { w: WindowLite; label: string }>();
  const seen = new Map<string, number>();
  for (const w of [...windows].sort((a, b) => a.id - b.id)) {
    if (w.kind !== 'other' || typeof w.windowClass !== 'string' || w.windowClass === '') continue;
    const cls = w.windowClass.toLowerCase();
    const n = (seen.get(cls) ?? 0) + 1;
    if (n > LIMITS.overlays) continue;
    seen.set(cls, n);
    out.set(otherKey(w.windowClass, n), { w, label: n === 1 ? w.windowClass : `${w.windowClass} ${n}` }); // the class only: a title never reaches a plugin and is never read
  }
  return out;
}

/** The windows an overlay can show: one per character key (the lowest window id), one per login window (login:N in window-id order), and with `others` one per window of another program (other:<class hash>:N). */
export function keyedWindows(windows: readonly WindowLite[], others = false): Map<OverlayKey, WindowLite> {
  const out = new Map<OverlayKey, WindowLite>();
  for (const w of [...windows].sort((a, b) => a.id - b.id)) if (w.kind === 'client' && w.key !== null && isCharKey(w.key) && !out.has(w.key)) out.set(w.key, w);
  const logins = loginKeys(windows as WindowLite[]);
  for (const w of [...windows].sort((a, b) => a.id - b.id)) {
    const k = logins.get(w.id);
    if (w.kind === 'login' && k !== undefined && isOverlayKey(k)) out.set(k, w);
  }
  if (others) for (const [k, v] of otherWindows(windows)) out.set(k, v.w);
  return out;
}

/** The label of each `other:` overlay: the window class, plus the place when a class has a second window ("obs", "obs 2"). */
export function otherLabels(windows: readonly WindowLite[]): Map<OverlayKey, string> {
  return new Map([...otherWindows(windows)].map(([k, v]) => [k, v.label]));
}

export class OverlaySet {
  private map = new Map<OverlayKey, OverlayEntry>();
  private chain: Promise<unknown> = Promise.resolve();
  private seq = 0;

  private readonly clock: Timers<unknown>;
  private readonly graceMs: number;
  private readonly onChange: () => void;
  private readonly onGone: (key: OverlayKey) => void;

  constructor(private eve: { overlays: Pick<OverlaysNamespace, 'create' | 'close' | 'update' | 'raise' | 'setBounds'> }, private send: (m: ToOverlay) => void,
    opts: { timers?: Timers<unknown>; graceMs?: number; onChange?: () => void; onGone?: (key: OverlayKey) => void } = {}) {
    this.clock = opts.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) };
    this.graceMs = opts.graceMs ?? GONE_GRACE_MS;
    this.onChange = opts.onChange ?? ((): void => {});
    this.onGone = opts.onGone ?? ((): void => {});
  }

  get size(): number { return this.map.size; }
  has(key: OverlayKey): boolean { return this.map.has(key); }
  get(key: OverlayKey): OverlayEntry | undefined { return this.map.get(key); }
  keys(): OverlayKey[] { return [...this.map.keys()]; }
  entries(): OverlayEntry[] { return [...this.map.values()]; }
  /** The page told us (`placed`) where its overlay is now. */
  noteBounds(key: OverlayKey, r: Rect): void { const e = this.map.get(key); if (e !== undefined) e.bounds = { x: r.x, y: r.y, width: r.width, height: r.height }; }

  /** The host moved an overlay (`onMoved`): its rect here follows. Returns false when the id is not ours. */
  noteBoundsById(id: number, r: Rect): boolean {
    for (const e of this.map.values()) if (e.id === id) { e.bounds = { x: r.x, y: r.y, width: r.width, height: r.height }; return true; }
    return false;
  }

  /** The host closed an overlay (or its page crashed): forget it. Returns its key, or null when it was not ours (or we closed it ourselves). */
  dropById(id: number): OverlayKey | null {
    for (const e of this.map.values()) if (e.id === id) { this.map.delete(e.key); if (e.timer !== null) { this.clock.clear(e.timer); e.timer = null; } this.onGone(e.key); return e.key; }
    return null;
  }

  /** Brings the overlays in line with the window list: opens what is missing (at most LIMITS.slots; a stale one - its window gone - makes room, oldest first),
   *  closes login overlays that have no login window now, and points the rest at their windows. Calls queue up: one runs at a time. */
  sync(windows: readonly WindowLite[], ctx: SyncCtx): Promise<SyncResult> {
    return this.serial(() => this.doSync(windows, ctx));
  }

  /** Runs `job` after everything queued before it. `sync` and the badge overlays' opens and closes (app/badges.ts) share this one chain, so a badge create never
   *  runs between the steps of a sync (an eviction close, a thumbnail create). */
  serial<T>(job: () => Promise<T>): Promise<T> {
    const r = this.chain.then(job);
    this.chain = r.then(() => undefined, () => undefined);
    return r;
  }

  private async doSync(windows: readonly WindowLite[], ctx: SyncCtx): Promise<SyncResult> {
    const wanted = keyedWindows(windows, ctx.others === true);
    const labels = otherLabels(windows);
    const result: SyncResult = { created: [], closed: [] };
    for (const e of this.entries()) {
      if ((e.key.startsWith('login:') || isOtherKey(e.key)) && !wanted.has(e.key) && (e.key.startsWith('login:') || ctx.others !== true)) { await this.closeEntry(e); result.closed.push(e.key); }
    }
    for (const e of this.map.values()) {
      const w = wanted.get(e.key);
      e.label = labels.get(e.key) ?? e.label;
      if (w === undefined) {
        if (e.windowId !== null || e.gone === 0) e.gone = ++this.seq;
        e.windowId = null;
        if (e.timer === null && !e.hidden) e.timer = this.clock.set(() => { e.timer = null; e.hidden = true; this.onChange(); }, this.graceMs);
      } else {
        e.windowId = w.id; e.gone = 0;
        if (e.timer !== null) { this.clock.clear(e.timer); e.timer = null; }
        if (e.hidden) { e.hidden = false; this.onChange(); }
      }
    }
    const order = [...wanted].filter(([k]) => !this.map.has(k)).sort((a, b) => {
      const ra = rank(a[0]), rb = rank(b[0]);
      return ra !== rb ? ra - rb : a[1].id - b[1].id; // characters first, by window id; then login spots; then other programs (they share the 32 slots)
    });
    for (const [key, w] of order) {
      if (this.map.size >= LIMITS.slots) {
        let victim: OverlayEntry | undefined = this.entries().filter((e) => e.windowId === null).sort((a, b) => a.gone - b.gone)[0];
        // Characters come first: a character or login with no free slot takes the tile of the newest live other program (map order = creation order).
        if (victim === undefined && rank(key) < 2) victim = this.entries().filter((e) => isOtherKey(e.key)).pop();
        if (victim === undefined) break; // all 32 show a window: this client has no thumbnail (it still cycles and takes hotkeys)
        await this.closeEntry(victim);
        result.closed.push(victim.key);
      }
      const made = await this.open(key, w, ctx, labels.get(key) ?? null);
      if (made !== null) result.created.push(made);
    }
    return result;
  }

  private async open(key: OverlayKey, w: WindowLite, ctx: SyncCtx, label: string | null): Promise<SyncResult['created'][number] | null> {
    let bounds: Rect | null = null;
    let seeded = false;
    const want = Object.prototype.hasOwnProperty.call(ctx.layout, key) ? ctx.layout[key] : undefined;
    if (want !== undefined) bounds = targetRect(want, ctx.displays);
    if (bounds === null && want === undefined && ctx.displays.length > 0) { bounds = cascadeSpot(this.map.size, ctx.displays[0], ctx.sizeOf(key)); seeded = true; }
    try {
      // A create refused with `rate_limited` never ran in the host: asked again (retry.ts) rather than left to the next window event.
      const info = await askAgain(() => this.eve.overlays.create({ type: 'thumb', key, ...(bounds !== null ? { bounds } : {}) }), { sleep: (ms) => new Promise<void>((r) => { this.clock.set(r, ms); }) });
      const entry: OverlayEntry = { key, id: info.id, windowId: w.id, bounds: { ...info.bounds }, visible: info.visible, gone: 0, bind: '', label, hidden: false, timer: null };
      this.map.set(key, entry);
      if (ctx.visible !== undefined && !ctx.visible(key, w.id)) {
        entry.visible = false;
        try { await this.eve.overlays.update({ id: info.id, visible: false }); } catch { entry.visible = true; } // the next setVisible tries again
      }
      return { key, bounds: { ...info.bounds }, seeded }; // where it really is: the host may have used a remembered spot
    } catch { return null; } // refused or the page failed: the next sync tries again
  }

  private async closeEntry(e: OverlayEntry): Promise<void> {
    this.map.delete(e.key);
    if (e.timer !== null) { this.clock.clear(e.timer); e.timer = null; }
    try { await this.eve.overlays.close({ id: e.id }); } catch { /* already gone */ }
    this.onGone(e.key); // its badge overlay (if any) is closed with it by the host; BadgeSet forgets it
  }

  /** Sends `place` to the pages whose overlay is not at its target (the layout's rect fitted to the displays). `only` limits it to some keys; `force` sends even
   *  when the overlay is believed to be there (an overlay page that has just said hello may have missed the first one). Returns how many were sent. */
  apply(layout: Record<string, Rect>, displays: DisplayLite[], opts: { only?: ReadonlySet<OverlayKey>; force?: boolean } = {}): number {
    const overlays = this.entries().filter((e) => opts.only === undefined || opts.only.has(e.key)).map((e) => ({ id: e.id, key: e.key, bounds: opts.force === true ? FAR : e.bounds }));
    let n = 0;
    for (const batch of planApply({ overlays, layout, displays })) {
      for (const item of batch) {
        const e = this.entries().find((x) => x.id === item.id);
        if (e === undefined) continue;
        const m: ToOverlay = { t: 'place', overlayKey: e.key, bounds: { ...item.bounds } };
        if (!isToOverlay(m)) continue; // outside what the page accepts (32..4096 x 18..4096)
        this.send(m);
        e.bounds = { ...item.bounds };
        n++;
      }
    }
    return n;
  }

  /** Group follow: moves the listed overlays with ONE host `setBounds` batch (the dragged tile moves itself). Their rects here follow at once; a refused batch is
   *  not retried: the `place` at the end of the group edit puts every follower right. Returns false when the host refused. */
  async follow(rects: ReadonlyMap<OverlayKey, Rect>, badgeIdOf: (key: OverlayKey) => number | null = () => null): Promise<boolean> {
    const items: { id: number; bounds: Rect }[] = [];
    for (const [k, r] of rects) {
      const e = this.map.get(k);
      if (e === undefined) continue;
      const resized = e.bounds.width !== r.width || e.bounds.height !== r.height;
      e.bounds = { ...r };
      items.push({ id: e.id, bounds: { ...r } });
      const bid = resized ? badgeIdOf(k) : null; // a size change takes the Badges look's second overlay along, as the page does; a pure move needs no item (the host moves the child)
      if (bid !== null) items.push({ id: bid, bounds: { ...r } });
    }
    if (items.length === 0) return true;
    try { await this.eve.overlays.setBounds({ items }); return true; } catch { return false; }
  }

  /** `bind` for every overlay whose window or name changed since the last one (all of them with `force`). */
  sendBinds(names: Record<CharKey, string>, force = false): void {
    for (const e of this.map.values()) this.sendBind(e, names, force);
  }
  /** `bind` for one overlay, unconditionally (it said hello). */
  bindOne(key: OverlayKey, names: Record<CharKey, string>): void {
    const e = this.map.get(key);
    if (e !== undefined) this.sendBind(e, names, true);
  }
  private sendBind(e: OverlayEntry, names: Record<CharKey, string>, force: boolean): void {
    const raw = e.label !== null ? e.label : isCharKey(e.key) && Object.prototype.hasOwnProperty.call(names, e.key) ? names[e.key] : null;
    const name = raw === null ? null : raw.slice(0, 64); // the bus drops a bind with a longer name
    const sig = `${String(e.windowId)}|${String(name)}`;
    if (!force && sig === e.bind) return;
    e.bind = sig;
    this.send({ t: 'bind', overlayKey: e.key, windowId: e.windowId, name });
  }

  /** Shows the overlays in `show`, hides the others; only an overlay whose visibility changes costs a host call. An update the host refuses with `rate_limited`
   *  (its cap of 100 calls a second, e.g. hide-all during a burst) stays to do: a later pass is asked for (onChange) after the shared backoff (retry.ts), at most
   *  that many times in a row; any pass that is not refused so starts the count over. */
  async setVisible(show: ReadonlySet<OverlayKey>): Promise<void> {
    let limited = false;
    await Promise.all(this.entries().map(async (e) => {
      const want = show.has(e.key);
      if (e.visible === want) return;
      e.visible = want;
      try { await this.eve.overlays.update({ id: e.id, visible: want }); } catch (err) { e.visible = !want; if (isLimited(err)) limited = true; /* not_found: onClosed drops it */ }
    }));
    if (!limited) { this.limitedTries = 0; return; }
    if (this.limitedTimer !== null || this.limitedTries >= RATE_BACKOFF_MS.length) return;
    this.limitedTimer = this.clock.set(() => { this.limitedTimer = null; this.onChange(); }, jitter(RATE_BACKOFF_MS[this.limitedTries++]));
  }
  private limitedTimer: unknown = null;
  private limitedTries = 0;

  /** Row 44: the overlay of the newly active client goes to the front. */
  async raiseFor(windowId: number): Promise<void> {
    const e = this.entries().find((x) => x.windowId === windowId);
    if (e === undefined) return;
    try { await this.eve.overlays.raise({ id: e.id }); } catch { /* gone */ }
  }
}
