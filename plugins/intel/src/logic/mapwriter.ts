// Keeps the map's Intel layer current. Changes are coalesced into one call per flush, one flush in flight at a time. The map's memory is not ours: a new `epoch` or
// `layerKnown: false` means the layer is gone, so the whole layer is sent again. Without the map the feed and the alarm keep working; state() tells the page.
import type { MapAreas, MapMarker, MapRoute } from './markers.js';

const MAX_ITEMS = 1000;
/** The service refuses a call over 256 KiB (`too_large`); a batch is cut well under that by its serialised size, since hostile markers run to a kilobyte each. */
const MAX_BYTES = 200_000;
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;

export interface MapWriterOptions {
  call: (method: string, params: unknown) => Promise<any>;
  schedule: (fn: () => void, ms: number) => void;
  flushMs: number;
  /** The sub-layer (default `reports`) and its label (default `Intel`). */
  layer?: string;
  label?: string;
  /** Called when the map turns missing or answers again. */
  changed?: () => void;
}

export class MapWriter {
  private changes = new Map<string, MapMarker | null>(); // null: remove
  private all: (() => MapMarker[]) | null = null;
  private routes: (() => MapRoute[]) | null = null;
  private areas: (() => MapAreas) | null = null;
  private full = false;       // the whole layer must go again
  private armed = false;
  private busy = false;
  private missing = false;
  private backoff = 0;
  private epoch: string | null = null;
  private probe = false;      // nothing to send, but ask the map how it is
  private gen = 0;            // bumped by clear(): a send that was in flight when it ran stops queuing what is left
  private cleared = false;    // the layer must be taken off the map (a switch turned off), before anything else goes out

  private layer: string;
  private label: string;

  constructor(private o: MapWriterOptions) { this.layer = o.layer ?? 'reports'; this.label = o.label ?? 'Intel'; }

  /** The label of the sub-layer; it goes with the next whole-layer send, so call it before setAll(). */
  setLabel(label: string): void { this.label = label; }
  put(m: MapMarker): void { this.changes.set(m.id, m); this.arm(); }
  remove(id: string): void { this.changes.set(id, null); this.arm(); }
  /**
   * The source of the whole layer (with its routes and areas, when it has any); it also sends the layer once. Areas have no fallback: the page reads the installed Map version (logic/mapservice.ts)
   * and treats a Map older than 1.2.0 as missing for the area layer, and a call the Map refuses is dropped like any other bad call.
   */
  setAll(markers: () => MapMarker[], routes?: () => MapRoute[], areas?: () => MapAreas): void { this.all = markers; this.routes = routes ?? null; this.areas = areas ?? null; this.full = true; this.arm(); }
  /** Takes the whole sub-layer off the map and forgets what was queued. A later setAll() makes it again. */
  clear(): void { this.all = null; this.routes = null; this.areas = null; this.changes.clear(); this.full = false; this.probe = false; this.cleared = true; this.gen++; this.arm(); }
  state(): 'ok' | 'missing' { return this.missing ? 'missing' : 'ok'; }
  /**
   * The map gives no sign when it restarts or goes away: an empty update asks. A new epoch or a lost layer sends the layer again. With no markers there is nothing to
   * lose (no markers, routes or areas), so nothing is asked: the question would start a map the host has suspended under memory pressure, and the next put() or setAll() finds out by itself.
   */
  check(): void { if (this.missing || (this.all !== null && (this.all().length > 0 || (this.routes?.().length ?? 0) > 0 || (this.areas?.().items.length ?? 0) > 0))) { this.probe = true; this.arm(); } }
  /** Asks the map once with an empty update, so state() is known before the first marker (a page that can wait for it calls this when it opens). */
  ping(): void { this.probe = true; this.arm(); }

  private arm(ms = this.o.flushMs): void {
    if (this.armed || this.busy) return;
    this.armed = true;
    this.o.schedule(() => { this.armed = false; void this.flush(); }, ms);
  }

