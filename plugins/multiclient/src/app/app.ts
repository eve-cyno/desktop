// The main page's brain. It owns the overlays (one per client or login window), keeps the layouts, answers the overlay pages on the bus, registers the
// hotkeys and decides what shows. Every decision is a function in logic/; this class wires the host events to them.
//
// SURFACE FOR THE SETTINGS VIEW (same page): `store` (profile, status, layouts, names, statusSettings; `onChange`), `status` (the engine: null without gameEvents), `hotkeys` (results(), overflow(), failedWith(), onResults(),
// register()), `settings()` (the read-only app settings), `characters()`, `skippedKeys()`, `overlayCount()`, `overlayErrors()`, `refresh()` (apply the current
// layout and visibility now: call it after changing layouts in the store), `restartHotkeys()`.
//
// Bus (BroadcastChannel, bus.ts): the listener is up before the first overlay is created. `hello` is answered (coalesced over 30 ms) with `config`, `state` and
// the overlay's own `bind` and `place`; `bind` with windowId null tells an overlay its window is gone; `state` always carries the REAL active window, read
// at send time. `config` goes out only as migrateProfile(x).profile. Layouts reach overlays by `place` (see overlays.ts), never by a main-page setBounds batch.
import type { CharactersNamespace, DisplayInfo, GamelogNamespace, NotificationsNamespace, OverlaysNamespace, HotkeysNamespace, SettingsNamespace, StorageNamespace, WindowInfo, WindowsNamespace } from '@eve-cyno/plugin-api';
import { CHANNEL, isToBadge, isToMain, isToOverlay, type ToBadge, type ToMain, type ToOverlay } from '../bus.js';
import { toggleSkip } from '../logic/cycle.js';
import { isCharKey, isOverlayKey } from '../logic/ids.js';
import { cascadeSpot, layoutScope, visibleKeys } from '../logic/layout.js';
import { displayName } from '../logic/overlayview.js';
import { applyRead, effectiveOrder, rowsOf, syncNames, type HostAnswer } from '../logic/linked.js';
import { LIMITS } from '../logic/limits.js';
import { migrateProfile, newProfileId } from '../logic/profile.js';
import { regionRects } from '../logic/regions.js';
import { fitToDisplays, resizeBy } from '../logic/geometry.js';
import { dockRecord, groupRecord, layoutRecord, skipRecord, undoDescription, undoInvolves, type UndoDescription, type UndoRecord } from '../logic/undo.js';
import type { CharKey, DisplayLite, GlobalSettings, OverlayKey, Profile, Rect, Region, Size, WindowLite } from '../logic/types.js';
import { BadgeSet } from './badges.js';
import { Hotkeys } from './hotkeys.js';
import { OverlaySet } from './overlays.js';
import { askAgain, realSleep, type Sleep } from './retry.js';
import { Positions } from './positions.js';
import { StatusEngine } from './status.js';
import { Store, type ImportResult, type Scope } from './store.js';
import { realTimers, Visibility, type Timers } from './visibility.js';

export interface MainApi {
  windows: WindowsNamespace;
  overlays: OverlaysNamespace;
  storage: StorageNamespace;
  settings: SettingsNamespace;
  hotkeys?: HotkeysNamespace;
  /** Present with the `gameEvents` grant: without it the status engine stays off and the thumbnails work as before. */
  gamelog?: GamelogNamespace;
  notifications?: NotificationsNamespace;
  /** Present with the `characters` grant: the host's character groups. Without it the plugin has no linked groups. */
  characters?: CharactersNamespace;
}
export interface ChannelLike { postMessage(m: unknown): void; onmessage: ((ev: { data: unknown }) => void) | null; close(): void }
export interface CharacterRow { key: CharKey; name: string; online: boolean; characterId?: number }

export const DEFAULT_SETTINGS: GlobalSettings = { snap: true, zoomOnHover: false, zoomFactor: 2, hideDelayMs: 0 };
const HELLO_COALESCE_MS = 30;
/** Followers of a group move or resize are moved at most once in this many ms. */
export const GROUP_TICK_MS = 50;
/** One group edit in progress: the dragged (or wheeled) selected thumbnail is `anchor`; the rest are followers, always computed from their start rects. */
interface GroupEdit { anchor: OverlayKey; scope: Scope; before: Map<OverlayKey, Rect | null>; starts: Map<OverlayKey, Rect>; dx: number; dy: number; factor: number; dirty: boolean; timer: unknown }
/** Why a region edit was refused: `unknown` no such region, `rect` the rect does not pass the profile rules, `name` empty, `limit` LIMITS.regions or the overlay budget, `key` not an overlay key, `storage` the profile could not be written. */
export type RegionError = 'unknown' | 'rect' | 'name' | 'limit' | 'key' | 'storage';
export type RegionResult = { ok: true } | { ok: false; error: RegionError };
/** What the settings view shows of one region: the open overlays docked in it (dock order), how many thumbnails the region can hold (`capacity`), how many members fit, and the ones that do not ("over-full"). */
export interface RegionInfo { members: OverlayKey[]; capacity: number; fits: number; unplaced: OverlayKey[] }
/** One dock write: `docks` maps overlay keys to a region id (null = out of every region); `order`, when set, is the dock order to restore (keys not in it follow in their order). */
interface DockEntry { docks: Record<OverlayKey, string | null>; order?: readonly OverlayKey[] }
/** `regionOf` after `entry`: a key that changes region goes to the END of the dock order (it is the newest member there), one that stays keeps its place. */
function applyDock(regionOf: Record<OverlayKey, string>, valid: (id: string) => boolean, entry: DockEntry): Record<OverlayKey, string> {
  let out: Record<OverlayKey, string> = { ...regionOf };
  for (const [k, id] of Object.entries(entry.docks)) {
    if (id === null || !valid(id)) delete out[k];
    else if (out[k] !== id) { delete out[k]; out[k] = id; }
  }
  if (entry.order !== undefined) {
    const rank = new Map(entry.order.map((k, i) => [k, i] as const));
    const sorted: Record<OverlayKey, string> = {};
    for (const k of Object.keys(out).sort((a, b) => (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size))) sorted[k] = out[k];
    out = sorted;
  }
  return out;
}
const sameRect = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const num = (v: unknown, d: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : d);

/** The app settings (contributes.settings) as the overlay pages' GlobalSettings; anything unreadable keeps its default. */
export function globalSettings(raw: Record<string, unknown>): GlobalSettings {
  const own = (k: string): unknown => (Object.prototype.hasOwnProperty.call(raw, k) ? raw[k] : undefined);
  return {
    snap: typeof own('snap') === 'boolean' ? (own('snap') as boolean) : DEFAULT_SETTINGS.snap,
    zoomOnHover: typeof own('zoomOnHover') === 'boolean' ? (own('zoomOnHover') as boolean) : DEFAULT_SETTINGS.zoomOnHover,
    zoomFactor: num(own('zoomFactor'), DEFAULT_SETTINGS.zoomFactor, LIMITS.zoomFactor[0], LIMITS.zoomFactor[1]),
    hideDelayMs: Math.round(num(own('hideDelayMs'), DEFAULT_SETTINGS.hideDelayMs, 0, 600000)),
  };
}

export class MainApp {
  readonly store: Store;
  readonly overlays: OverlaySet;
  /** The Badges look's second overlays (app/badges.ts). */
  readonly badges: BadgeSet;
  readonly hotkeys: Hotkeys;
  readonly visibility: Visibility<unknown>;
  /** The status engine (null without `gamelog`): `view(key)`, `urgent()` for the hotkey, `settingsChanged()`. */
  readonly status: StatusEngine | null;
  /** The cached host answer (state, answer, retry, importGroups, onChange). Nothing is read without the `characters` namespace. */
  readonly hostGroups: HostGroups;
  /** Row 53: the saved positions of the EVE client windows and their Restore (the only caller of `windows.setBounds`). */
  readonly positions: Positions;

