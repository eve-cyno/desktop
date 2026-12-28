// The badge overlay page, the frame layer: a click-through overlay stacked over one thumbnail, open while that thumbnail shows. It DRAWS the highlight ring inset over the
// picture (active, hover, status level, selection ticks) and, for the Badges look, the corner badges from the status the main page sends; it opens no slot, takes no input and calls no host function beyond `overlays.self()` and `theme`. The thumbnail page owns the
// picture and the geometry. Markup and classes are the board design/plugin-multiclient-overlay-html-2026-11-03.html (the .mc-ovb block), byte for byte.
import type { EveCyno, OverlayInfo, ThemeInfo } from '@eve-cyno/plugin-api';
import { api } from '../host.js';
import { isLimited, jitter, RATE_BACKOFF_MS } from '../app/retry.js';
import { CHANNEL, isToBadge, type BusStatus, type ToBadge, type ToMain } from '../bus.js';
import { badgeAria, badgeChips, groupByCorner, hasStatus, labelFor } from '../logic/badges.js';
import { chromeOf, hlColor, motionOf, themeVars, type Density, type Motion, type SlotState } from '../logic/overlayview.js';
import { defaultProfile } from '../logic/profile.js';
import { chipDetail, chipIcon, chipWord, formatClock } from '../logic/statustext.js';
import type { OverlayKey, Profile } from '../logic/types.js';
import { Leavers, leaveMs, reconcile, refresh } from './keep.js';

const HOOKS = ['badges', 'badge', 'chip-clock', 'bframe'] as const;
const MEMO_MAX = 128; // the binds and selections remembered for keys this page may be bound to later
const SVG = 'http://www.w3.org/2000/svg';
const CLOCK_MS = 1000; // the stalled clock ticks once a second
const HELLO_TRIES = 10;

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

export class BadgePage {
  private readonly root: HTMLElement;
  private readonly ch: BroadcastChannel;
  private self!: OverlayInfo;
  private key: OverlayKey | null = null;
  private profile: Profile = defaultProfile('p0', 'Default');
  private skipped = new Set<string>();
  private density: Density = 'normal';
  private motion: Motion | null = null; // the resolved level of the theme; null until the theme arrives
  private readonly corners = new Map<string, HTMLElement>(); // the corner boxes, kept across renders (one per used corner)
  private readonly badges = new Map<string, HTMLElement>(); // the badges, keyed by corner and chip id
  private readonly leavers = new Leavers(); // badges that are fading out
  private frame: HTMLElement | null = null; // the ring, created with the key
  private view: BusStatus | null = null;
  private activeId: number | null = null; // the active window, from `state`
  private readonly binds = new Map<string, number | null>(); // the window each thumbnail is bound to (`bind`), also for keys other than ours: a bind may come before our `bbind`
  private readonly selections = new Map<string, boolean>();
  private hover = false;
  private slotState: SlotState = 'live'; // told by the thumbnail page; an unavailable slot keeps the badges over the empty picture (board), a closed one draws none
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private now: () => number = () => Date.now();

  constructor(private readonly eve: EveCyno) {
    this.root = document.querySelector('[data-t="badges"]') as HTMLElement;
    this.ch = new BroadcastChannel(CHANNEL);
  }

  async start(): Promise<void> {
    const self = await this.selfAtStart();
    if (!self) return;
    this.setup(self);
    for (let i = 0; i < HELLO_TRIES && this.key === null; i++) { // the main page may not be listening yet: say hello again until it binds us
      this.sayHello();
      await new Promise<void>((r) => setTimeout(r, 1000));
    }
  }

  /** A crash restart opens every page at once and the host's per-plugin cap may refuse this first call; a badge that gave up here
   *  would never draw, so a refusal for the cap is asked again with the main page's waits (RATE_BACKOFF_MS, the last one repeating); any other error ends the start as before. */
  private async selfAtStart(): Promise<OverlayInfo | null> {
    for (let n = 0; ; n++) {
      try { return await this.eve.overlays!.self(); } catch (e) {
        if (!isLimited(e)) throw e;
        await new Promise<void>((r) => setTimeout(r, jitter(RATE_BACKOFF_MS[Math.min(n, RATE_BACKOFF_MS.length - 1)]!)));
      }
    }
  }

