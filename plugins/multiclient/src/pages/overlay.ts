// The overlay page: one per client thumbnail. It draws only AROUND the slot the host paints (a border band and a label band, from the design board),
// owns the slot (attach, re-point, opacity, hover zoom), maps the pointer through the pure state machine in logic/input.ts, and talks to the main page
// over the page bus (BroadcastChannel). All geometry changes go through one serial loop (`kick`), so a drag, a wheel notch and a zoom never interleave.
import type { DisplayInfo, EveCyno, OverlayInfo, ThemeInfo, ThumbnailPointer, WindowInfo } from '@eve-cyno/plugin-api';
import { api } from '../host.js';
import { CHANNEL, isToOverlay, type BusStatus, type ToBadge, type ToMain, type ToOverlay } from '../bus.js';
import { fitToDisplays, placeOnDisplay, resizeBy, slotRect, snap } from '../logic/geometry.js';
import { isOverlayKey } from '../logic/ids.js';
import { step, type InputAction, type InputState, type PointerLite } from '../logic/input.js';
import { bandBackground, canZoom, chromeOf, displayName, motionOf, outlineOf, placeholderOf, slotOpacity, staleDelay, statusDraw, themeVars, zoomAnchorOf, zoomedOverlay, type Chrome, type Density, type Motion, type SlotState, type StatusDraw } from '../logic/overlayview.js';
import { Leavers, leaveMs, reconcile, refresh } from './keep.js';
import { defaultProfile } from '../logic/profile.js';
import { chipAria, chipDetail, chipIcon, chipTitle, chipWord, formatClock } from '../logic/statustext.js';
import type { Chip } from '../vendor/gamelog-state/index.js';
import type { CharKey, GlobalSettings, OverlayKey, Profile, Rect } from '../logic/types.js';

const HOOKS = ['overlay', 'label', 'name', 'lock', 'skip', 'state-msg', 'chip', 'chip-clock', 'seg', 'seg-more', 'placeholder'] as const;
const SVG = 'http://www.w3.org/2000/svg';
const RETRY_MS = 2000; // an `unavailable` slot is pointed at its window again after this long
const PLACED_MS = 350; // wheel notches end one resize this long after the last
const CLOCK_MS = 1000; // the stalled clock of the chip ticks once a second

type Slot = { id: number; windowId: number };

const same = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const copy = (r: Rect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });

function mk(tag: string, cls: string, hook?: (typeof HOOKS)[number]): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (hook !== undefined) e.setAttribute('data-t', hook);
  return e;
}
function icon(id: string): SVGElement {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('class', 'mc-ico');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  const u = document.createElementNS(SVG, 'use');
  u.setAttribute('href', `#${id}`);
  s.appendChild(u);
  return s;
}
function mark(cls: string, hook: (typeof HOOKS)[number], text: string, sym: string): HTMLElement {
  const e = mk('span', cls, hook);
  e.setAttribute('role', 'img');
  e.setAttribute('aria-label', text);
  e.setAttribute('title', text);
  e.appendChild(icon(sym));
  return e;
}

const LIMITED_TRIES = 12; // `connect`: tries at the start
const LIMITED_DOUBLINGS = 6; // later rounds: the wait doubles up to 16 x the pause and then stays there (the rate is capped, not the lifetime)
const isLimited = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'rate_limited';

export class OverlayPage {
  private readonly o: NonNullable<EveCyno['overlays']>;
  private readonly t: NonNullable<EveCyno['thumbnails']>;
  private readonly w: NonNullable<EveCyno['windows']>;
  private readonly root: HTMLElement;
  private readonly ch: BroadcastChannel;
  private self!: OverlayInfo;
  private key!: OverlayKey;
  // what the main page told us
  private profile: Profile = defaultProfile('p0', 'Default');
  private settings: GlobalSettings = { snap: true, zoomOnHover: false, zoomFactor: 2, hideDelayMs: 0 };
  private skipped = new Set<CharKey>();
  private windowId: number | null = null;
  private name: string | null = null;
  private activeId: number | null = null;
  private density: Density = 'normal';
  private motion: Motion | null = null; // the resolved level of the theme; null until the theme arrives
  private strip: HTMLElement | null = null; // the label band, kept across renders so a chip in it keeps its fade clock
  private shown: { key: string; el: HTMLElement } | null = null; // the chip or segment in the band, keyed by look and chip id
  private readonly leavers = new Leavers(); // chips that are fading out
  private readonly fixed = new Map<string, { key: string; el: HTMLElement }>(); // lock, skip, name and state nodes of the band, kept between renders
  private badgeSync = false; // a badge overlay opened while this thumbnail is hover-zoomed: the next round puts it at the applied (zoomed) rect first
  private badgeSlotSent: SlotState = 'live'; // the slot state the badge page has been told
  private badgeId: number | null = null; // the host id of this thumbnail's badge overlay (Badges look), told by the main page
  private selected = false; // in the main page's group selection (told by `selection`, never saved)
  private fallback = false; // Badges look whose badge overlay could not open: the status is drawn as Chip
  private statusView: BusStatus | null = null; // the last status the main page sent for this key
  private clockTimer: ReturnType<typeof setInterval> | null = null; // runs only while the chip shows a running clock
  // the slot
  private slot: Slot | null = null;
  private slotState: SlotState = 'live';
  private slotRectApplied: Rect | null = null;
  private ph: HTMLElement | null = null; // the colour box tile (the board's .mc-ov-ph): drawn in place of the live slot while the profile boxes this key
  private opacityApplied = -1;
  private listed: WindowInfo[] = [];
  private listArrived = false; // a window list has come: an empty `listed` means "no windows", not "not asked yet"
  private displays: DisplayInfo[] = [];
  private others: Rect[] = [];
  // geometry: `base` is the overlay unzoomed (what is saved), `applied` is what the host has now (zoomed or not)
  private base: Rect | null = null;
  private applied: Rect | null = null;
  private zoomHold = false; // a zoom the host refused (or an outside move while zoomed): no new zoom until the pointer leaves
  private input: InputState = { drag: null, hover: false };
  private moved = false;
  private dragFrom: { x: number; y: number } | null = null; // where the dragged base was when this drag began (the group move reports the offset from it)
  private resized = false;
  private needRepoint = false;
  private loop: Promise<void> | null = null;
  private again = false;
  private full = false; // the next round reads self() and fits the geometry; a round without it only syncs the opacity (a change of the active window)
  private lastHover = false;
  private lastDrag = false;
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private placedTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private bound = false;
  private attaching = false;
  private awaiting = false; // a slot was just pointed at a window: its next state event settles it
  private errSeen = new Set<string>(); // codes already posted since the last error-free round
  private roundFailed = false;
  private gen = 0; // bumped by dropSlot: an attach or update that was started before it is void
  private pendingBind: Extract<ToOverlay, { t: 'bind' }> | null = null; // a bind the window list contradicted: re-checked on every list change
  private goodBase: Rect | null = null; // the last unzoomed rect the host accepted
  private restoring = false;
  private zoomMemo: { key: string; want: Rect } | null = null; // the zoom step the host accepted for this hover
  private attachEvent = false; // a state event came while an attach was in flight
  private failStage: 'slot' | 'overlay' = 'overlay';
  // `rate_limited` is the host's cap of 100 calls a second per plugin, which ten pages and the main page can hit together at start: it is retried, not given up on.
  private limitedTries = 0;
  private connecting = false;
  private limitedPending = false; // a wanted rect the host refused with rate_limited and a round will ask for again
  private placedWaiting = false;
  private limitedTimer: ReturnType<typeof setTimeout> | null = null;
  private limitedPause = 250; // ms; the first retry waits this plus up to as much again