  private ch: ChannelLike;
  private wins: WindowInfo[] = [];
  private disp: DisplayInfo[] = [];
  private activeId: number | null = null;
  private activeSeq = 0;
  private skipped = new Set<CharKey>();
  private gs: GlobalSettings = { ...DEFAULT_SETTINGS };
  private lastScope: Scope = 'flat';
  private loaded = false;
  private helloKeys = new Set<OverlayKey>();
  private helloIds = new Set<number>(); // badge overlay pages that said hello
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private running: Promise<void> | null = null;
  private errors = new Map<string, number>();
  private stateSent = '';
  private winSeq = 0;
  private dispSeq = 0;
  private views = new Set<() => void>();
  private undoRec: UndoRecord | null = null; // the last preview edit, one step deep, memory only (logic/undo.ts)
  private lastMode: Profile['layoutMode'] | null = null; // the layout mode last seen: a change forgets the undo record
  private clientKeys: string | null = null; // the sorted client keys of the last window list that was looked at (a change reads the host groups)
  private readonly sleep: Sleep;
  private readonly clock: Timers<unknown>;
  private selected = new Set<OverlayKey>(); // the group selection: memory only
  private group: GroupEdit | null = null;

  constructor(private eve: MainApi, opts: { channel?: ChannelLike; debounceMs?: number; timers?: Timers<unknown>; now?: () => number; mono?: () => number } = {}) {
    const t = opts.timers;
    this.clock = t ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>); } };
    this.sleep = t === undefined ? realSleep : (ms) => new Promise<void>((r) => { t.set(r, ms); });
    this.ch = opts.channel ?? (new BroadcastChannel(CHANNEL) as unknown as ChannelLike);
    this.ch.onmessage = (ev) => this.onBus(ev.data); // the listener is up before any overlay exists
    this.store = new Store(eve.storage, { debounceMs: opts.debounceMs, timers: opts.timers });
    this.overlays = new OverlaySet(eve, (m) => this.post(m), { timers: opts.timers, onChange: () => { this.schedule(); }, onGone: (k) => { this.badges.reconcile(k); this.dropKey(k); } });
    this.badges = new BadgeSet(eve, {
      look: () => this.store.profile().look, show: () => this.store.statusSettings().show, thumb: (k) => this.overlays.get(k), thumbs: () => this.overlays.keys(),
      serial: (job) => this.overlays.serial(job), post: (m) => { this.post(m); }, timers: opts.timers, closed: (id) => { this.helloIds.delete(id); },
    });
    this.visibility = new Visibility(() => { this.postState(); this.schedule(); }, opts.timers as Timers<unknown> | undefined);
    this.status = eve.gamelog === undefined ? null : new StatusEngine({ gamelog: eve.gamelog, notifications: eve.notifications }, {
      post: (m) => { this.post(m); if (m.t === 'status') this.badges.noteStatus(m.overlayKey, m.view); },
      overlayKeys: () => this.overlays.entries().filter((e) => e.windowId !== null).map((e) => e.key).filter(isCharKey), // a client window that is there now
      activeKey: () => { const k = this.wins.find((w) => w.id === this.activeId && w.kind === 'client')?.key; return k !== undefined && isCharKey(k) ? k : null; },
      settings: () => this.store.statusSettings(), names: () => this.store.names(), timers: opts.timers, now: opts.now,
    });
    this.hostGroups = new HostGroups(eve.characters, { timers: opts.timers, sleep: this.sleep, onAnswer: (a) => { void this.syncLinkedNames(a); } });
    this.hostGroups.onChange(() => { this.changed(); });
    this.positions = new Positions({ eve, list: () => this.wins, now: opts.now ?? Date.now, mono: opts.mono, changed: () => { this.changed(); } });
    this.hotkeys = new Hotkeys(eve, {
      // Without the namespace no linked binding is ever built, whatever a profile still holds.
      profile: () => { const p = this.store.profile(); if (this.hostGroups.available || p.linked === undefined) return p; const { linked: _l, ...rest } = p; return rest as Profile; }, names: () => this.store.names(), skipped: () => this.skipped,
      toggleHide: () => { this.visibility.toggleHidden(); },
      urgentKey: () => this.status?.urgent() ?? null,
      undo: () => this.undo(),
      restorePositions: () => this.positions.restore(),
      linkedKeys: (host, windows) => this.linkedKeys(host, windows),
      onLinkedPress: () => { this.hostGroups.trigger(); },
    });
  }

  // ---- start --------------------------------------------------------------------------------------------------------------------------
  async start(): Promise<void> {
    await this.store.load();
    this.lastMode = this.store.profile().layoutMode;
    if (!this.hostGroups.available) await this.store.dropLinked().catch(() => undefined); // no linked groups without the namespace: what an earlier grant left goes
    this.store.onChange((e) => this.onStore(e));
    await this.readSettings();
    const { windows, overlays, settings } = this.eve;
    settings.onChanged(() => { void this.readSettings().then(() => { this.broadcastConfig(); this.schedule(); }); });
    windows.onChanged((l) => { this.winSeq++; this.wins = l; this.store.noteNames(l as unknown as WindowLite[]); this.schedule(); this.changed(); this.noteClientKeys(); });
    windows.onActiveChanged((e) => this.onActive(e.id));
    windows.onDisplaysChanged((d) => { this.dispSeq++; this.disp = d; this.schedule(); }); // planApply runs again: an entry that is off every display is applied fitted
    overlays.onClosed((e) => { this.helloIds.delete(e.id); if (this.overlays.dropById(e.id) !== null) this.schedule(); else this.badges.dropById(e.id); });
    overlays.onMoved((e) => { this.overlays.noteBoundsById(e.id, e.bounds); void this.badges.followMoved(e.id, e.bounds); }); // the host moved a thumbnail (a display went away): its badge follows
    this.hotkeys.start();
    // The overlay pages of a restart spend the plugin's 100 calls a second too: a `rate_limited` answer here is asked again (retry.ts), not the end of the plugin.
    await askAgain(() => windows.subscribe(), { sleep: this.sleep });
    const seq = this.activeSeq, ws = this.winSeq, ds = this.dispSeq;
    const disp = await askAgain(() => windows.displays(), { sleep: this.sleep });
    const list = await askAgain(() => windows.list(), { sleep: this.sleep });
    // An event that came while these were in flight is newer than the snapshot: the snapshot never overwrites it.
    if (ds === this.dispSeq) this.disp = disp;
    if (ws === this.winSeq) this.wins = list;
    if (seq === this.activeSeq) this.activeId = list.find((w) => w.active)?.id ?? null;
    this.store.noteNames(this.wins as unknown as WindowLite[]);
    this.visibility.setEveActive(this.activeId !== null, 0);
    this.loaded = true;
    await this.positions.load(); // reads the saved key and moveSupport(); moves nothing
    await this.refresh();
    void this.status?.start(); // never rejects; a host that refuses leaves the engine off
    this.noteClientKeys(false);
    const registered = this.hotkeys.register(); // the stored profile only: linked chords are there before any read succeeds
    this.hostGroups.trigger(); // read at start (in the background; a register on the portal path can take minutes)
    await registered;
  }

  // ---- host groups ----------------------------------------------------------------------------------------------------------------------
  /** The settings page became visible: read the host groups, a failed move-support answer and the registered chords again. (pages/start.ts calls this on `visibilitychange`.) */
  noteVisible(): void {
    this.hostGroups.trigger();
    void this.positions.recheckSupport(); // a moveSupport() that failed is asked again
    void this.hotkeys.reread(); // the host's answer per chord may have changed since the register
  }
  /** A client opened or closed (the SET of client keys changed): read again. Other window changes read nothing. */
  private noteClientKeys(read = true): void {
    const sig = [...new Set(this.wins.filter((w) => w.kind === 'client' && w.key !== null).map((w) => w.key as string))].sort().join(',');
    const changed = this.clientKeys !== null && sig !== this.clientKeys;
    this.clientKeys = sig;
    if (read && changed) this.hostGroups.trigger();
  }
  /** The cycle keys of a linked group from the cached answer and this press's fresh window list; [] when unknown. */
  private linkedKeys(host: string, windows: readonly WindowLite[]): CharKey[] {
    const g = this.hostGroups.answer()?.groups.find((x) => x.id === host);
    if (g === undefined) return [];
    const p = this.store.profile();
    const rows = effectiveOrder(rowsOf(g, windows, this.store.names()), p.linked?.find((e) => e.host === host));
    return rows.map((r) => r.key).filter((k): k is CharKey => k !== null);
  }
  /** A host rename: the entries of the active profile take the host's current names (one profile write; its register follows from the store event). */
  private async syncLinkedNames(a: HostAnswer): Promise<void> {
    // the names are applied to the profile in force when the write is its turn: a chord or order set meanwhile is kept
    try {
      await this.store.updateProfile((p) => {
        if (p.linked === undefined) return null;
        const next = syncNames(p.linked, a);
        return next === p.linked ? null : { ...p, linked: next };
      });
    } catch { /* storage not writable: the old names stay */ }
  }

  // ---- what the settings view reads -------------------------------------------------------------------------------------------------
  settings(): GlobalSettings { return { ...this.gs }; }
  skippedKeys(): CharKey[] { return [...this.skipped]; }
  overlayCount(): number { return this.overlays.size; }
  /** How many errors each code was reported by overlay pages (codes only, no keys). */
  overlayErrors(): Record<string, number> { return Object.fromEntries(this.errors); }
  /** Every character the plugin knows (remembered names plus the listed windows), online = a client window with its key is listed. */
  characters(): CharacterRow[] {
    const names = this.store.names();
    const online = new Set<string>();
    const ids = new Map<string, number>();
    for (const w of this.wins) if (w.kind === 'client' && w.key !== null) { online.add(w.key); if (typeof w.characterId === 'number') ids.set(w.key, w.characterId); }
    const keys = new Set<string>([...Object.keys(names), ...online]);
    return [...keys].filter(isCharKey).sort().map((key) => ({ key, name: names[key] ?? '', online: online.has(key), ...(ids.has(key) ? { characterId: ids.get(key) } : {}) }));
  }
  /** The view redraws when this fires: the window list changed (online state), the skip set changed, the app settings were read again. */
  onChange(cb: () => void): () => void { this.views.add(cb); return () => { this.views.delete(cb); }; }
  private changed(): void { for (const v of [...this.views]) { try { v(); } catch { /* a view must not break the brain */ } } }
  /** "Skip now" from the view: takes a KNOWN character out of the cycles until the plugin restarts, or puts it back. */
  toggleSkipKey(key: CharKey): void {
    if (!isCharKey(key) || !this.characters().some((c) => c.key === key)) return;
    this.skipped = toggleSkip(this.skipped, key);
    this.setUndo(skipRecord(key, this.skipped.has(key), this.nameOf(key)));
    this.broadcastConfig();
    this.changed();
  }
  // ---- undo of the last preview edit ---------------------------------------------------------------------------------------------
  /** True while there is an edit to take back (a move, a wheel resize or a skip toggle). The view redraws on `onChange`. */
  canUndo(): boolean { return this.undoRec !== null; }
  /** The same as data, for the settings text: `{kind, name?, count?}` (name of a single edit's thumbnail, count of a group edit); null when there is nothing to undo. */
  undoDescription(): UndoDescription | null { return this.undoRec === null ? null : undoDescription(this.undoRec); }
  private nameOf(key: OverlayKey): string | undefined { const n = this.memberName(key); return n === '' ? undefined : n; }
  /** Takes back the last edit: the old rect is written to the layout and sent to the overlay (an entry with no old rect is removed), a skip is toggled back. No redo. False when there was nothing. */
  undo(): boolean {
    const rec = this.undoRec;
    if (rec === null || (rec.kind !== 'skip' && this.store.profile().locked)) return false; // a locked profile takes no position edit back either; a skip is no thumbnail position, so it stays undoable
    this.undoRec = null;
    if (rec.kind === 'skip') { this.skipped = toggleSkip(this.skipped, rec.key); this.broadcastConfig(); }
    else {
      const keys = new Set<OverlayKey>();
      for (const [k, r] of Object.entries(rec.before) as [OverlayKey, Rect | null][]) {
        if (r === null) this.store.unplace(rec.scope, k);
        else { this.store.place(rec.scope, k, r); keys.add(k); }
      }
      if (rec.regionBefore !== undefined) void this.writeDocks(rec.regionBefore, rec.dockOrder); // a dock or undock: the assignment goes back (seen at once through `pending`), then the regions tile again
      if (keys.size > 0 && rec.scope === this.scope()) this.overlays.apply(this.effectiveLayout(rec.scope), this.displays(), { only: keys, force: true });
    }
    this.changed();
    return true;
  }
  private setUndo(rec: UndoRecord | null): void { if (rec === null) return; this.undoRec = rec; this.changed(); }
  private clearUndo(keepSkip = false): void { if (this.undoRec === null || (keepSkip && this.undoRec.kind === 'skip')) return; this.undoRec = null; this.changed(); }

  /** Apply the current layout and visibility now and wait for it. Call after changing layouts in the store (profile SIZE edits: applyProfileSizes). */
  async refresh(): Promise<void> {
    this.schedule();
    while (this.running !== null) await this.running;
  }
  /** The settings view calls this when `store.status().error` is set: reads the storage again (single flight), then sends the profile found, registers its hotkeys and refreshes. */
  async reload(): Promise<void> {
    await this.store.reload();
    this.broadcastConfig();
    void this.hotkeys.register();
    await this.refresh();
  }
  /** After the user edited the profile's sizes (global, or per character): rewrites width/height of the affected keys in every layout scope of the
   *  profile (Store.applySizes) and moves the open overlays (a `place` each). Edits to other profile fields need no call (setProfile does it). */
  async applyProfileSizes(): Promise<void> {
    this.store.applySizes();
    await this.refresh();
  }
  // ---- profiles and layouts (the settings view) ---------------------------------------------------------------------------------------------
  // The Store does the storing; these add what only the app knows: the overlays take the layout and sizes of the profile now in force. A profile that has no
  // layout yet puts the open thumbnails back in their starting cascade (at that profile's sizes); a layout that has them keeps them where they are saved.
  async createProfile(o: { clone?: boolean } = {}): Promise<string> { const id = await this.store.createProfile(o); await this.profileChanged(); return id; }
  async switchProfile(id: string): Promise<void> { await this.store.switchProfile(id); await this.profileChanged(); }
  async deleteProfile(id: string): Promise<void> { await this.store.deleteProfile(id); await this.profileChanged(); }
  async importProfiles(profiles: Profile[], layouts: Record<string, Record<string, Rect>>): Promise<ImportResult> {
    const res = await this.store.importProfiles(profiles, layouts);
    await this.profileChanged();
    return res;
  }
  /** "Reset layout": the layout in force (the flat one, or the active character's) is forgotten and every open thumbnail goes back to its starting cascade spot. */
  async resetLayout(): Promise<void> {
    this.clearUndo();
    this.clearSelection();
    await this.store.resetLayout(this.scope());
    this.seedMissing();
    await this.refresh();
  }
  /** Turns off "layout per active character": the profile goes back to the flat layout and the per-character layouts are deleted. Returns how many were deleted. */
  async turnOffPerActive(): Promise<number> {
    this.clearUndo();
    this.clearSelection();
    await this.store.updateProfile((p) => ({ ...p, layoutMode: 'flat' }));
    const n = await this.store.clearPerActiveLayouts();
    await this.refresh();
    return n;
  }
  private async profileChanged(): Promise<void> {
    this.clearUndo();
    this.clearSelection();
    const a = this.hostGroups.answer();
    if (a !== null) await this.syncLinkedNames(a); // the profile now in force may hold an older name
    this.lastScope = 'flat';
    this.seedMissing();
    await this.refresh();
  }
  /** Every open overlay that has no spot in the layout in force gets its cascade spot (at its profile size), written into that layout. */
  private seedMissing(): void {
    const scope = this.scope();
    const have = this.store.layout(scope);
    const first = this.displays()[0];
    if (first === undefined) return;
    this.overlays.entries().forEach((e, i) => {
      if (Object.prototype.hasOwnProperty.call(have, e.key)) return;
      this.store.place(scope, e.key, cascadeSpot(i, first, this.sizeOf(e.key)));
    });
  }

  /** Register the hotkeys again from the stored profile (the view calls it after an edit; setProfile already does). */
  restartHotkeys(): Promise<unknown> { return this.hotkeys.register(); }

  // ---- the refresh loop: one pass at a time, a request during a pass runs one more -------------------------------------------------------
  private schedule(): void {
    if (!this.loaded) return;
    this.dirty = true;
    if (this.running !== null) return;
    this.running = (async () => {
      while (this.dirty) {
        this.dirty = false;
        try { await this.pass(); } catch { /* the next event runs another pass */ }
      }
    })().finally(() => { this.running = null; });
  }

  private async pass(): Promise<void> {
    const scope = this.scope();
    const layout = this.store.layout(scope);
    const displays = this.displays();
    const names = this.store.names();
    const res = await this.overlays.sync(this.wins as unknown as WindowLite[], { layout, displays, sizeOf: (k) => this.sizeOf(k), names, visible: (k, w) => this.visibleFor(k, w), others: this.store.profile().other?.show === true });
    for (const c of res.created) if (c.seeded) this.store.place(scope, c.key, c.bounds); // a spot the user never chose is written down: it stays put on the next start
    this.overlays.sendBinds(names);
    this.overlays.apply(this.effectiveLayout(scope), displays); // read again after the sync: a dock that landed meanwhile is not undone by an older copy; docked overlays are at their tiles
    const show = this.visible();
    await this.overlays.setVisible(show);
    this.badges.reconcileAll(); // a thumbnail created or hidden by this pass: its badge overlay follows (queued behind the sync on the same chain)
    await this.badges.setVisible(show); // the pair shows and hides together, the badge after its thumbnail
    this.answerHellos();
  }

  private scope(): Scope {
    const a = this.wins.find((w) => w.id === this.activeId && w.kind === 'client');
    const s = layoutScope(this.store.profile().layoutMode, a?.key ?? null, this.lastScope);
    this.lastScope = s;
    return s;
  }
  /** The primary display first (new overlays cascade there). */
  private displays(): DisplayLite[] {
    return [...this.disp].sort((a, b) => Number(b.primary) - Number(a.primary)).map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor }));
  }
  private sizeOf(key: OverlayKey): Size {
    const p = this.store.profile();
    const own = Object.prototype.hasOwnProperty.call(p.sizes, key) ? p.sizes[key] : undefined;
    const login = key.startsWith('login:') && Object.prototype.hasOwnProperty.call(p.sizes, 'login') ? p.sizes.login : undefined;
    return own ?? login ?? p.size;
  }
  private visible(): Set<OverlayKey> {
    return this.visibleOf(this.overlays.entries().filter((e) => !e.hidden).map((e) => ({ key: e.key, windowId: e.windowId }))); // gone for 45 s: hidden
  }
  private visibleFor(key: OverlayKey, windowId: number): boolean { return this.visibleOf([{ key, windowId }]).has(key); }
  private visibleOf(overlays: { key: OverlayKey; windowId: number | null }[]): Set<OverlayKey> {
    return visibleKeys({ profile: this.store.profile(), overlays, activeWindowId: this.activeId, eveActive: this.visibility.eveActive(), hiddenAll: this.visibility.hiddenAll });
  }

  // ---- host events --------------------------------------------------------------------------------------------------------------------
  private onActive(id: number | null): void {
    this.activeId = id;
    this.activeSeq++;
    this.postState(); // the state carries the window that is active NOW, read here; no state is ever sent from an older read
    this.visibility.setEveActive(id !== null, this.gs.hideDelayMs);
    if (id !== null) void this.overlays.raiseFor(id);
    this.schedule();
  }

  private onStore(e: string): void {
    if (e === 'profile') { const mode = this.store.profile().layoutMode; if (mode !== this.lastMode) { this.lastMode = mode; this.clearUndo(); this.clearSelection(); } if (this.store.profile().locked) { this.clearSelection(); this.clearUndo(true); } void this.hotkeys.register(); this.broadcastConfig(); this.badges.reconcileAll({ retry: true }); this.schedule(); }
    else if (e === 'names') { void this.hotkeys.register(); this.schedule(); }
    else if (e === 'statusSettings') { this.status?.settingsChanged(); this.badges.reconcileAll({ retry: true }); }
  }

  private async readSettings(): Promise<void> {
    let raw: Record<string, unknown> = {};
    try { raw = await askAgain(() => this.eve.settings.get(), { sleep: this.sleep }); } catch { /* defaults (rate_limited only after the backoff) */ }
    this.gs = globalSettings(raw);
    this.changed();
  }

  // ---- the bus ------------------------------------------------------------------------------------------------------------------------
  private post(m: ToOverlay | ToBadge): void {
    if (!isToOverlay(m) && !isToBadge(m)) return; // never send what the pages would drop
    try { this.ch.postMessage(m); } catch { /* the channel is closed */ }
  }
  /** Tells every overlay which window is active and whether all are hidden, read now. Unless `force`, only when that changed since the last one. */
  private postState(force = false): void {
    const sig = `${String(this.activeId)}|${String(this.visibility.hiddenAll)}`;
    if (!force && sig === this.stateSent) return;
    this.stateSent = sig;
    this.post({ t: 'state', activeWindowId: this.activeId, hidden: this.visibility.hiddenAll });
  }
  private broadcastConfig(): void {
    const m = migrateProfile(this.store.profile());
    if (!m.ok) return;
    // Only keys the plugin knows (an overlay or a listed window), at most 64: the page drops a config with more, and a dropped config is a missed profile change.
    const known = new Set<string>([...this.overlays.keys(), ...this.wins.map((w) => w.key).filter((k): k is string => k !== null)]);
    this.post({ t: 'config', profile: m.profile, settings: { ...this.gs }, skipped: [...this.skipped].filter((k) => known.has(k)).slice(0, LIMITS.overlays) });
  }

  /** What a badge page needs of the config (profile, skipped), for the badge pages only. */
  private sendBadgeConfig(): void {
    const m = migrateProfile(this.store.profile());
    if (!m.ok) return;
    const known = new Set<string>([...this.overlays.keys(), ...this.wins.map((w) => w.key).filter((k): k is string => k !== null)]);
    this.post({ t: 'bconfig', profile: m.profile, skipped: [...this.skipped].filter((k) => known.has(k)).slice(0, LIMITS.overlays) });
  }

  private onBus(data: unknown): void {
    if (!isToMain(data)) return;
    const m: ToMain = data;
    switch (m.t) {
      case 'hello': this.helloKeys.add(m.overlayKey); this.armHello(); break;
      case 'placed': this.onPlaced(m.overlayKey, m.bounds); break;
      case 'select': this.onSelect(m.overlayKey); break;
      case 'gmove': this.onGroupStep(m.overlayKey, m.dx, m.dy, 1); break; // the offset since the drag began, not a step
      case 'gresize': this.onGroupStep(m.overlayKey, null, null, m.factor); break;
      case 'toggleSkip':
        if (!isCharKey(m.overlayKey) || !this.overlays.has(m.overlayKey)) break; // login spots have no character to skip; only an overlay of ours can ask
        this.skipped = toggleSkip(this.skipped, m.overlayKey);
        this.setUndo(skipRecord(m.overlayKey, this.skipped.has(m.overlayKey), this.nameOf(m.overlayKey)));
        this.broadcastConfig();
        this.changed();
        break;
      case 'error': this.errors.set(m.code, (this.errors.get(m.code) ?? 0) + 1); break;
      case 'bhello': {
        this.helloIds.delete(m.overlayId); // re-added last: the set keeps arrival order
        this.helloIds.add(m.overlayId);
        if (this.helloIds.size > LIMITS.overlays) this.helloIds.delete(this.helloIds.values().next().value as number); // bounded: the oldest id goes, so stale ones never keep a live page out
        this.armHello();
        break;
      }
    }
  }

  private armHello(): void {
    if (this.helloTimer !== null) return;
    this.helloTimer = setTimeout(() => { this.helloTimer = null; this.answerHellos(); }, HELLO_COALESCE_MS);
  }
  /** One config and one state for all the hellos together, then each overlay's own bind and place. A hello from an overlay that is not registered yet waits for the next pass. */
  private answerHellos(): void {
    if (!this.loaded || (this.helloKeys.size === 0 && this.helloIds.size === 0)) return;
    const ready = [...this.helloKeys].filter((k) => this.overlays.has(k));
    const readyIds = [...this.helloIds].filter((id) => this.badges.hasId(id)); // a badge page whose overlay is not registered yet waits for the next pass
    if (ready.length === 0 && readyIds.length === 0) return;
    if (ready.length > 0) this.broadcastConfig(); // thumbnail pages answer a config with a geometry round; a badge bind gets a config of its own instead
    if (readyIds.length > 0) this.sendBadgeConfig();
    const layers: OverlayKey[] = [];
    for (const id of readyIds) { this.helloIds.delete(id); const k = this.badges.keyOfId(id); if (this.badges.bindById(id) && k !== null) layers.push(k); }
    if (layers.length > 0) { // a frame layer that has just bound missed the bind, the state and the selection posted before it listened
      this.postState(true);
      const names = this.store.names();
      for (const k of layers) { this.overlays.bindOne(k, names); if (this.selected.has(k)) this.post({ t: 'selection', overlayKey: k, selected: true }); }
    }
    if (ready.length === 0) return;
    for (const k of ready) this.helloKeys.delete(k);
    this.postState(true);
    const names = this.store.names();
    const layout = this.effectiveLayout(this.scope());
    for (const k of ready) this.overlays.bindOne(k, names);
    this.overlays.apply(layout, this.displays(), { only: new Set(ready), force: true });
    for (const k of ready) this.sendStatus(k);
  }
  /** The overlay that said hello gets the status its key has now (a reloaded overlay page starts empty). */
  private sendStatus(k: OverlayKey): void {
    const v = isCharKey(k) ? this.status?.view(k) ?? null : null;
    if (v !== null) this.post({ t: 'status', overlayKey: k, view: v });
    const bid = this.badges.badgeIdOf(k);
    if (bid !== null) this.post({ t: 'bbound', overlayKey: k, badgeId: bid });
    if (this.selected.has(k)) this.post({ t: 'selection', overlayKey: k, selected: true }); // a reloaded page regains its data-selected
    if (this.badges.isFallback(k)) this.post({ t: 'bfallback', overlayKey: k, on: true }); // a reloaded thumbnail page learns that its badge overlay could not open
  }

  private onPlaced(key: OverlayKey, bounds: Rect): void {
    if (!this.overlays.has(key)) return;
    const scope = this.scope();
    this.seedRest(scope); // a docked overlay has a rest rect before the first move of a scope writes the set down: never its tile
    const have = this.store.layout(scope);
    const was = this.overlays.get(key)?.bounds ?? null; // where the page was before this edit (the tile, for a docked one)
    // The undo record is taken BEFORE anything is written: the layout entry, else the rect the main page last knew (the page posts `placed` only at the end of an edit).
    const prev = Object.prototype.hasOwnProperty.call(have, key) ? have[key] : was;
    let rec = layoutRecord(scope, key, prev ?? null, bounds, this.nameOf(key));
    const g = this.endGroup(key, scope);
    this.overlays.noteBounds(key, bounds);
    const docks = this.docks();
    const decision = g === null ? this.dropDecision(key, bounds, was) : null;
    if (g !== null) { // a group edit ends: every follower is placed, one undo record for the group. A docked tile is not moved by a group: it snaps back to its tile.
      const free = (k: OverlayKey): boolean => docks[k] === undefined;
      const fol = new Map([...g.after].filter(([k]) => free(k)));
      const after = new Map<OverlayKey, Rect>([...fol, ...(free(key) ? [[key, bounds] as [OverlayKey, Rect]] : [])]);
      // The followers get the last batch first (the tick that `placed` cut short), then a place each, so a page re-bases on a window that is already there.
      void this.overlays.follow(fol, (k) => this.badges.badgeIdOf(k)).then(() => { for (const [k, r] of fol) this.post({ t: 'place', overlayKey: k, bounds: { ...r } }); });
      rec = groupRecord(scope, new Map<OverlayKey, Rect | null>([...g.before, [key, g.before.get(key) ?? prev ?? null]].filter(([k]) => free(k as OverlayKey)) as [OverlayKey, Rect | null][]), after);
      g.after = fol;
    }
    // The first move in a scope writes the whole set down, so a later switch back finds every overlay where it was.
    for (const o of this.overlays.entries()) if (o.key !== key && !Object.prototype.hasOwnProperty.call(have, o.key)) this.store.place(scope, o.key, o.bounds);
    const dockedAfter = g !== null ? docks[key] !== undefined : decision !== null && decision.target !== null; // a docked overlay keeps the spot it rests at
    if (dockedAfter) { if (!Object.prototype.hasOwnProperty.call(have, key) && prev !== null) this.store.place(scope, key, prev); } else this.store.place(scope, key, bounds);
    if (g !== null) for (const [k, r] of g.after) this.store.place(scope, k, r);
    if (g !== null) { this.setUndo(rec); this.retile(); return; }
    if (decision === null) { this.setUndo(rec); return; }
    if (decision.target === decision.cur) { if (decision.cur !== null) this.retile(); else this.setUndo(rec); return; } // a snap back changes nothing: the last real step stays
    const dockRec = this.planDock(scope, key, decision.target, prev ?? null);
    this.setUndo(dockRec);
    void this.writeDocks({ [key]: decision.target }).then((ok) => { if (!ok && dockRec !== null && this.undoRec === dockRec) this.clearUndo(); }); // a dock that did not happen is no step to undo
  }

  // ---- regions -----------------------------------------------------------------------------------------------------------------
  // Region geometry (`Profile.regions`) and the dock (`Profile.regionOf`, a key -> region id map whose KEY ORDER is the dock order) are profile-wide, whatever the layout
  // scope. A docked overlay is SHOWN at its tile, but the tile is never written into a layout: the stored rect stays the spot it had before the dock, for when it undocks
  // (`effectiveLayout`: the stored layout with the tiles laid over it, what every `place` is sent from). Members of a region are its open overlays in dock order; the
  // newest one is the leftover when the region is too small, and a member that does not fit is shown at its stored rect. Locked: no dock or undock by drop.
  // `pending` holds the docks whose profile write is still running, so a pass or a drop in between sees the dock that was just decided, not the old one.
  private pending: DockEntry[] = [];
  /** The dock now: the stored one with the writes that have not landed yet laid over it (a region that is gone is not assigned). */
  private docks(): Record<OverlayKey, string> {
    const p = this.store.profile();
    let out: Record<OverlayKey, string> = { ...(p.regionOf ?? {}) };
    const valid = (id: string): boolean => (p.regions ?? []).some((r) => r.id === id);
    for (const e of this.pending) out = applyDock(out, valid, e);
    return out;
  }
  private membersOf(docks: Record<OverlayKey, string>, id: string): OverlayKey[] { return Object.keys(docks).filter((k) => docks[k] === id && this.overlays.has(k)); }
  /** The stored layout of the scope with every docked overlay at its tile. */
  private effectiveLayout(scope: Scope): Record<string, Rect> {
    this.seedRest(scope);
    const out = this.store.layout(scope);
    const p = this.store.profile();
    if (p.regions === undefined) return out;
    const docks = this.docks();
    for (const region of p.regions) Object.assign(out, regionRects(region, this.membersOf(docks, region.id)).rects);
    return out;
  }
  /** A docked overlay with no stored rect in the scope (a per-character scope nobody has moved anything in) gets a rest rect: the flat layout's entry, else its cascade spot. Never its tile:
   *  the tile is not a place the overlay can go back to when it leaves the region. */
  private seedRest(scope: Scope): void {
    const docks = this.docks();
    if (Object.keys(docks).length === 0) return;
    const have = this.store.layout(scope);
    const flat = scope === 'flat' ? have : this.store.layout('flat');
    const first = this.displays()[0];
    this.overlays.entries().forEach((e, i) => {
      if (docks[e.key] === undefined || Object.prototype.hasOwnProperty.call(have, e.key)) return;
      if (Object.prototype.hasOwnProperty.call(flat, e.key)) this.store.place(scope, e.key, flat[e.key]);
      else if (first !== undefined) this.store.place(scope, e.key, cascadeSpot(i, first, this.sizeOf(e.key)));
    });
  }
  /** The regions of the profile in force. */
  regions(): Region[] { return (this.store.profile().regions ?? []).map((r) => ({ id: r.id, name: r.name, rect: { ...r.rect } })); }
  /** The open overlays docked in a region in dock order (the tile order), how many thumbnails the region can hold at all (`capacity`), how many of the members fit (`fits`, at most the
   *  capacity) and the ones that do not (`unplaced`, the newest); null for an unknown region. */
  regionInfo(id: string): RegionInfo | null {
    const region = (this.store.profile().regions ?? []).find((r) => r.id === id);
    if (region === undefined) return null;
    const members = this.membersOf(this.docks(), id);
    const t = regionRects(region, members);
    const capacity = regionRects(region, Array.from({ length: LIMITS.overlays }, (_v, i) => `cap:${i}`)).fits;
    return { members, capacity, fits: t.fits, unplaced: t.unplaced };
  }
  /** The name a thumbnail goes by in the settings: the character's name, "Login N" for a login spot, '' for a character with no name. */
  memberName(key: OverlayKey): string { return displayName(key, isCharKey(key) ? this.store.names()[key] ?? null : null); }
  /** Adds a region (at most LIMITS.regions; the rect must pass the profile rules). Its id is returned. */
  async addRegion(name: string, rect: Rect): Promise<{ ok: true; id: string } | { ok: false; error: RegionError }> {
    if (typeof name !== 'string' || name.trim() === '') return { ok: false, error: 'name' };
    let id = '';
    const res = await this.editRegions((regions) => {
      if (regions.length >= LIMITS.regions) return 'limit';
      id = newProfileId(regions.map((x) => x.id));
      regions.push({ id, name: name.trim(), rect: { x: rect?.x, y: rect?.y, width: rect?.width, height: rect?.height } });
      return null;
    }, 'rect');
    return res.ok ? { ok: true, id } : res;
  }
  /** Renames a region and/or moves or resizes it; its members tile again. */
  async updateRegion(id: string, change: { name?: string; rect?: Rect }): Promise<RegionResult> {
    if (change.name !== undefined && (typeof change.name !== 'string' || change.name.trim() === '')) return { ok: false, error: 'name' };
    return this.editRegions((regions) => {
      const r = regions.find((x) => x.id === id);
      if (r === undefined) return 'unknown';
      if (change.name !== undefined) r.name = change.name.trim();
      if (change.rect !== undefined) r.rect = { x: change.rect.x, y: change.rect.y, width: change.rect.width, height: change.rect.height };
      return null;
    }, 'rect');
  }
  /** Removes a region: its members are undocked and go back to the spots stored for them. Not undoable, so the undo record is forgotten. */
  async removeRegion(id: string): Promise<RegionResult> {
    const res = await this.editRegions((regions, regionOf) => {
      const i = regions.findIndex((x) => x.id === id);
      if (i < 0) return 'unknown';
      regions.splice(i, 1);
      for (const k of Object.keys(regionOf)) if (regionOf[k] === id) delete regionOf[k];
      return null;
    }, 'rect');
    if (res.ok) this.clearUndo();
    return res;
  }
  /** Docks an overlay in a region (or, with null, takes it out); it tiles at once, as the newest member. Undoable like a dock by drop. */
  async assign(key: OverlayKey, regionId: string | null): Promise<RegionResult> {
    if (!isOverlayKey(key)) return { ok: false, error: 'key' };
    const p = this.store.profile();
    if (regionId !== null && !(p.regions ?? []).some((r) => r.id === regionId)) return { ok: false, error: 'unknown' };
    const scope = this.scope();
    const prev = this.overlays.has(key) ? this.restRect(scope, key) : null;
    if (prev !== null && !Object.prototype.hasOwnProperty.call(this.store.layout(scope), key)) this.store.place(scope, key, prev); // where it is now is where it goes back to
    const rec = this.overlays.has(key) ? this.planDock(scope, key, regionId, prev) : null;
    const res = await this.editRegions((regions, regionOf) => {
      const next = applyDock(regionOf, (id) => regions.some((r) => r.id === id), { docks: { [key]: regionId } });
      for (const k of Object.keys(regionOf)) delete regionOf[k];
      Object.assign(regionOf, next);
      return null;
    }, 'limit');
    if (res.ok) this.setUndo(rec);
    return res;
  }
  /** Moves a docked, open overlay to place `to` (0 = first tile) among the open members of its region, in dock order; `to` is clamped. Not undoable (the board has no text for it). */
  async moveMember(regionId: string, key: OverlayKey, to: number): Promise<RegionResult> {
    if (!isOverlayKey(key) || typeof to !== 'number' || !Number.isFinite(to)) return { ok: false, error: 'key' };
    return this.editRegions((regions, regionOf) => {
      if (!regions.some((r) => r.id === regionId)) return 'unknown';
      const all = Object.keys(regionOf).filter((k) => regionOf[k] === regionId);
      if (!all.includes(key) || !this.overlays.has(key)) return 'key';
      const open = all.filter((k) => this.overlays.has(k) && k !== key);
      open.splice(Math.min(Math.max(Math.trunc(to), 0), open.length), 0, key);
      let n = 0;
      const slots = all.map((k) => (this.overlays.has(k) ? open[n++] : k)); // the closed ones keep their slots
      const keys = Object.keys(regionOf);
      const next: Record<OverlayKey, string> = {};
      let j = 0;
      for (const k of keys) { if (regionOf[k] === regionId) next[slots[j++]] = regionId; else next[k] = regionOf[k]; }
      for (const k of keys) delete regionOf[k];
      Object.assign(regionOf, next);
      return null;
    }, 'key');
  }

  /** Runs one validated edit of `regions` and `regionOf` as one profile write: whatever the profile rules (migrateProfile) would drop makes the edit fail with `dropped`. */
  private async editRegions(edit: (regions: Region[], regionOf: Record<OverlayKey, string>) => RegionError | null, dropped: RegionError): Promise<RegionResult> {
    let err: RegionError | null = null;
    try {
      await this.store.updateProfile((p) => {
        const regions: Region[] = (p.regions ?? []).map((r) => ({ id: r.id, name: r.name, rect: { ...r.rect } }));
        const regionOf: Record<OverlayKey, string> = { ...(p.regionOf ?? {}) };
        err = edit(regions, regionOf);
        if (err !== null) return null;
        const { regions: _r, regionOf: _o, ...rest } = p;
        const next: Profile = { ...rest, ...(regions.length > 0 ? { regions } : {}), ...(Object.keys(regionOf).length > 0 ? { regionOf } : {}) };
        const m = migrateProfile(next);
        const kept = m.ok ? m.profile : null;
        const same = kept !== null && JSON.stringify((kept.regions ?? []).map((r) => [r.id, r.rect])) === JSON.stringify(regions.map((r) => [r.id, r.rect]))
          && JSON.stringify(kept.regionOf ?? {}) === JSON.stringify(regionOf);
        if (!same) { err = dropped; return null; }
        return next;
      });
    } catch { return { ok: false, error: 'storage' }; }
    if (err !== null) return { ok: false, error: err };
    this.retile();
    return { ok: true };
  }
  /** Writes the dock of the given overlays (region id, or null = none) into the profile in one write, then tiles; `order` restores a dock order (an undo). Until the write has landed the
   *  dock is in `pending`, where `docks()` sees it; a write that fails drops it again. A region that is gone is not assigned. False when the dock did not happen (the 64-entry cap, or a failed write). */
  private async writeDocks(docks: Record<OverlayKey, string | null>, order?: readonly OverlayKey[]): Promise<boolean> {
    const entry: DockEntry = { docks: { ...docks }, ...(order === undefined ? {} : { order: [...order] }) };
    const p0 = this.store.profile();
    const valid0 = (id: string): boolean => (p0.regions ?? []).some((r) => r.id === id);
    if (Object.keys(applyDock(this.docks(), valid0, entry)).length > LIMITS.overlays) return false;
    this.pending.push(entry);
    this.retile();
    let ok = true;
    try {
      await this.store.updateProfile((p) => {
        const valid = (id: string): boolean => (p.regions ?? []).some((r) => r.id === id);
        const regionOf = applyDock(p.regionOf ?? {}, valid, entry);
        if (Object.keys(regionOf).length > LIMITS.overlays) { ok = false; return null; }
        const { regionOf: _o, ...rest } = p;
        return { ...rest, ...(Object.keys(regionOf).length > 0 ? { regionOf } : {}) };
      });
    } catch { ok = false; /* storage not writable: the dock stays as it was */ }
    this.pending = this.pending.filter((e) => e !== entry);
    this.retile();
    return ok;
  }
  /** Sends the pages the rects they should be at now (stored layout plus tiles); the ones already there get nothing. */
  private retile(): void { this.overlays.apply(this.effectiveLayout(this.scope()), this.displays()); }
  /** Where an overlay rests when it is not docked: its stored rect, else the rect the main page knows. */
  private restRect(scope: Scope, key: OverlayKey): Rect | null {
    this.seedRest(scope);
    const have = this.store.layout(scope);
    return Object.prototype.hasOwnProperty.call(have, key) ? have[key] : this.overlays.get(key)?.bounds ?? null;
  }
  /** The dock record for putting `key` into `target` (null = out of every region); `prev` is the rect it rests at (the stored layout does not change by a dock). */
  private planDock(scope: Scope, key: OverlayKey, target: string | null, prev: Rect | null): UndoRecord | null {
    const p = this.store.profile();
    const was = this.docks()[key] ?? null;
    if (was === target) return null;
    const region = (p.regions ?? []).find((r) => r.id === (target ?? was));
    return dockRecord(scope, new Map<OverlayKey, Rect | null>([[key, prev]]), key, was, target !== null, region?.name, this.nameOf(key), Object.keys(this.docks()));
  }
  /** Where an edit of `key` that ended at `bounds` (it was `was` before) leaves it: `cur` is its region now, `target` the region it is in after the drop (null = none). A move whose centre is
   *  in a region docks it, one that leaves its region undocks it, one inside its own region snaps back, and a resize of a docked overlay snaps back (a resize never docks).
   *  Null when regions do not apply (a locked profile, no regions). */
  private dropDecision(key: OverlayKey, bounds: Rect, was: Rect | null): { cur: string | null; target: string | null } | null {
    const p = this.store.profile();
    if (p.locked || p.regions === undefined) return null;
    const cur = this.docks()[key] ?? null;
    const cx = bounds.x + bounds.width / 2, cy = bounds.y + bounds.height / 2;
    const hit = p.regions.find((r) => cx >= r.rect.x && cx < r.rect.x + r.rect.width && cy >= r.rect.y && cy < r.rect.y + r.rect.height)?.id ?? null;
    const resized = was !== null && (was.width !== bounds.width || was.height !== bounds.height);
    const target = cur === null ? (resized ? null : hit) : (resized ? cur : hit);
    if (cur === null && target !== null && Object.keys(this.docks()).length >= LIMITS.overlays) return { cur, target: null }; // the dock list is full: no dock, the drop is a move
    return { cur, target };
  }

  // ---- group select, move and resize -----------------------------------------------------------------------------------------------
  /** The selection set, for the view and the tests. */
  selection(): OverlayKey[] { return [...this.selected]; }
  /** Shift+right click: toggles the thumbnail in the selection. Never on a locked profile, never for an overlay that is not ours. */
  private onSelect(key: OverlayKey): void {
    if (this.store.profile().locked || !this.overlays.has(key)) return;
    const on = !this.selected.has(key);
    if (on) this.selected.add(key); else this.selected.delete(key);
    if (!on && this.group?.anchor === key) this.cancelGroup();
    this.post({ t: 'selection', overlayKey: key, selected: on });
    this.changed();
  }
  /** Forgets the selection and tells every page that was in it (selected:false); `onChange` fires. Also ends a group edit in progress without placing anything. No undo record. (The "Clear selection" button.) */
  clearSelection(): void {
    this.cancelGroup();
    const was = [...this.selected];
    this.selected.clear();
    for (const k of was) this.post({ t: 'selection', overlayKey: k, selected: false });
    if (was.length > 0) this.changed();
  }
  /** An overlay closed: it leaves the selection, ends a group edit that has it, and takes the undo record only when that record has to do with it. */
  private dropKey(k: OverlayKey): void {
    if (this.undoRec !== null && undoInvolves(this.undoRec, k)) this.clearUndo();
    if (this.group !== null) { // a follower that closes leaves the group edit; the others go on (only the anchor ends it)
      if (this.group.anchor === k) this.cancelGroup();
      else { this.group.starts.delete(k); this.group.before.delete(k); }
    }
    if (this.selected.delete(k)) this.changed();
  }
  private cancelGroup(): null {
    if (this.group !== null && this.group.timer !== null) this.clock.clear(this.group.timer);
    this.group = null;
    return null;
  }
  private followers(g: GroupEdit): OverlayKey[] { return [...this.selected].filter((k) => k !== g.anchor && this.overlays.has(k)); }
  /** One step of the dragged or wheeled selected thumbnail: adds to the group's totals; the followers move at most once per GROUP_TICK_MS. */
  private onGroupStep(key: OverlayKey, dx: number | null, dy: number | null, factor: number): void {
    if (this.store.profile().locked || !this.selected.has(key) || this.selected.size < 2 || !this.overlays.has(key)) return;
    if (this.group === null || this.group.anchor !== key) {
      this.cancelGroup();
      const scope = this.scope();
      const have = this.store.layout(scope);
      const before = new Map<OverlayKey, Rect | null>();
      const starts = new Map<OverlayKey, Rect>();
      for (const k of this.selected) {
        const e = this.overlays.get(k);
        if (e === undefined) continue;
        const r = Object.prototype.hasOwnProperty.call(have, k) ? have[k] : e.bounds;
        before.set(k, { ...r });
        starts.set(k, { ...e.bounds });
      }
      this.group = { anchor: key, scope, before, starts, dx: 0, dy: 0, factor: 1, dirty: false, timer: null };
    }
    const g = this.group;
    if (dx !== null && dy !== null) { g.dx = dx; g.dy = dy; } else g.factor *= factor;
    g.dirty = true;
    if (g.timer === null) g.timer = this.clock.set(() => { g.timer = null; if (this.group === g) void this.flushGroup(g); }, GROUP_TICK_MS);
  }
  /** Where a follower is for the group's totals so far: resized from its own top-left by the total factor, moved by the total delta, kept on the display it is on. */
  private followerRect(g: GroupEdit, k: OverlayKey): Rect | null {
    const s = g.starts.get(k);
    if (s === undefined) return null;
    const r = resizeBy(s, g.factor, 'tl');
    return fitToDisplays({ x: r.x + g.dx, y: r.y + g.dy, width: r.width, height: r.height }, this.displays());
  }
  private async flushGroup(g: GroupEdit): Promise<void> {
    if (!g.dirty) return;
    g.dirty = false;
    const rects = new Map<OverlayKey, Rect>();
    for (const k of this.followers(g)) { const r = this.followerRect(g, k); if (r !== null) rects.set(k, r); }
    await this.overlays.follow(rects, (k) => this.badges.badgeIdOf(k));
  }
  /** The anchor's `placed`: the group edit is over. Returns the final rect of every follower and the rects they had before, or null when no group edit was running for `key` (or its scope changed: the followers were re-based). */
  private endGroup(key: OverlayKey, scope: Scope): { after: Map<OverlayKey, Rect>; before: Map<OverlayKey, Rect | null> } | null {
    const g = this.group;
    if (g === null || g.anchor !== key) return null;
    if (g.scope !== scope) { // the scope changed under the edit (a per-active switch): the followers go to where THAT layout has them
      const keys = new Set(this.followers(g));
      this.cancelGroup();
      this.overlays.apply(this.effectiveLayout(scope), this.displays(), { only: keys, force: true });
      return null;
    }
    this.cancelGroup();
    const after = new Map<OverlayKey, Rect>();
    for (const k of this.followers(g)) { const r = this.followerRect(g, k); if (r !== null) after.set(k, r); }
    return { after, before: g.before };
  }
}