  setup(self: OverlayInfo): void {
    this.self = self;
    this.ch.onmessage = (ev: MessageEvent): void => { if (isToBadge(ev.data)) this.onBus(ev.data); };
    void this.eve.theme.get().then((th) => this.applyTheme(th), () => undefined);
    this.eve.theme.onChanged((th) => this.applyTheme(th));
    window.addEventListener('resize', () => this.onResize());
    this.render();
  }

  private post(m: ToMain): void { try { this.ch.postMessage(m); } catch { /* the channel is closed */ } }
  sayHello(): void { this.post({ t: 'bhello', overlayId: this.self.id }); }

  private applyTheme(th: ThemeInfo): void {
    for (const [k, v] of Object.entries(themeVars(th))) document.documentElement.style.setProperty(k, v);
    this.density = th.density === 'compact' ? 'compact' : 'normal';
    this.motion = motionOf(th);
    if (this.motion !== null) this.root.setAttribute('data-motion', this.motion); else this.root.removeAttribute('data-motion');
    this.render();
  }

  onResize(): void { this.render(); }

  onBus(m: ToBadge): void {
    if (m.t === 'config' || m.t === 'bconfig') {
      this.profile = m.profile;
      this.skipped = new Set(m.skipped);
    } else if (m.t === 'state') {
      this.activeId = m.activeWindowId;
    } else if (m.t === 'bind') {
      memo(this.binds, m.overlayKey, m.windowId);
    } else if (m.t === 'selection') {
      memo(this.selections, m.overlayKey, m.selected);
    } else if (m.t === 'bbind') {
      if (m.overlayId !== this.self.id) return; // another badge overlay's bind
      if (m.overlayKey !== this.key) { this.view = null; this.hover = false; this.slotState = 'live'; }
      this.key = m.overlayKey;
    } else {
      if (this.key === null || m.overlayKey !== this.key) return;
      if (m.t === 'bstatus') this.view = m.view; else if (m.t === 'bslot') this.slotState = m.state; else this.hover = m.hover;
    }
    this.render();
  }

  private width(): number {
    const w = (globalThis as { window?: { innerWidth?: unknown } }).window?.innerWidth;
    return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : this.self.bounds.width;
  }

  private render(): void {
    const r = this.root;
    const skip = this.key !== null && this.skipped.has(this.key);
    const c = chromeOf(this.profile, this.density, skip, this.slotState);
    r.setAttribute('data-density', this.density);
    r.setAttribute('data-anchor', c.anchor);
    if (this.hover) r.setAttribute('data-hover', '1'); else r.removeAttribute('data-hover');
    r.style.setProperty('--mc-band', `${c.label}px`);
    const fr = this.drawFrame();
    const wantedCorners: HTMLElement[] = [];
    const drawn: [HTMLElement, HTMLElement[]][] = []; // each corner box with its badges in order
    const used = new Set<string>(); // corner/id keys drawn by this render
    const v = this.view;
    if (this.key !== null && this.slotState !== 'closed' && v !== null && hasStatus(v) && v.chip !== null) {
      const now = this.now(), top = v.chip.id, width = this.width();
      const groups = groupByCorner(badgeChips(v));
      for (const g of groups) {
        let cc = this.corners.get(g.corner);
        if (cc === undefined) { cc = mk('div', 'mc-ovb-c'); cc.setAttribute('data-corner', g.corner); this.corners.set(g.corner, cc); }
        const wanted: HTMLElement[] = [];
        for (const id of g.chips) {
          const b = mk('span', 'mc-ovb-badge', 'badge');
          b.setAttribute('data-chip', id);
          b.setAttribute('role', 'img');
          b.setAttribute('aria-label', badgeAria(v, id, now));
          b.appendChild(icon(chipIcon(id)));
          const show = labelFor(groups, id, top, this.density, width);
          if (show.word) { const w = mk('span', 'mc-ovb-w'); w.textContent = chipWord(id); b.appendChild(w); }
          const detail = show.detail && id === top ? chipDetail(v.chip, now) : '';
          if (detail !== '') {
            const clock = id === 'miningStalled';
            const d = mk('span', 'mc-ovb-d', clock ? 'chip-clock' : undefined);
            d.textContent = detail;
            if (clock) d.setAttribute('data-since', String(v.chip.lastVolley ?? v.chip.since));
            b.appendChild(d);
          }
          const key = `${g.corner}:${id}`;
          used.add(key);
          const kept = this.badges.get(key);
          if (kept !== undefined) { refresh(kept, b); wanted.push(kept); } else { this.badges.set(key, b); wanted.push(b); }
        }
        drawn.push([cc, wanted]);
        wantedCorners.push(cc);
      }
    }
    // A badge that is no longer drawn fades out and is removed; its corner box waits for the last of its badges
    const ms = leaveMs(this.motion);
    for (const [key, el] of [...this.badges]) {
      if (used.has(key)) continue;
      this.badges.delete(key);
      const corner = key.slice(0, key.indexOf(':'));
      this.leavers.start(el, ms, () => this.dropCorner(corner));
    }
    for (const [cc, wanted] of drawn) reconcile(cc, wanted, this.leavers.nodes); // after the leaves started: a leaving badge stays where it is
    for (const [corner, el] of [...this.corners]) if (!wantedCorners.includes(el)) this.dropCorner(corner);
    reconcile(r, fr === null ? wantedCorners : [fr, ...wantedCorners], new Set([...this.corners.values()].filter((el) => !wantedCorners.includes(el))));
    this.syncClock();
  }

