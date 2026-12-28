// A fake host for the main page: everything of the plain fake host (characters, windows, esi, permissions) plus the game log, the
// overlays, the displays, the theme and a storage, and a timer set the tests advance by hand. Every call is recorded in order.
import type { DisplayInfo, GameEvent, HotkeyBinding, HotkeyResult, GameEventBatch, GamelogCharacter, OverlayCreateParams, OverlayInfo, Rect, ThemeInfo } from '@eve-cyno/plugin-api';
import type { AppTimers, Channel, MainHost } from '../src/pages/mainapp.js';
import { FakeHost, clock } from './fakehost.js';
import { FakeStorage } from './fakestorage.js';

export const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal',
  colors: { window: '#111111', background: '#222222', surface: '#333333', raised: '#444444', line: '#555555', text: '#eeeeee', textMuted: '#cccccc', textDim: '#999999', ok: '#00ff00', warn: '#ffff00', bad: '#ff0000', own: '#0e1015' },
  radius: 6, fonts: { display: 'D', body: 'B', mono: 'M' }, motion: 'full',
};

export type OCall =
  | { m: 'create'; p: OverlayCreateParams }
  | { m: 'update'; p: { id: number; visible?: boolean; clickThrough?: boolean } }
  | { m: 'setBounds'; p: { items: Array<{ id: number; bounds: Rect }> } };

/** What host/src/hotkeys.ts `check` throws on (the whole call is rejected): the id pattern, the label (1-40 characters, not blank, no control characters), the trigger, unique ids, at most 64. */
export function checkBindings(bindings: unknown): void {
  if (!Array.isArray(bindings)) throw new Error('bindings must be a list');
  if (bindings.length > 64) throw new Error('at most 64 bindings');
  const seen = new Set<string>();
  for (const b of bindings as Array<Record<string, unknown>>) {
    if (typeof b !== 'object' || b === null) throw new Error('a binding must be an object');
    if (typeof b.id !== 'string' || !/^[a-z][A-Za-z0-9.-]{0,63}$/.test(b.id)) throw new Error('binding id must match ^[a-z][A-Za-z0-9.-]{0,63}$');
    if (typeof b.chord !== 'string') throw new Error('binding chord must be a string');
    if (b.label !== undefined && (typeof b.label !== 'string' || [...b.label].length > 40 || b.label.trim() === '' || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(b.label))) throw new Error('binding label must be 1 to 40 characters, not blank, without control characters');
    if (b.trigger !== undefined && b.trigger !== 'press' && b.trigger !== 'release') throw new Error("binding trigger must be 'press' or 'release'");
    if (seen.has(b.id)) throw new Error('binding ids must be unique');
    seen.add(b.id);
  }
}

/** A game log character as the host lists it (the line counters are filler). */
export const logChar = (key: string): GamelogCharacter => ({ key, lastLineAt: 1, parsedShare: 1, eventLines: 0 });

