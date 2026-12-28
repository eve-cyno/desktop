// The frame layers: one click-through overlay per shown thumbnail (character, login or other key), stacked over it (`above`), created without a `key` (the host caps
// saved keys at 256), open while its thumbnail shows, whatever the look and the highlight setting. The host paints the live slot above the thumbnail page, so the highlight
// ring (inset, over the picture) can only live on a layer above it. The same page draws the corner badges of the Badges look: their CONTENT is sent only for that look
// with "Show statuses" on and a chip status; a frame-only status reaches the layer too (the ring level).
//
// Every open and close is a job on OverlaySet's serial chain (`serial`), the same chain `sync` runs on, so a badge create never runs between an eviction close and the next
// thumbnail create. A job decides from the state it finds when it runs (`wants`), so a flapping status gives matched create/close pairs and never two overlays for one key.
// At most LIMITS.badgeOverlays (32) badges stand next to at most LIMITS.slots (32) thumbnails: the host's 64 never break.
//
// Where a create is refused (any error; `rate_limited` is asked again, retry.ts) the thumbnail has no ring and, for the Badges look, draws its Chip (`bfallback`); the next
// status change or config change tries once more, nothing else does (a window-list change or a focus switch never asks again).
import type { OverlaysNamespace } from '@eve-cyno/plugin-api';
import type { BusStatus, ToBadge, ToOverlay } from '../bus.js';
import { isCharKey } from '../logic/ids.js';
import { LIMITS } from '../logic/limits.js';
import type { OverlayKey, Rect, StatusLook } from '../logic/types.js';
import type { OverlayEntry } from './overlays.js';
import { askAgain, realSleep, type Sleep } from './retry.js';
import { realTimers, type Timers } from './visibility.js';

const same = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const BIND_WAIT_MS = 12_000; // a badge page says hello for 10 s: past this it is not coming, and the thumbnail draws its Chip

interface Badge { id: number; thumbId: number; visible: boolean; bound: boolean; timer: unknown }

export interface BadgeDeps {
  look(): StatusLook;
  /** The "Show statuses" master switch. */
  show(): boolean;
  /** The thumbnail overlay of a key (the OverlaySet entry), if there is one. */
  thumb(key: OverlayKey): OverlayEntry | undefined;
  /** The keys of the thumbnails there are (OverlaySet.keys): each one gets a layer while it shows. */
  thumbs?(): OverlayKey[];
  /** OverlaySet.serial. */
  serial<T>(job: () => Promise<T>): Promise<T>;
  post(m: ToOverlay | ToBadge): void;
  /** A badge overlay is gone (closed by us, or the host closed it). */
  closed?(id: number): void;
  sleep?: Sleep;
  timers?: Timers<unknown>;
}

export class BadgeSet {
  private map = new Map<OverlayKey, Badge>();
  private views = new Map<OverlayKey, BusStatus>();
  private queued = new Set<OverlayKey>();
  private failed = new Set<OverlayKey>(); // the thumbnail draws its Chip: the badge overlay could not open
  private unbound = new Set<OverlayKey>(); // the badge overlay is open but its page has not bound: the thumbnail draws its Chip
  private announced = new Set<OverlayKey>(); // the keys whose thumbnail was told `bfallback on`
  private posted = new Map<OverlayKey, string>(); // the last `bstatus` view sent to each layer: an unchanged view is not sent again
  private retryOk = new Set<OverlayKey>(); // a status change since the last refusal: one more try is allowed
  private readonly sleep: Sleep;

  constructor(private eve: { overlays: Pick<OverlaysNamespace, 'create' | 'close' | 'update' | 'raise' | 'setBounds' | 'list'> }, private d: BadgeDeps) {
    const t = d.timers;
    this.sleep = d.sleep ?? (t === undefined ? realSleep : (ms) => new Promise<void>((r) => { t.set(r, ms); }));
  }

  get size(): number { return this.map.size; }
  has(key: OverlayKey): boolean { return this.map.has(key); }
  /** True while the thumbnail of this key draws its Chip because the badge overlay could not open (the Badges look only: other looks draw no chip there). */
  isFallback(key: OverlayKey): boolean { return this.chipsOn() && (this.failed.has(key) || this.unbound.has(key)); }
  /** The corner badges are drawn: the Badges look with "Show statuses" on. */
  private chipsOn(): boolean { return this.d.look() === 'badges' && this.d.show(); }
  /** What the layer is sent of a status: the whole view, or only its frame level when the corner badges are not drawn. */
  private viewFor(key: OverlayKey): BusStatus | undefined {
    const v = this.views.get(key);
    return v === undefined || this.chipsOn() ? v : { ...v, chip: null, more: [] };
  }
  /** Tells the thumbnail page of `key` to draw its Chip, or not, when that differs from what it was told last. */
  private syncFallback(key: OverlayKey): void {
    const want = this.isFallback(key);
    if (want === this.announced.has(key)) return;
    if (want) this.announced.add(key); else this.announced.delete(key);
    this.d.post({ t: 'bfallback', overlayKey: key, on: want });
  }
  keys(): OverlayKey[] { return [...this.map.keys()]; }