  constructor(private readonly eve: EveCyno) {
    this.o = eve.overlays!;
    this.t = eve.thumbnails!;
    this.w = eve.windows!;
    this.root = document.querySelector('[data-t="overlay"]') as HTMLElement;
    this.ch = new BroadcastChannel(CHANNEL);
  }

  async start(): Promise<void> {
    const self = await this.selfAtStart();
    if (!self || !isOverlayKey(self.key)) return;
    this.setup(self);
    await this.connect();
  }

  /** The page's identity. A crash restart opens the main page and every overlay at once, so the host's per-plugin cap may refuse this first call: a page that
   *  gave up here would never set up, never say hello and stay empty for good, so a refusal for the cap is asked again (at a capped, jittered rate); any other error
   *  ends the start as before. */
  private async selfAtStart(): Promise<OverlayInfo | null> {
    for (let n = 0; ; n++) {
      try { return await this.o.self(); } catch (e) {
        if (!isLimited(e)) throw e;
        await new Promise<void>((r) => setTimeout(r, this.limitedWait(n)));
      }
    }
  }

  /** Takes the overlay's identity and registers every handler (no host call yet). */
  setup(self: OverlayInfo): void {
    if (!isOverlayKey(self.key)) return;
    this.self = self;
    this.key = self.key;
    this.base = copy(self.bounds);
    this.applied = copy(self.bounds);
    this.goodBase = copy(self.bounds);
    this.ch.onmessage = (ev: MessageEvent): void => { if (isToOverlay(ev.data)) this.onBus(ev.data); };
    void this.eve.theme.get().then((th) => this.applyTheme(th), () => undefined);
    this.eve.theme.onChanged((th) => this.applyTheme(th));
    this.t.onPointer((e) => this.onPointer(e));
    this.t.onState((e) => this.onSlotState(e));
    this.w.onChanged((list) => this.onWindows(list));
    this.w.onDisplaysChanged((d) => { this.displays = d; this.kick(); });
    document.addEventListener('mouseup', (e) => { if (e.button === 2) this.endStale(); });
    // A boxed tile has no slot to carry the pointer: the page maps its own DOM events through the same path. The root has pointer-events:none, so the events
    // target the document element; handlers do nothing while a live slot exists (no double input).
    const el = document.documentElement;
    const kinds: [string, PointerLite['type']][] = [['pointerdown', 'down'], ['pointerup', 'up'], ['pointermove', 'move'], ['pointerenter', 'enter'], ['pointerleave', 'leave'], ['wheel', 'wheel']];
    for (const [name, type] of kinds) el.addEventListener(name, (e) => this.onDom(type, e as MouseEvent), type === 'wheel' ? { passive: false } : undefined); // like the host slot page: the wheel is ours, not the page's scroll
    el.addEventListener('contextmenu', (e) => { if (this.tileLive()) e.preventDefault(); });
    el.addEventListener('lostpointercapture', () => { if (this.tileLive()) this.endStale(); });
    window.addEventListener('blur', () => this.endStale());
    this.render();
  }

  private async connect(): Promise<void> {
    this.connecting = true;
    let gaveUp = false;
    for (let n = 0; ; n++) {
      try {
        await this.w.subscribe();
        this.displays = await this.w.displays();
        this.onWindows(await this.w.list());
        break;
      } catch (e) {
        this.fail(e);
        if (!isLimited(e) || n >= LIMITED_TRIES) { gaveUp = isLimited(e); break; }
        await new Promise<void>((r) => setTimeout(r, this.limitedWait()));
      }
    }
    this.connecting = false;
    if (gaveUp) this.retryLimited(); // the start could not finish: rounds go on asking, at a capped rate
    this.post({ t: 'hello', overlayKey: this.key });
    for (let i = 0; i < 10 && !this.bound; i++) { // the main page may not be listening yet: say hello again until it binds us
      await new Promise<void>((r) => setTimeout(r, 1000));
      if (!this.bound) this.post({ t: 'hello', overlayKey: this.key });
    }
  }

  // ---- bus ----------------------------------------------------------------------------------------------------------------------------
  private post(m: ToMain | ToBadge): void { try { this.ch.postMessage(m); } catch { /* the channel is closed */ } }
  private fail(e: unknown): void {
    const c = (e as { code?: unknown } | null)?.code;
    const code = typeof c === 'string' && c.length >= 1 && c.length <= 64 ? c : 'error';
    this.roundFailed = true;
    if (code === 'rate_limited') this.retryLimited();
    if (this.errSeen.has(code)) return; // once per code until a round without a failure
    this.errSeen.add(code);
    this.post({ t: 'error', overlayKey: this.key, code });
  }

  /** Doubles with every try (capped at 16 x the pause), plus up to as much again at random: ten pages retrying at one pace would keep the host's cap empty for each other. */
  private limitedWait(tries = this.limitedTries): number {
    const w = Math.min(this.limitedPause * 2 ** Math.min(tries, LIMITED_DOUBLINGS), this.limitedPause * 16);
    return w + Math.floor(Math.random() * w);
  }
  private retryLimited(): void {
    if (this.limitedTimer !== null || this.connecting) return; // while `connect` is asking again by itself, no round is added
    this.limitedTries++;
    this.limitedTimer = setTimeout(() => {
      this.limitedTimer = null;
      if (this.slot === null && this.windowId !== null) this.needRepoint = true;
      void this.kick();
    }, this.limitedWait());
  }