export class MainFake extends FakeHost {
  readonly storage = new FakeStorage();
  /** How many storage reads had happened when the page subscribed to the game log. */
  getsAtSubscribe = -1;
  eventHandler: ((b: GameEventBatch) => void) | null = null;
  readonly subscribed: unknown[] = [];
  logChars: GamelogCharacter[] = [];
  readonly overlayCalls: OCall[] = [];
  nextOverlayId = 7;
  displayList: DisplayInfo[] = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, primary: true }];
  movedHandler: ((e: { id: number; bounds: Rect }) => void) | null = null;
  closedHandler: ((e: { id: number; reason: 'closed' | 'crashed' }) => void) | null = null;
  themeHandler: ((t: ThemeInfo) => void) | null = null;
  theme0: ThemeInfo = THEME;
  /** How many times windows.displays() was called. */
  displaysCalls = 0;
  /** The clock setBounds calls are stamped with (`boundsAt`). */
  stamp: (() => number) | null = null;
  readonly boundsAt: number[] = [];
  /** While true, setBounds stays pending until `releaseBounds()`; `inFlight` and `maxInFlight` count the pending calls. */
  holdBounds = false;
  inFlight = 0;
  maxInFlight = 0;
  private readonly pendingBounds: Array<() => void> = [];
  /** The next overlays.update with a clickThrough rejects. */
  failClickThrough = false;
  /** The next N overlays.update calls with a clickThrough reject. */
  clickThroughFails = 0;

  readonly gamelog = {
    subscribe: (p: { families: string[]; replay?: string }): Promise<{ families: string[] }> => { this.getsAtSubscribe = this.storage.gets().length; this.subscribed.push(p); return Promise.resolve({ families: p.families }); },
    characters: (): Promise<GamelogCharacter[]> => Promise.resolve(this.logChars),
    onEvents: (h: (b: GameEventBatch) => void): void => { this.eventHandler = h; },
  };
  readonly overlays = {
    create: (p: OverlayCreateParams): Promise<OverlayInfo> => {
      this.overlayCalls.push({ m: 'create', p });
      return Promise.resolve({ id: this.nextOverlayId++, type: p.type, key: null, bounds: p.bounds ?? { x: 0, y: 0, width: 384, height: 216 }, visible: true });
    },
    update: (p: { id: number; visible?: boolean; clickThrough?: boolean }): Promise<true> => {
      this.overlayCalls.push({ m: 'update', p });
      if (this.failClickThrough && p.clickThrough !== undefined) { this.failClickThrough = false; return Promise.reject(new Error('refused')); }
      if (this.clickThroughFails > 0 && p.clickThrough !== undefined) { this.clickThroughFails--; return Promise.reject(new Error('refused')); }
      return Promise.resolve(true);
    },
    setBounds: (p: { items: Array<{ id: number; bounds: Rect }> }): Promise<true> => {
      this.overlayCalls.push({ m: 'setBounds', p });
      if (this.stamp !== null) this.boundsAt.push(this.stamp());
      if (!this.holdBounds) return Promise.resolve(true);
      this.inFlight++; this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      return new Promise<true>((r) => { this.pendingBounds.push(() => { this.inFlight--; r(true); }); });
    },
    onMoved: (h: (e: { id: number; bounds: Rect }) => void): void => { this.movedHandler = h; },
    onClosed: (h: (e: { id: number; reason: 'closed' | 'crashed' }) => void): void => { this.closedHandler = h; },
  };
  readonly displays = (): Promise<DisplayInfo[]> => { this.displaysCalls++; return Promise.resolve(this.displayList); };
  /** Every `hotkeys.register` call's bindings, and the press handler the page set. */
  readonly registered: HotkeyBinding[][] = [];
  pressedHandler: ((e: { id: string }) => void) | null = null;
  /** What the host adds to (or changes in) the answer for a binding: a test makes a chord taken, refused or portal-assigned here. */
  hotkeyAnswer: (b: HotkeyBinding) => Partial<HotkeyResult> = () => ({});
  readonly hotkeys = {
    register: (p: { bindings: HotkeyBinding[] }): Promise<HotkeyResult[]> => { checkBindings(p.bindings); this.registered.push(JSON.parse(JSON.stringify(p.bindings)) as HotkeyBinding[]); return Promise.resolve(p.bindings.map((b) => ({ id: b.id, chord: b.chord, ok: true, path: 'x11', ...this.hotkeyAnswer(b) }) as HotkeyResult)); },
    onPressed: (h: (e: { id: string }) => void): void => { this.pressedHandler = h; },
  };
  /** The player presses a registered chord. */
  press(id: string): void { this.pressedHandler!({ id }); }
  readonly themeNs = {
    get: (): Promise<ThemeInfo> => Promise.resolve(this.theme0),
    onChanged: (h: (t: ThemeInfo) => void): void => { this.themeHandler = h; },
  };

  /** The host object the page gets. */
  host(): MainHost {
    return { storage: this.storage, theme: this.themeNs, gamelog: this.gamelog as never, overlays: this.overlays, windows: { list: this.windows.list, displays: this.displays }, characters: this.characters, esi: this.esi, permissions: this.permissions, hotkeys: this.hotkeys };
  }
  /** One batch of the game log reaches the page. */
  send(events: GameEvent[], replayEnd = false): void { this.eventHandler!({ events, dropped: 0, ...(replayEnd ? { replayEnd: true as const } : {}) }); }
  /** Settles every held setBounds call. */
  releaseBounds(): void { for (const r of this.pendingBounds.splice(0)) r(); }
  /** The clickThrough values sent with overlays.update, in order. */
  clickThrough(): boolean[] { return this.overlayCalls.flatMap((c) => (c.m === 'update' && c.p.clickThrough !== undefined ? [c.p.clickThrough] : [])); }
  created(): OverlayCreateParams[] { return this.overlayCalls.flatMap((c) => (c.m === 'create' ? [c.p] : [])); }
  boundsSet(): Rect[] { return this.overlayCalls.flatMap((c) => (c.m === 'setBounds' ? c.p.items.map((i) => i.bounds) : [])); }
}

/** The bus as the tests see it: what the main page posts, and a way to send it a message. */
export class FakeChannel implements Channel {
  readonly posted: unknown[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  postMessage(m: unknown): void { this.posted.push(JSON.parse(JSON.stringify(m))); }
  /** The overlay page says something. */
  say(m: unknown): void { this.onmessage?.({ data: m } as MessageEvent); }
  ofType(t: string): Array<Record<string, unknown>> { return this.posted.filter((m): m is Record<string, unknown> => (m as { t?: string }).t === t); }
}

/** Interval and timeout timers on one hand-set clock; `fireIntervals(ms)` fires the intervals of that period once. */
export class AppClock implements AppTimers {
  private seq = 1;
  readonly intervals = new Map<number, { fn: () => void; ms: number }>();
  private readonly c = clock();
  setInterval(fn: () => void, ms: number): number { const id = this.seq++; this.intervals.set(id, { fn, ms }); return id; }
  clearInterval(id: number): void { this.intervals.delete(id); }
  setTimeout(fn: () => void, ms: number): number { return this.c.set(fn, ms); }
  clearTimeout(id: number): void { this.c.clear(id); }
  advance(ms: number): void { this.c.advance(ms); }
  pendingTimeouts(): number { return this.c.pending(); }
  fireIntervals(ms: number): void { for (const i of [...this.intervals.values()]) if (i.ms === ms) i.fn(); }
  intervalsOf(ms: number): number { return [...this.intervals.values()].filter((i) => i.ms === ms).length; }
  /** This PC's clock. */
  now = (): number => this.c.now();
}