  /** The ring over the thumbnail (inset: it covers the picture's edge, never the slot's size). The active ring and the status level are not drawn for a closed slot
   *  (the window is gone); hover, selection and an unavailable slot keep theirs. null until the layer is bound. */
  private drawFrame(): HTMLElement | null {
    if (this.key === null) return null;
    const f = this.frame ?? (this.frame = mk('div', 'mc-ovb-frame', 'bframe'));
    const p = this.profile, open = this.slotState !== 'closed';
    const flag = (name: string, on: boolean): void => { if (on) f.setAttribute(name, '1'); else f.removeAttribute(name); };
    const win = this.binds.get(this.key) ?? null;
    flag('data-active', open && win !== null && win === this.activeId);
    flag('data-hover', this.hover);
    flag('data-selected', this.selections.get(this.key) === true);
    if (p.highlight.on) f.removeAttribute('data-hl'); else f.setAttribute('data-hl', '0');
    f.setAttribute('data-state', this.slotState);
    const level = open && this.view !== null && this.view.frame !== 'none' ? this.view.frame : null;
    if (level !== null) f.setAttribute('data-level', level); else f.removeAttribute('data-level');
    f.style.setProperty('--mc-hl-color', hlColor(p, this.key));
    f.style.setProperty('--mc-hl-width', `${p.highlight.width}px`);
    return f;
  }

  /** A corner box that is not drawn goes once its last badge has gone (a leaving badge keeps it in the page). */
  private dropCorner(corner: string): void {
    const el = this.corners.get(corner);
    if (el === undefined || el.children.length > 0) return;
    if ([...this.badges.keys()].some((k) => k.startsWith(`${corner}:`))) return; // drawn again meanwhile
    el.remove();
    this.corners.delete(corner);
  }

  private syncClock(): void {
    const has = this.root.querySelector('[data-t="chip-clock"]') !== null;
    if (has && this.clockTimer === null) this.clockTimer = setInterval(() => this.tickClock(), CLOCK_MS);
    else if (!has && this.clockTimer !== null) { clearInterval(this.clockTimer); this.clockTimer = null; }
  }
  private tickClock(): void {
    const n = this.root.querySelector('[data-t="chip-clock"]');
    if (n === null) { this.syncClock(); return; }
    const since = Number(n.getAttribute('data-since'));
    if (Number.isFinite(since)) n.textContent = formatClock(this.now() - since);
  }
}

/** Remember a value for a key, newest last, at most MEMO_MAX keys. */
function memo<V>(m: Map<string, V>, key: string, v: V): void {
  m.delete(key);
  m.set(key, v);
  if (m.size > MEMO_MAX) m.delete(m.keys().next().value as string);
}

const eve = api();
if (eve && eve.overlays && eve.theme) {
  const page = new BadgePage(eve);
  page.start().catch(() => undefined);
}