  private onBus(m: ToOverlay): void {
    if (m.t === 'config') {
      this.profile = m.profile;
      this.settings = m.settings;
      this.skipped = new Set(m.skipped);
      if (this.ph !== null && !this.boxWanted() && this.windowId !== null) this.needRepoint = true; // box off: attach, the tile goes once the slot is there
    } else if (m.t === 'bind') {
      if (m.overlayKey !== this.key) return;
      this.pendingBind = null; // a newer bind replaces a held one
      this.bound = true;
      this.applyBind(m);
    } else if (m.t === 'place') {
      if (m.overlayKey !== this.key || this.input.drag !== null) return; // a drag in progress owns the place
      if (this.base !== null && this.applied !== null && !same(this.base, this.applied)) this.zoomHold = true; // zoomed now: go to the new base, not around it
      this.base = copy(m.bounds);
    } else if (m.t === 'bbound') {
      if (m.overlayKey !== this.key) return;
      this.badgeId = m.badgeId;
      this.badgeSlotSent = 'live';
      if (m.badgeId !== null) {
        this.pushSlot();
        this.post({ t: 'bhover', overlayKey: this.key, hover: this.input.hover }); // the badge page starts with the hover that is now
        // The badge was created at the rect the main page knew. Opened while zoomed, during a drag, or within 350 ms of a wheel resize (all moved the thumbnail since), it is put at the applied rect.
        const moving = this.input.drag !== null || this.resized || this.placedTimer !== null;
        if (moving || (this.base !== null && this.applied !== null && !same(this.base, this.applied))) { this.badgeSync = true; this.kick(); }
      }
      return;
    } else if (m.t === 'selection') {
      if (m.overlayKey !== this.key || this.selected === m.selected) return;
      this.selected = m.selected;
      this.render(); // a look only: no geometry round
      return;
    } else if (m.t === 'bfallback') {
      if (m.overlayKey !== this.key) return;
      if (this.fallback === m.on) return;
      this.fallback = m.on; // the badge overlay could not open: this thumbnail draws its Chip (data-look stays "badges")
      this.render();
      return;
    } else if (m.t === 'status') {
      if (m.overlayKey !== this.key) return; // another thumbnail's status
      this.statusView = m.view;
      this.render(); // the chip and the frame level change no geometry: no round
      return;
    } else {
      // `state` comes on every activation, to every page: only the highlight and the opacity depend on it, so it costs no self() and no geometry round.
      if (m.activeWindowId === this.activeId) return;
      this.activeId = m.activeWindowId;
      this.render();
      this.kick(true);
      return;
    }
    this.render();
    this.kick();
  }

  private applyBind(m: Extract<ToOverlay, { t: 'bind' }>): void {
    // A null window id is "no window now" (the client closed, or its key left the window): the slot goes and the band says closed. The next bind points a new one.
    if (m.windowId === null) this.dropSlot();
    else {
      const lw = this.listed.find((x) => x.id === m.windowId);
      if (lw !== undefined && this.foreign(lw)) { this.pendingBind = m; return; } // the window list already contradicts it: hold it for the next list change
      if (m.windowId !== this.windowId || this.slot === null || (this.slotState === 'closed' && !this.awaiting)) this.needRepoint = true;
      this.windowId = m.windowId;
    }
    if (m.name !== null) this.name = m.name;
    this.settleBox();
  }

  // ---- host events --------------------------------------------------------------------------------------------------------------------
  /** What of the window list matters to this overlay's slot and geometry: its window (id, kind, key, size: the hover zoom fits it), its slot, its state. */
  private ownSig(): string {
    const w = this.windowId === null ? undefined : this.listed.find((x) => x.id === this.windowId);
    return JSON.stringify([this.windowId, this.slot?.id ?? null, this.slotState, w === undefined ? null : [w.kind, w.key, w.bounds.width, w.bounds.height]]);
  }

  private onWindows(list: WindowInfo[]): void {
    const before = this.ownSig();
    this.listed = list;
    this.listArrived = true;
    // The key left its window (a logout: the same window now shows the character screen; a login spot renumbered): the host never says so, the window is still listed.
    const mine = this.windowId === null ? undefined : list.find((x) => x.id === this.windowId);
    if (mine !== undefined && this.foreign(mine)) this.dropSlot();
    // The slot follows the character, not the window: a restarted client is a new window with the same key.
    const now = this.key.startsWith('login:') || this.key.startsWith('other:') ? undefined : list.find((x) => x.key === this.key);
    if (now) {
      // Not live yet: point again only for another window, or for the window reappearing (a closed slot); an `unavailable` one has its own timer.
      if (now.id !== this.windowId || this.slot === null || (this.slotState === 'closed' && !this.awaiting)) this.needRepoint = true;
      this.windowId = now.id;
      if (this.name === null && typeof now.character === 'string') this.name = now.character;
    }
    if (this.pendingBind !== null && !list.some((x) => x.id === this.pendingBind!.windowId)) this.pendingBind = null; // its window is gone
    if (this.pendingBind !== null) { const pb = this.pendingBind; this.pendingBind = null; this.applyBind(pb); }
    this.settleBox();
    this.render();
    // Every activation changes the list (the active flags): when nothing of this overlay's own window changed, no self() and no geometry round (a repoint asks for one).
    this.kick(this.ownSig() === before);
  }

  /** A boxed tile has no slot to report that its window closed or came back: the window list says it. */
  private settleBox(): void {
    if (this.windowId === null || placeholderOf(this.profile, this.key) === null) return;
    if (this.listed.some((x) => x.id === this.windowId)) { if (this.slotState === 'closed') this.slotState = 'live'; }
    else if (this.ph !== null) this.slotState = 'closed';
  }

  /** The profile boxes this key and a window is bound: no live slot is attached, whatever the tile shows. */
  private boxWanted(): boolean { return this.windowId !== null && placeholderOf(this.profile, this.key) !== null; }
  /** The tile is on screen and no slot is there: the DOM carries the pointer. */
  private tileLive(): boolean { return this.ph !== null && this.slot === null; }