  /** The engine's status for a key changed (or was emptied): remembered, sent to an open badge, and the overlay opened or closed to match. */
  noteStatus(key: OverlayKey, view: BusStatus): void {
    if (!isCharKey(key)) return;
    this.views.set(key, view);
    this.retryOk.add(key);
    this.postStatus(key);
    this.reconcile(key);
  }

  /** Brings the badge overlay of one key in line with what is wanted now (queued; one queued job per key at most). */
  reconcile(key: OverlayKey): void {
    if (this.queued.has(key)) return;
    this.queued.add(key);
    void this.d.serial(async () => { this.queued.delete(key); await this.run(key); }).catch(() => undefined);
  }
  /** Sends the layer of `key` its view when that differs from what it was sent last (`force`: always, the page has just bound). */
  private postStatus(key: OverlayKey, force = false): void {
    const v = this.viewFor(key);
    if (v === undefined || !this.map.has(key)) return;
    const s = JSON.stringify(v);
    if (!force && this.posted.get(key) === s) return;
    this.posted.set(key, s);
    this.d.post({ t: 'bstatus', overlayKey: key, view: v });
  }
  /** A thumbnail was created or hidden, or the look, a setting or the profile changed: every key that has a layer, a view or a thumbnail. With `retry` (a config change)
   *  a refused create is asked again; without it (a pass: focus or title change) it is not. */
  reconcileAll(opts: { retry?: boolean } = {}): void {
    if (opts.retry === true) for (const k of this.failed) this.retryOk.add(k);
    const all = new Set([...this.map.keys(), ...this.views.keys(), ...(this.d.thumbs?.() ?? []), ...this.failed, ...this.unbound, ...this.announced]);
    for (const k of all) {
      this.syncFallback(k); // the look may have changed what a refused layer means for the thumbnail
      this.postStatus(k); // the corner badges appear or go with the look
      this.reconcile(k);
    }
  }

  /** The host closed a badge overlay (its page crashed): forgotten, not closed; the next sync pass reopens it. Returns its key. */
  dropById(id: number): OverlayKey | null {
    for (const [k, b] of this.map) if (b.id === id) { this.forget(k, b); this.d.post({ t: 'bbound', overlayKey: k, badgeId: null }); return k; }
    return null;
  }

  /** The host moved a thumbnail overlay (its display went away): its badge overlay follows to the same rect. */
  followMoved(thumbId: number, bounds: Rect): Promise<void> {
    const hit = [...this.map].find(([, b]) => b.thumbId === thumbId);
    if (hit === undefined) return Promise.resolve();
    const [key, badge] = hit;
    return this.d.serial(async () => {
      if (this.map.get(key) !== badge) return; // closed meanwhile
      // The rect is read when each try runs: a `place` that landed after the event has updated it, and an older rect must not win over it.
      const rect = (): Rect => ({ ...(this.d.thumb(key)?.id === thumbId ? this.d.thumb(key)!.bounds : bounds) });
      try {
        await askAgain(() => this.eve.overlays.setBounds({ items: [{ id: badge.id, bounds: rect() }] }), { sleep: this.sleep, alive: () => this.map.get(key) === badge });
      } catch { /* gone or refused: the next resize or move batch of the thumbnail page puts it right */ }
    }).catch(() => undefined);
  }

  badgeIdOf(key: OverlayKey): number | null { return this.map.get(key)?.id ?? null; }
  hasId(id: number): boolean { for (const b of this.map.values()) if (b.id === id) return true; return false; }

  /** The badge page that says it is overlay `id` gets its key and the status the key has now. False when no badge overlay has that id. */
  bindById(id: number): boolean {
    for (const [k, b] of this.map) if (b.id === id) {
      b.bound = true; // its page answered: no Chip fallback for it
      if (b.timer !== null) { (this.d.timers ?? realTimers).clear(b.timer as never); b.timer = null; }
      this.unbound.delete(k);
      this.syncFallback(k);
      this.bind(k, b);
      this.d.post({ t: 'bbound', overlayKey: k, badgeId: b.id }); // the thumbnail page now resends the slot state and hover it posted before this page listened
      return true;
    }
    return false;
  }
  /** Takes a badge out of the map: its bind timer stops, a Chip fallback for it ends, the app forgets its hello. */
  private forget(k: OverlayKey, b: Badge): void {
    this.map.delete(k);
    this.posted.delete(k);
    if (b.timer !== null) { (this.d.timers ?? realTimers).clear(b.timer as never); b.timer = null; }
    this.unbound.delete(k);
    this.syncFallback(k);
    this.d.closed?.(b.id);
  }
  private bind(k: OverlayKey, b: Badge): void {
    this.d.post({ t: 'bbind', overlayKey: k, overlayId: b.id });
    this.postStatus(k, true); // a new hello: the page has heard nothing yet
  }
  /** The key a layer overlay id belongs to, or null. */
  keyOfId(id: number): OverlayKey | null {
    for (const [k, b] of this.map) if (b.id === id) return k;
    return null;
  }