// ---- HostGroups ---------------------------------------------------------------------------------------------------------------------
// The cached host answer: one HostAnswer from characters.groups() plus characters.list(), read on triggers (MainApp says which), single flight, with a bounded
// backoff after a failed read. A failed read keeps the last answer. Nothing here is persisted. Design: docs/superpowers/specs, host groups.
// It lived in app/hostgroups.ts until desktop 0.4.0, where Windows Defender removed that file as a false positive (2026-12-10); MainApp is its only user.
/** The waits after a failed read; after the last one only a trigger reads. */
export const BACKOFF_MS: readonly number[] = [2000, 5000, 15000, 30000, 60000];
/** unread: no read has succeeded yet (also while the first one runs); ok: the last read succeeded; failed: the last read failed (the answer, if any, is the older one). */
export type ReadState = 'unread' | 'ok' | 'failed';

export class HostGroups {
  private ans: HostAnswer | null = null;
  private st: ReadState = 'unread';
  private reading = false;
  private again = false;
  private step = 0; // the next wait of BACKOFF_MS; 0 after a success
  private timer: unknown = null;
  private listeners = new Set<() => void>();

  constructor(
    private ns: Pick<CharactersNamespace, 'groups' | 'list'> | undefined,
    private o: { timers?: Timers<unknown>; sleep?: Sleep; onAnswer?: (a: HostAnswer) => void } = {},
  ) {}