  /** A listed window that does not hold this overlay's key (another character, or the character screen). */
  private foreign(w: WindowInfo): boolean { return this.key.startsWith('login:') ? w.kind !== 'login' : this.key.startsWith('other:') ? w.kind !== 'other' : w.key !== this.key; }

  /** The slot goes (detached) and the band says closed: no window holds this key now. */
  private dropSlot(): void {
    const old = this.slot;
    this.gen++;
    this.slot = null;
    this.slotRectApplied = null;
    this.windowId = null;
    this.awaiting = false;
    this.slotState = 'closed';
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (old !== null) void this.t.detach({ slotId: old.id }).catch(() => undefined);
  }

  private onSlotState(e: { slotId: number; state: SlotState }): void {
    if (this.slot !== null ? e.slotId !== this.slot.id : !this.attaching) return; // an event of a slot that is gone
    if (this.slot === null && this.windowId === null) { this.slotState = 'closed'; if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; } this.render(); return; } // the old slot's event while no window holds the key
    this.attachEvent = true;
    const state = e.state;
    this.awaiting = false;
    this.slotState = state;
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (state === 'unavailable') {
      this.retryTimer = setTimeout(() => { this.retryTimer = null; if (this.slotState === 'unavailable') { this.needRepoint = true; this.kick(); } }, RETRY_MS);
    }
    this.render();
    this.kick(); // the band appears or goes: the slot is cut again
  }

  private applyTheme(th: ThemeInfo): void {
    for (const [k, v] of Object.entries(themeVars(th))) document.documentElement.style.setProperty(k, v);
    this.density = th.density === 'compact' ? 'compact' : 'normal';
    this.motion = motionOf(th);
    if (this.motion !== null) this.root.setAttribute('data-motion', this.motion); else this.root.removeAttribute('data-motion');
    this.render();
    this.kick();
  }

  // ---- drawing ------------------------------------------------------------------------------------------------------------------------
  private get isActive(): boolean { return this.windowId !== null && this.windowId === this.activeId; }
  private get isSkipped(): boolean { return this.skipped.has(this.key); }
  private chrome(): Chrome { return chromeOf(this.profile, this.density, this.isSkipped, this.slotState); }

  /** The badge page draws nothing for a closed slot (and keeps its badges for an unavailable one): it is told when the state differs from what it knows (nothing is sent for a live slot it has not heard of). */
  private pushSlot(): void {
    if (this.badgeId === null || this.slotState === this.badgeSlotSent) return;
    this.badgeSlotSent = this.slotState;
    this.post({ t: 'bslot', overlayKey: this.key, state: this.slotState });
  }

  private render(): void {
    this.pushSlot();
    const r = this.root, p = this.profile, c = this.chrome();
    const flag = (name: string, on: boolean): void => { if (on) r.setAttribute(name, '1'); else r.removeAttribute(name); };
    if (this.ph !== null && (this.windowId === null || this.slotState === 'closed')) this.dropTile(); // the window left: "Window closed", no box
    const box = this.boxWanted() && this.slotState !== 'closed' ? placeholderOf(p, this.key) : null;
    if (box !== null) r.style.setProperty('--mc-ph-color', box);
    else if (this.ph === null) r.style.removeProperty('--mc-ph-color');
    r.setAttribute('data-state', this.slotState);
    r.setAttribute('data-density', this.density);
    if (p.look === 'chip') r.removeAttribute('data-look'); else r.setAttribute('data-look', p.look); // Chip's markup does not change
    flag('data-active', this.isActive);
    flag('data-hover', this.input.hover);
    flag('data-locked', p.locked);
    flag('data-skip', this.isSkipped);
    flag('data-selected', this.selected);
    flag('data-login', this.key.startsWith('login:'));
    r.style.setProperty('--mc-label-color', p.label.color);
    const band = bandBackground(p.label.bg, p.label.bgOpacity);
    r.style.setProperty('--mc-ov-band-bg', band.rest);
    r.style.setProperty('--mc-ov-band-bg-hover', band.hover);
    r.style.setProperty('--mc-ov-muted', p.label.color); // lock icon, state message and closed name follow the label colour
    r.style.setProperty('--mc-label-px', `${p.label.px}px`);
    r.style.setProperty('--mc-label-font', p.label.font);
    r.style.setProperty('--mc-band', `${c.label}px`);
    const ol = outlineOf(p);
    if (ol !== null) { r.style.setProperty('--mc-label-ow', `${ol.width}px`); r.style.setProperty('--mc-label-oc', ol.color); }
    else { r.style.removeProperty('--mc-label-ow'); r.style.removeProperty('--mc-label-oc'); }
    const d = statusDraw(this.statusView, c, p.label.show, this.slotState, Date.now(), p.look === 'badges' && this.fallback ? 'chip' : p.look);
    if (d.level !== null) r.setAttribute('data-level', d.level); else r.removeAttribute('data-level');
    if (d.title !== '') r.setAttribute('title', d.title); else r.removeAttribute('title');
    if (c.shown) this.drawBand(c, d); else this.dropBand();
    this.syncClock();
  }

  /** The label band: lock, skip, name, chip or Strip segment (the board's order), or the state message. The strip and the chip are kept between renders: the chip is keyed by look
   *  and chip id, so a render with the same chip plays no fade; a chip that goes takes .mo-leave and is removed after --mc-dur-1 + 30 ms (at once at Off). */
  private drawBand(c: Chrome, d: StatusDraw): void {
    const r = this.root, p = this.profile;
    let strip = this.strip;
    if (strip === null) { strip = mk('div', 'mc-ov-strip', 'label'); this.strip = strip; r.appendChild(strip); }
    strip.setAttribute('data-anchor', c.anchor);
    const parts: HTMLElement[] = [];
    // lock, skip, name and the state message are kept too (one node per kind and content): a leaving chip then stays in its place and nothing else is re-inserted around it
    const fixed = (kind: string, key: string, on: boolean, build: () => HTMLElement): void => {
      const old = this.fixed.get(kind);
      if (on && old !== undefined && old.key === key) { parts.push(old.el); return; }
      if (old !== undefined) { old.el.remove(); this.fixed.delete(kind); }
      if (!on) return;
      const el = build();
      this.fixed.set(kind, { key, el });
      parts.push(el);
    };
    fixed('lock', '', p.locked, () => mark('mc-ov-lock', 'lock', 'Position locked', 'mc-i-lock'));
    fixed('skip', '', this.isSkipped, () => mark('mc-ov-skip', 'skip', 'Skipped by cycling', 'mc-i-skip'));
    const text = p.label.show ? displayName(this.key, this.name) : ''; // a band kept only for the skip marker or the state message carries no name
    fixed('name', text, text !== '', () => { const n = mk('span', 'mc-ov-name', 'name'); n.textContent = text; return n; });
    if (d.chip !== null) {
      const asSeg = p.look === 'strip';
      const fresh = asSeg ? this.segNode(d.chip, d.chipTitle, d.more) : this.chipNode(d.chip, d.chipTitle);
      const key = `${asSeg ? 'seg' : 'chip'}:${d.chip.id}`;
      if (this.shown !== null && this.shown.key === key) { refresh(this.shown.el, fresh); parts.push(this.shown.el); }
      else { this.leaveShown(); this.shown = { key, el: fresh }; parts.push(fresh); }
    } else this.leaveShown();
    const closed = this.slotState === 'closed';
    fixed('state', this.slotState, this.slotState !== 'live', () => {
      const m = mk('span', 'mc-ov-state', 'state-msg');
      m.setAttribute('role', 'status');
      m.appendChild(icon(closed ? 'mc-i-closed' : 'mc-i-nocap'));
      m.appendChild(document.createTextNode(closed ? 'Window closed' : 'Preview unavailable'));
      return m;
    });
    reconcile(strip, parts, this.leavers.nodes);
  }

  /** The chip that was shown goes: it fades out and is removed (the node is never revived: a chip that comes back is a new node). */
  private leaveShown(): void {
    const s = this.shown;
    if (s === null) return;
    this.shown = null;
    this.leavers.start(s.el, leaveMs(this.motion));
  }

  /** The band is not shown: the strip goes with its chips, at once (nothing is left to fade out of). */
  private dropBand(): void {
    if (this.strip === null) return;
    this.strip.remove();
    this.strip = null;
    this.shown = null;
    this.fixed.clear();
    this.leavers.clear();
  }

  /** The chip: icon, word and, in normal density, the detail. The aria-label never carries the stalled clock (it would be read out every second). */
  private chipNode(c: Chip, title: string): HTMLElement {
    const now = Date.now();
    const e = mk('span', 'mc-ov-chip', 'chip');
    e.setAttribute('data-chip', c.id);
    e.setAttribute('role', 'img');
    e.setAttribute('aria-label', chipAria(c, now));
    e.setAttribute('title', title);
    e.appendChild(icon(chipIcon(c.id)));
    const w = mk('span', 'mc-ov-chip-w');
    w.textContent = chipWord(c.id);
    e.appendChild(w);
    const detail = this.density === 'compact' ? '' : chipDetail(c, now); // compact: the word alone
    if (detail !== '') {
      const clock = c.id === 'miningStalled';
      const dd = mk('span', 'mc-ov-chip-d', clock ? 'chip-clock' : undefined);
      dd.textContent = detail;
      if (clock) dd.setAttribute('data-since', String(c.lastVolley ?? c.since)); // an absolute start on this PC's clock
      e.appendChild(dd);
    }
    return e;
  }

  /** The Strip look's status segment: icon, word, detail (normal density) and "+N" for the other chips. The aria-label is the chip's accessible name, then ", N more";
   *  like the chip's it never carries the stalled clock. */
  private segNode(c: Chip, title: string, more: number): HTMLElement {
    const now = Date.now();
    const e = mk('span', 'mc-ov-seg', 'seg');
    e.setAttribute('data-chip', c.id);
    e.setAttribute('role', 'img');
    e.setAttribute('aria-label', more > 0 ? `${chipAria(c, now)}, ${more} more` : chipAria(c, now));
    e.setAttribute('title', title);
    e.appendChild(icon(chipIcon(c.id)));
    const w = mk('span', 'mc-ov-seg-w');
    w.textContent = chipWord(c.id);
    e.appendChild(w);
    const detail = this.density === 'compact' ? '' : chipDetail(c, now);
    if (detail !== '') {
      const clock = c.id === 'miningStalled';
      const dd = mk('span', 'mc-ov-seg-d', clock ? 'chip-clock' : undefined);
      dd.textContent = detail;
      if (clock) dd.setAttribute('data-since', String(c.lastVolley ?? c.since));
      e.appendChild(dd);
    }
    if (more > 0) { const n = mk('span', 'mc-ov-seg-n', 'seg-more'); n.textContent = `+${more}`; e.appendChild(n); }
    return e;
  }

  /** The 1 Hz timer exists only while a clock is drawn. */
  private syncClock(): void {
    const has = this.shown?.el.querySelector('[data-t="chip-clock"]') != null; // never the clock of a chip that is leaving
    if (has && this.clockTimer === null) this.clockTimer = setInterval(() => this.tickClock(), CLOCK_MS);
    else if (!has && this.clockTimer !== null) { clearInterval(this.clockTimer); this.clockTimer = null; }
  }

  /** One tick: the clock text and the chip's tooltip (which names the same clock). Never a render or a geometry round. */
  private tickClock(): void {
    const n = this.shown?.el.querySelector('[data-t="chip-clock"]') ?? null;
    if (n === null) { this.syncClock(); return; }
    const since = Number(n.getAttribute('data-since'));
    if (!Number.isFinite(since)) return;
    const now = Date.now();
    n.textContent = formatClock(now - since);
    const chip = this.shown?.el ?? null;
    if (chip !== null && this.statusView !== null) chip.setAttribute('title', chipTitle(this.statusView, now));
  }

  // ---- the serial loop ----------------------------------------------------------------------------------------------------------------
  /** Runs `sync` until nothing asked for another round. Returns the running loop. `light`: only the opacity may have to change (the active window changed);
   *  any other kick makes the next round a full one (self(), repoint, geometry, opacity). The host's 100 calls a second are shared by every page of the plugin,
   *  and an activation reaches all of them: ten pages reading self() twice per activation used up the budget the hotkey presses need. */
  private kick(light = false): Promise<void> {
    if (!light) this.full = true;
    this.again = true;
    if (this.loop !== null) return this.loop;
    this.loop = (async () => {
      try { while (this.again) { this.again = false; await this.sync(); } } finally { this.loop = null; }
    })();
    return this.loop;
  }
  /** Another round, a full one (a round's own follow-up: a refused or overtaken geometry step). */
  private more(): void { this.again = true; this.full = true; }
  private settle(): Promise<void> { return this.loop ?? Promise.resolve(); }

  private async sync(): Promise<void> {
    const full = this.full || this.needRepoint;
    this.full = false;
    this.roundFailed = false;
    try {
      if (full) {
        const s = await this.o.self();
        if (!s) return;
        this.self = s;
        if (this.applied === null || this.base === null || !same(s.bounds, this.applied)) { // moved by someone else (the main page, the host)
          if (this.applied !== null && this.base !== null && !same(this.base, this.applied)) this.zoomHold = true; // it was zoomed: do not zoom the new size again
          this.base = copy(s.bounds);
          this.applied = copy(s.bounds);
          this.goodBase = copy(s.bounds);
        }
        this.syncBox();
        if (this.needRepoint) { this.needRepoint = false; await this.repoint(); }
        if (this.ph !== null && !this.boxWanted() && this.slot !== null) this.dropTile(); // box off: the slot is there, the tile may go
        await this.fitGeometry();
        if (this.ph !== null && this.boxWanted()) this.placeTile();
      }
      await this.syncOpacity(); // a light round touches nothing else: the geometry it would fit was not read again
    } catch (e) { this.fail(e); }
    if (full && !this.roundFailed) {
      this.errSeen.clear(); this.limitedTries = 0;
      if (this.placedWaiting && !this.limitedPending) { this.placedWaiting = false; this.placed(); }
    } // a clean full round: the next failure is news again
  }

  /** Attaches the slot, or points it at the window again (which also restarts an unavailable or closed one). Nothing it learns after an await counts when the
   *  slot was dropped or the overlay was bound to another window meanwhile (a slot attached by then is detached again). */
  private async repoint(): Promise<void> {
    if (this.windowId === null || this.boxWanted()) return; // a boxed key has no slot
    const windowId = this.windowId, gen = this.gen;
    const stale = (): boolean => this.gen !== gen || this.windowId !== windowId || this.boxWanted();
    try {
      if (this.slot === null) {
        const rect = slotRect(this.applied!, this.chrome());
        const op = slotOpacity(this.profile.opacity, this.isActive, this.input.hover);
        this.attaching = true;
        this.attachEvent = false;
        try {
          const { slotId } = await this.t.attach({ overlayId: this.self.id, windowId, rect, opacity: op });
          if (stale()) {
            if (this.boxWanted()) { // the box went on while the attach was in flight: box first, then the slot goes at once
              if (this.slotState !== 'closed') { this.slotState = 'live'; this.render(); this.placeTile(); }
            } else this.needRepoint = true;
            void this.t.detach({ slotId }).catch(() => undefined);
            this.more();
            return;
          }
          this.slot = { id: slotId, windowId };
          if (!this.attachEvent) this.slotState = 'live';
          this.slotRectApplied = rect;
          this.opacityApplied = op;
        } finally { this.attaching = false; }
      } else {
        const slot = this.slot;
        this.awaiting = true;
        await this.t.update({ slotId: slot.id, windowId });
        if (stale()) return;
        slot.windowId = windowId;
      }
    } catch (e) {
      this.awaiting = false;
      if (stale()) return;
      const code = (e as { code?: unknown } | null)?.code;
      if (code !== 'not_found') { this.fail(e); return; }
      // not_found: the window is not listed (yet), or the host dropped the slot (its overlay was relocated). A listed window with no slot gets a new one.
      if (this.slot !== null && this.listed.some((x) => x.id === windowId)) {
        const old = this.slot;
        void this.t.detach({ slotId: old.id }).catch(() => undefined); // the host's list may be newer than ours: never leave a second slot behind
        this.slot = null;
        this.slotRectApplied = null;
        await this.repoint();
      }
    }
  }

  private displayOf(r: Rect): Rect | null {
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    let best: Rect | null = null, bestD = Infinity;
    for (const d of this.displays) {
      const b = d.bounds, dx = Math.max(b.x - cx, 0, cx - (b.x + b.width)), dy = Math.max(b.y - cy, 0, cy - (b.y + b.height));
      if (Math.hypot(dx, dy) < bestD) { best = b; bestD = Math.hypot(dx, dy); }
    }
    return best;
  }

  /** Makes the overlay and the slot what they should be now: the base, or its hover-zoomed form. A slot the host refuses as larger than its window
   *  (bad_params) while hovering is cut down by 10 % up to three times before the zoom is given up for as long as the pointer stays;
   *  the step the host accepted is kept for this hover, so later rounds do not try the full size again. */
  private async fitGeometry(): Promise<void> {
    const base = this.base!;
    const c = this.chrome();
    const win = this.windowId === null ? undefined : this.listed.find((x) => x.id === this.windowId);
    const wantZoom = canZoom(this.settings.zoomOnHover, this.slot !== null) && !this.zoomHold && (this.input.hover || this.input.drag !== null) && win !== undefined;
    const disp = wantZoom ? this.displayOf(base) : null;
    const tries: Rect[] = [base];
    let memoKey = '';
    if (wantZoom && win !== undefined && disp !== null) {
      const anchor = zoomAnchorOf(this.profile, this.key);
      const ws = { width: win.bounds.width, height: win.bounds.height };
      memoKey = JSON.stringify([base, this.settings.zoomFactor, anchor, c.label, c.at, ws, disp]);
      tries.length = 0;
      if (this.zoomMemo !== null && this.zoomMemo.key === memoKey) tries.push(this.zoomMemo.want);
      else {
        const full = zoomedOverlay(base, this.settings.zoomFactor, anchor, ws, disp, c);
        const s0 = slotRect(base, c).width, ratio = s0 > 0 ? slotRect(full, c).width / s0 : 1;
        tries.push(full);
        for (let k = 1; k <= 3 && !same(full, base); k++) {
          const z = zoomedOverlay(base, ratio * 0.9 ** k, anchor, ws, disp, c);
          if (!same(z, base) && !same(z, tries[tries.length - 1])) tries.push(z);
        }
      }
    } else this.zoomMemo = null;
    const gen = this.gen;
    let failure: unknown = null;
    for (let i = 0; i < tries.length; i++) {
      try {
        await this.applyGeometry(tries[i], c);
        this.goodBase = copy(base);
        this.limitedPending = false;
        this.restoring = false;
        if (memoKey !== '') this.zoomMemo = same(tries[i], base) ? null : { key: memoKey, want: copy(tries[i]) };
        return;
      } catch (e) {
        failure = e;
        // Only a slot the host finds too large for its window is cut down again, and only for a hover: not a drag move or an overlay the host refuses to place.
        if (!wantZoom || this.failStage !== 'slot' || !this.input.hover || this.input.drag !== null || (e as { code?: unknown } | null)?.code !== 'bad_params') break;
      }
    }
    this.zoomMemo = null;
    if (this.gen !== gen) { this.more(); return; } // the slot was dropped meanwhile: that is not the host's refusal
    if (isLimited(failure)) { this.limitedPending = true; this.fail(failure); return; } // not a refusal of the rect: the wanted base stays and a later round asks again
    if (wantZoom) {
      this.zoomHold = true; // refused: stay at the base size until the pointer leaves
      // a resize, drag or place that was refused while zoomed: run unzoomed next, so its refusal restores the last good base before `placed` goes out
      if (this.goodBase !== null && !same(base, this.goodBase)) this.more();
    }
    else if (this.goodBase !== null) { // a drag, resize or place the host refused: back to the last good rect, which the next round puts the overlay at
      this.base = copy(this.goodBase);
      if (!this.restoring && !same(this.base, this.applied!)) { this.restoring = true; this.more(); }
    } else this.base = copy(this.applied!);
    this.fail(failure);
  }

  /** Overlay and slot to `want`. A slot never lies outside its overlay: growing moves the overlay first, shrinking the slot first; a slot the host refuses
   *  puts the overlay back. Throws the host's error after the revert (`failStage` says which call it was; a revert that fails too is tried
   *  again a second later). */
  private async applyGeometry(want: Rect, c: Chrome): Promise<void> {
    const applied = this.applied!;
    if (this.badgeSync) {
      this.badgeSync = false;
      const bid = this.badgeId;
      if (bid !== null) {
        try { await this.o.setBounds({ items: [{ id: bid, bounds: copy(applied) }] }); } catch (e) {
          if ((e as { code?: unknown } | null)?.code === 'not_found') { if (this.badgeId === bid) this.badgeId = null; } else this.badgeSync = true; // gone: forget it (only that id; a newer one stays); else one more try next round
        }
      }
    }
    const slotWant = slotRect(want, c);
    const overlayChanged = !same(want, applied);
    const slotChanged = this.slot !== null && (this.slotRectApplied === null || !same(slotWant, this.slotRectApplied));
    if (!overlayChanged && !slotChanged) return;
    const grows = want.width > applied.width || want.height > applied.height;
    // The badge overlay (Badges look) joins the batch when the SIZE changes (zoom, un-zoom, wheel resize, a revert): all or nothing, one call. A pure move needs no item,
    // the host moves the overlays stacked over it. A badge overlay the host no longer knows (not_found) is dropped from the batch and the thumbnail goes on alone.
    const set = async (r: Rect, from: Rect): Promise<true> => {
      const badge = this.badgeId !== null && (r.width !== from.width || r.height !== from.height) ? this.badgeId : null;
      try { return await this.o.setBounds({ items: badge === null ? [{ id: this.self.id, bounds: r }] : [{ id: this.self.id, bounds: r }, { id: badge, bounds: copy(r) }] }); } catch (e) {
        if (badge === null || (e as { code?: unknown } | null)?.code !== 'not_found') throw e;
        if (this.badgeId === badge) this.badgeId = null; // only the id that was asked for: a newer bbound may have come while the batch was in flight
        return this.o.setBounds({ items: [{ id: this.self.id, bounds: r }] });
      }
    };
    const cut = (r: Rect): Promise<true> => this.t.update({ slotId: this.slot!.id, rect: r });
    const prevSlot = this.slotRectApplied;
    this.failStage = 'overlay';
    const retryLater = (): void => { setTimeout(() => { this.kick(); }, 1000); };
    if (grows) {
      if (overlayChanged) { await set(want, applied); this.applied = copy(want); }
      if (slotChanged) {
        try { this.failStage = 'slot'; await cut(slotWant); this.slotRectApplied = slotWant; this.failStage = 'overlay'; } catch (e) {
          if (overlayChanged) { try { await set(applied, want); this.applied = copy(applied); } catch { retryLater(); } }
          throw e;
        }
      }
    } else {
      if (slotChanged) { this.failStage = 'slot'; await cut(slotWant); this.slotRectApplied = slotWant; this.failStage = 'overlay'; }
      if (overlayChanged) {
        try { await set(want, applied); this.applied = copy(want); } catch (e) {
          if (slotChanged && prevSlot !== null) { await cut(prevSlot).then(() => { this.slotRectApplied = prevSlot; }, () => { retryLater(); }); }
          throw e;
        }
      }
    }
  }

  // ---- the colour box -----------------------------------------------------------------------------------------------------------------
  /** Box on: the tile first, then the live slot goes (detached: no capture, no GPU). */
  private syncBox(): void {
    if (!this.boxWanted()) return;
    // The list dropped the window (its slot's `closed` has not come yet): no tile, "Window closed".
    const gone = this.listArrived && !this.listed.some((x) => x.id === this.windowId);
    if (gone) { this.slotState = 'closed'; this.render(); } else if (this.slotState !== 'closed') this.placeTile();
    const old = this.slot;
    if (old === null) return;
    this.gen++;
    this.slot = null;
    this.slotRectApplied = null;
    this.awaiting = false;
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.slotState === 'unavailable') { this.slotState = 'live'; this.render(); } // never "unavailable" while boxed
    void this.t.detach({ slotId: old.id }).catch(() => undefined);
  }

  /** The tile at the slot rect of the applied overlay, at the opacity the live preview would have. */
  private placeTile(): void {
    if (this.applied === null) return;
    if (this.ph === null) {
      this.ph = mk('div', 'mc-ov-ph', 'placeholder');
      this.root.prepend(this.ph);
    }
    const r = slotRect(this.applied, this.chrome());
    const s = this.ph.style;
    s.left = `${r.x}px`; s.top = `${r.y}px`; s.width = `${r.width}px`; s.height = `${r.height}px`;
    s.opacity = String(slotOpacity(this.profile.opacity, this.isActive, this.input.hover));
  }

  private dropTile(): void {
    this.ph?.remove();
    this.ph = null;
    this.root.style.removeProperty('--mc-ph-color');
  }

  /** A DOM pointer event of a boxed tile, through the path the host's slot pointer takes. */
  private onDom(type: PointerLite['type'], e: MouseEvent): void {
    if (!this.tileLive()) return;
    if (type === 'wheel') e.preventDefault();
    if (type === 'down' && e.button === 2) { try { (e.target as Element).setPointerCapture((e as PointerEvent).pointerId); } catch { /* no capture: the leave/blur/stale paths end the drag */ } }
    this.onPointer({
      slotId: 0, type, button: e.button, buttons: e.buttons, x: e.clientX ?? 0, y: e.clientY ?? 0, screenX: e.screenX, screenY: e.screenY,
      ctrl: e.ctrlKey === true, shift: e.shiftKey === true, alt: e.altKey === true, meta: e.metaKey === true, ...(type === 'wheel' ? { deltaY: (e as WheelEvent).deltaY } : {}),
    });
  }

  private async syncOpacity(): Promise<void> {
    if (this.slot === null) { if (this.ph !== null && this.boxWanted()) this.placeTile(); return; }
    const op = slotOpacity(this.profile.opacity, this.isActive, this.input.hover);
    if (op === this.opacityApplied) return;
    await this.t.update({ slotId: this.slot.id, opacity: op });
    this.opacityApplied = op;
  }

  // ---- pointer ------------------------------------------------------------------------------------------------------------------------
  private onPointer(e: ThumbnailPointer): void {
    const lite: PointerLite = { type: e.type, button: e.button, buttons: e.buttons, screenX: e.screenX, screenY: e.screenY, ctrl: e.ctrl, shift: e.shift, alt: e.alt, deltaY: e.deltaY };
    const before = this.input;
    const r = step(before, lite, { bounds: this.base ?? this.self.bounds, locked: this.profile.locked });
    this.input = r.state;
    if (before.drag === null && r.state.drag !== null) { this.moved = false; void this.loadOthers(); }
    this.armStale();
    this.act(r.action, e); // after step(): a leave can end a drag, so the action is moveEnd and the hover comes from the state
    if (this.input.hover !== this.lastHover || (this.input.drag !== null) !== this.lastDrag) {
      this.lastHover = this.input.hover;
      this.lastDrag = this.input.drag !== null;
      if (this.badgeId !== null) this.post({ t: 'bhover', overlayKey: this.key, hover: this.input.hover });
      if (!this.input.hover && this.input.drag === null) this.zoomHold = false;
      this.render();
      this.kick();
    }
  }

  private act(a: InputAction | null, e: ThumbnailPointer): void {
    if (a === null) return;
    const id = this.windowId;
    switch (a.kind) {
      case 'hover': return;
      case 'focus': if (id !== null) this.w.focus({ id }).catch((x) => this.fail(x)); return;
      case 'minimize': if (id !== null) this.w.minimize({ ids: [id] }).catch((x) => this.fail(x)); return;
      case 'lastOther': this.w.focusLastOther().catch((x) => this.fail(x)); return;
      case 'select': this.post({ t: 'select', overlayKey: this.key }); return;
      case 'toggleSkip': this.post({ t: 'toggleSkip', overlayKey: this.key }); return;
      case 'move': {
        const want = this.settings.snap && a.snap ? snap(a.to, this.others, this.displays.map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor }))) : a.to;
        const at = placeOnDisplay(want, { x: e.screenX, y: e.screenY }, this.displays.map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor })));
        if (at === null) return; // the pointer is on no display, or the overlay is larger than the display under it
        if (!this.moved || this.dragFrom === null) this.dragFrom = this.base === null ? { x: at.x, y: at.y } : { x: this.base.x, y: this.base.y };
        this.moved = true;
        if (this.selected) this.post({ t: 'gmove', overlayKey: this.key, dx: at.x - this.dragFrom.x, dy: at.y - this.dragFrom.y }); // the offset since the drag began: a lost message corrects itself
        this.base = at;
        void this.kick();
        return;
      }
      case 'moveEnd': {
        const was = this.moved;
        this.moved = false;
        this.dragFrom = null;
        if (was) void this.settle().then(() => this.placed());
        return;
      }
      case 'resize': {
        if (this.base === null) return;
        const disp = this.displays.map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor }));
        const was = this.base;
        this.base = fitToDisplays(resizeBy(this.base, a.factor, 'tl'), disp);
        if (this.selected && this.base.width !== was.width) this.post({ t: 'gresize', overlayKey: this.key, factor: this.base.width / was.width });
        this.resized = true;
        if (this.placedTimer !== null) clearTimeout(this.placedTimer);
        this.placedTimer = setTimeout(() => { this.placedTimer = null; void this.settle().then(() => { if (this.resized) { this.resized = false; this.placed(); } }); }, PLACED_MS);
        void this.kick();
        return;
      }
    }
  }

  private placed(): void {
    if (this.limitedPending) { this.placedWaiting = true; return; } // the wanted rect is not applied yet: say so when it is
    if (this.base !== null) this.post({ t: 'placed', overlayKey: this.key, bounds: copy(this.base) });
  }

  private async loadOthers(): Promise<void> {
    try { this.others = (await this.o.list()).filter((x) => x.type === 'thumb' && x.id !== this.self.id).map((x) => copy(x.bounds)); } catch { this.others = []; }
  }

  /** A drag whose right-button release was missed (the release happened outside the slot, and no event came since) ends here:
   *  on a mouseup or blur in this page, or when the cursor is off the slot and nothing was heard for a while (staleDelay). */
  private armStale(): void {
    if (this.staleTimer !== null) { clearTimeout(this.staleTimer); this.staleTimer = null; }
    const wait = staleDelay(this.input.drag !== null, this.input.hover);
    if (wait !== null) this.staleTimer = setTimeout(() => { this.staleTimer = null; this.endStale(); }, wait);
  }
  private endStale(): void {
    if (this.input.drag === null) return;
    this.input = { drag: null, hover: this.input.hover };
    this.act({ kind: 'moveEnd' }, { slotId: 0, type: 'up', button: 2, buttons: 0, x: 0, y: 0, screenX: 0, screenY: 0, ctrl: false, shift: false, alt: false, meta: false });
    this.lastDrag = false;
    if (!this.input.hover) this.zoomHold = false;
    this.render();
    this.kick();
  }
}

const eve = api();
if (eve && eve.overlays && eve.thumbnails && eve.windows) {
  const page = new OverlayPage(eve);
  page.start().catch(() => undefined);
}