  /** Pair visibility, parent first: a badge shows and hides with its thumbnail (`show` = the keys whose thumbnail shows). A show raises the parent (that cascades). */
  setVisible(show: ReadonlySet<OverlayKey>): Promise<void> {
    return this.d.serial(async () => {
      for (const [k, b] of [...this.map]) {
        const t = this.d.thumb(k);
        const want = t !== undefined && !t.hidden && show.has(k);
        if (b.visible === want) continue;
        b.visible = want;
        try {
          await this.eve.overlays.update({ id: b.id, visible: want });
          if (want && t !== undefined) await this.eve.overlays.raise({ id: t.id });
        } catch { b.visible = !want; /* not_found: onClosed drops it */ }
      }
    });
  }

  private wants(key: OverlayKey): OverlayEntry | null {
    const t = this.d.thumb(key);
    return t !== undefined && !t.hidden ? t : null;
  }

  private async run(key: OverlayKey): Promise<void> {
    const t = this.wants(key);
    const cur = this.map.get(key);
    if (cur !== undefined && (t === null || cur.thumbId !== t.id)) {
      this.forget(key, cur);
      this.d.post({ t: 'bbound', overlayKey: key, badgeId: null }); // before the close: the thumbnail page stops putting it into its batches
      try { await this.eve.overlays.close({ id: cur.id }); } catch { /* closed with its thumbnail, or already gone */ }
    }
    if (t === null) { this.endFallback(key); return; }
    if (this.map.has(key)) return;
    if (this.failed.has(key) && !this.retryOk.has(key)) return; // refused earlier: only a status change asks again
    this.retryOk.delete(key);
    if (this.map.size >= LIMITS.badgeOverlays) return;
    let info;
    try {
      info = await askAgain(() => this.eve.overlays.create({ type: 'badge', clickThrough: true, above: t.id, bounds: { ...t.bounds } }), { sleep: this.sleep });
    } catch {
      this.failed.add(key);
      this.syncFallback(key);
      return;
    }
    await this.resync(info.id, t.id);
    const b: Badge = { id: info.id, thumbId: t.id, visible: true, bound: false, timer: null };
    this.map.set(key, b);
    b.timer = (this.d.timers ?? realTimers).set(() => {
      b.timer = null;
      if (b.bound || this.map.get(key) !== b || this.unbound.has(key)) return;
      this.unbound.add(key);
      this.syncFallback(key);
    }, BIND_WAIT_MS) as unknown;
    this.d.post({ t: 'bbound', overlayKey: key, badgeId: b.id });
    this.endFallback(key);
    if (!t.visible) { // the thumbnail is hidden now: so is its badge
      b.visible = false;
      try { await this.eve.overlays.update({ id: b.id, visible: false }); } catch { b.visible = true; }
    }
    this.bind(key, b);
  }

  /** A new badge was created at the rect the main page knows for its thumbnail, which can be older than the real one (a display change, a drag just released, a move
   *  of the thumbnail page that is still under way, which the host would carry the badge along with). Once per new badge id: the thumbnail's applied rect and the badge's are read and, if they differ, the
   *  badge put at the thumbnail's (2 host calls). A refusal changes nothing: the thumbnail page's own sync and its next batch put it right. */
  private async resync(badgeId: number, thumbId: number): Promise<void> {
    try {
      const all = await askAgain(() => this.eve.overlays.list(), { sleep: this.sleep });
      const real = all.find((o) => o.id === thumbId), badge = all.find((o) => o.id === badgeId);
      if (real === undefined || badge === undefined || same(real.bounds, badge.bounds)) return;
      const bounds = { x: real.bounds.x, y: real.bounds.y, width: real.bounds.width, height: real.bounds.height };
      await askAgain(() => this.eve.overlays.setBounds({ items: [{ id: badgeId, bounds }] }), { sleep: this.sleep });
    } catch { /* see above */ }
  }

  private endFallback(key: OverlayKey): void {
    this.failed.delete(key);
    this.syncFallback(key);
  }
}