  /** False without the `characters` namespace: no call is ever made. */
  get available(): boolean { return this.ns !== undefined; }
  state(): ReadState { return this.st; }
  /** The last good answer, or null before the first one. A copy. */
  answer(): HostAnswer | null { return this.ans === null ? null : { groups: this.ans.groups.map((g) => ({ ...g, members: g.members.map((m) => ({ ...m })) })) }; }
  /** What importDoc takes as `hostGroups`: id and name of each group of the cached answer; null when nothing was read. */
  importGroups(): { id: string; name: string }[] | null { return this.ans === null ? null : this.ans.groups.map((g) => ({ id: g.id, name: g.name })); }
  onChange(cb: () => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit(): void { for (const l of [...this.listeners]) { try { l(); } catch { /* a listener must not break the reads */ } } }

  /** "Try again" from the view: the same as any trigger. */
  retry(): void { this.trigger(); }

  /** Ask for a read. During a read it asks once more after it ends; during a backoff wait it reads at once. */
  trigger(): void {
    if (this.ns === undefined) return;
    if (this.reading) { this.again = true; return; }
    this.clearTimer();
    void this.run();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    (this.o.timers ?? realTimers).clear(this.timer);
    this.timer = null;
  }

  private async run(): Promise<void> {
    const ns = this.ns;
    if (ns === undefined) return;
    this.reading = true;
    const sleep = this.o.sleep ?? realSleep;
    try {
      for (;;) {
        this.again = false;
        const [g, l] = await Promise.allSettled([askAgain(() => ns.groups(), { sleep }), askAgain(() => ns.list(), { sleep })]);
        const res = applyRead(
          this.ans,
          g.status === 'fulfilled' ? { ok: true, value: g.value } : { ok: false },
          l.status === 'fulfilled' ? { ok: true, value: l.value } : { ok: false },
        );
        this.ans = res.answer;
        this.st = res.failed ? 'failed' : 'ok';
        if (!res.failed) this.step = 0;
        if (!this.again) break;
      }
    } finally { this.reading = false; }
    if (this.st === 'failed') this.wait();
    if (this.ans !== null) { try { this.o.onAnswer?.(this.ans); } catch { /* the caller's write must not break the reads */ } }
    this.emit();
  }

  private wait(): void {
    if (this.step >= BACKOFF_MS.length) return; // after the last step only a trigger reads
    const ms = BACKOFF_MS[this.step++];
    this.timer = (this.o.timers ?? realTimers).set(() => { this.timer = null; this.trigger(); }, ms);
  }
}