  private async flush(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    let delay = this.o.flushMs;
    try {
      if (this.cleared) { this.cleared = false; try { await this.o.call('clearLayer', { layerId: this.layer }); } catch (e) { this.cleared = true; throw e; } }
      if (this.full && this.all !== null) await this.sendAll(); else await this.sendChanges();
      this.setMissing(false); this.backoff = 0;
    } catch (e) {
      delay = this.failed((e as { code?: unknown } | null)?.code);
    }
    this.busy = false;
    if (this.full || this.cleared || this.changes.size > 0) this.arm(delay);
  }

  private async sendAll(): Promise<void> {
    this.full = false;
    this.changes.clear();
    // The first chunk makes the layer; whatever does not fit goes on as updates in the next flushes (the layer is whole once they have run).
    const markers = this.all!().slice(0, MAX_ITEMS); // the layer itself stays capped as before
    let n = 0, bytes = 0;
    for (const m of markers) {
      const b = JSON.stringify(m).length + 1;
      if (n >= MAX_ITEMS || (n > 0 && bytes + b > MAX_BYTES)) break;
      n++; bytes += b;
    }
    const gen = this.gen;
    const r = await this.o.call('setLayer', { layerId: this.layer, label: this.label, markers: markers.slice(0, n), ...(this.routes === null ? {} : { routes: this.routes() }), ...(this.areas === null ? {} : { areas: this.areas() }) });
    this.epoch = typeof r?.epoch === 'string' ? r.epoch : this.epoch;
    if (gen !== this.gen) return; // a clear() ran meanwhile: the finding and the overflow belong to a layer that is gone
    for (const m of markers.slice(n)) if (!this.changes.has(m.id)) this.changes.set(m.id, m); // a put or remove made while the call was in flight is newer
  }

  private async sendChanges(): Promise<void> {
    const puts: MapMarker[] = []; const ids: string[] = [];
    let bytes = 0;
    for (const [id, m] of this.changes) {
      if (puts.length + ids.length >= MAX_ITEMS) break;
      if (m !== null) {
        const b = JSON.stringify(m).length + 1;
        if (puts.length > 0 && bytes + b > MAX_BYTES) break;
        bytes += b;
      }
      if (m === null) ids.push(id); else puts.push(m);
      this.changes.delete(id);
    }
    const quiet = puts.length === 0 && ids.length === 0;
    // A refused update (bad_params, too_large) must not swallow the removes of the same batch: they were taken from `changes` already, so the removes go out first and the error is raised after.
    let refused: unknown = null;
    if (puts.length > 0 || (quiet && this.probe)) {
      try { this.saw(await this.o.call('updateMarkers', { layerId: this.layer, markers: puts })); }
      catch (e) { const c = (e as { code?: unknown } | null)?.code; if (ids.length > 0 && (c === 'bad_params' || c === 'too_large')) refused = e; else throw e; }
    }
    if (ids.length > 0) this.saw(await this.o.call('removeMarkers', { layerId: this.layer, ids }));
    if (refused !== null) throw refused;
    this.probe = false;
  }

  private saw(r: any): void {
    if (r?.layerKnown === false && this.all !== null) this.full = true;
    if (typeof r?.epoch !== 'string') return;
    if (this.epoch !== null && r.epoch !== this.epoch && this.all !== null) this.full = true;
    this.epoch = r.epoch;
  }

  private setMissing(v: boolean): void {
    if (this.missing === v) return;
    this.missing = v;
    // The page's refresh is not ours: a throw there must not read as a map fault, nor leave flush() with `busy` set.
    try { this.o.changed?.(); } catch { /* contained */ }
  }

  /** The next delay. Whatever failed, the layer goes whole when the map answers again. */
  private failed(code: unknown): number {
    if (code === 'bad_params' || code === 'too_large') return this.o.flushMs; // a bad call stays bad: dropped, never resent
    this.full = this.all !== null;
    if (code === 'rate_limited') return this.o.flushMs;
    this.setMissing(true);
    this.backoff = Math.min(Math.max(this.backoff * 2, RETRY_MIN_MS), RETRY_MAX_MS);
    return this.backoff;
  }
}
