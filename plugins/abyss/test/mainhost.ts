// A fake host for the main page: storage (JSON text kept like the host's), game log, overlays, displays, theme and hotkeys, with every call
// recorded in order. No live host. The names and keys are invented (fixtures/run-2026-11-23.ts).
import type { DisplayInfo, GameEvent, GameEventBatch, HotkeyBinding, HotkeyResult, OverlayCreateParams, OverlayInfo, Rect, ThemeInfo } from '@eve-cyno/plugin-api';
import type { AppTimers, Channel, MainHost } from '../src/pages/mainapp.js';

export const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal',
  colors: { window: '#111111', background: '#222222', surface: '#333333', raised: '#444444', line: '#555555', text: '#eeeeee', textMuted: '#cccccc', textDim: '#999999', ok: '#00ff00', warn: '#ffff00', bad: '#ff0000', own: '#0e1015' },
  radius: 6, fonts: { display: 'D', body: 'B', mono: 'M' }, motion: 'full',
};

export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => { setImmediate(r); });
}

export type StorageCall = { op: 'get' | 'delete'; key: string } | { op: 'set'; key: string; json: string } | { op: 'keys' };

export class FakeStorage {
  readonly data = new Map<string, string>();
  readonly calls: StorageCall[] = [];
  constructor(seed: Record<string, unknown> = {}) { for (const [k, v] of Object.entries(seed)) this.data.set(k, JSON.stringify(v)); }
  get({ key }: { key: string }): Promise<unknown> { this.calls.push({ op: 'get', key }); const t = this.data.get(key); return Promise.resolve(t === undefined ? null : JSON.parse(t)); }
  set({ key, value }: { key: string; value: unknown }): Promise<true> { const json = JSON.stringify(value); this.calls.push({ op: 'set', key, json }); this.data.set(key, json); return Promise.resolve(true); }
  delete({ key }: { key: string }): Promise<boolean> { this.calls.push({ op: 'delete', key }); return Promise.resolve(this.data.delete(key)); }
  keys(): Promise<string[]> { this.calls.push({ op: 'keys' }); return Promise.resolve([...this.data.keys()]); }
  sets(): Array<{ key: string; json: string }> { return this.calls.flatMap((c) => (c.op === 'set' ? [{ key: c.key, json: c.json }] : [])); }
  gets(): string[] { return this.calls.flatMap((c) => (c.op === 'get' ? [c.key] : [])); }
  value(key: string): unknown { const t = this.data.get(key); return t === undefined ? undefined : JSON.parse(t); }
}

export type OCall =
  | { m: 'create'; p: OverlayCreateParams }
  | { m: 'update'; p: { id: number; visible?: boolean; clickThrough?: boolean } }
  | { m: 'setBounds'; p: { items: Array<{ id: number; bounds: Rect }> } };

export class MainFake {
  readonly storage: FakeStorage;
  constructor(seed: Record<string, unknown> = {}) { this.storage = new FakeStorage(seed); }
  getsAtSubscribe = -1;
  eventHandler: ((b: GameEventBatch) => void) | null = null;
  readonly subscribed: unknown[] = [];
  logChars: Array<{ key: string; lastLineAt: number; parsedShare: number; eventLines: number }> = [];
  readonly overlayCalls: OCall[] = [];
  nextOverlayId = 7;
  displayList: DisplayInfo[] = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, primary: true }];
  movedHandler: ((e: { id: number; bounds: Rect }) => void) | null = null;
  closedHandler: ((e: { id: number; reason: 'closed' | 'crashed' }) => void) | null = null;
  themeHandler: ((t: ThemeInfo) => void) | null = null;
  pressedHandler: ((e: { id: string }) => void) | null = null;
  readonly registered: HotkeyBinding[][] = [];
  /** What `hotkeys.register` answers: a function of the bindings; a throw makes the call reject. */
  answer: (b: HotkeyBinding[]) => HotkeyResult[] = (b) => b.map((x) => ({ id: x.id, chord: x.chord, ok: true, path: 'x11' as const }));
  readonly calls: string[] = [];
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
    subscribe: (p: { families: string[]; replay?: string }): Promise<{ families: string[] }> => { this.calls.push('gamelog.subscribe'); this.getsAtSubscribe = this.storage.gets().length; this.subscribed.push(p); return Promise.resolve({ families: p.families }); },
    characters: (): Promise<unknown[]> => Promise.resolve(this.logChars),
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
  readonly hotkeys = {
    register: (p: { bindings: HotkeyBinding[] }): Promise<HotkeyResult[]> => { this.registered.push(JSON.parse(JSON.stringify(p.bindings)) as HotkeyBinding[]); try { return Promise.resolve(this.answer(p.bindings)); } catch (e) { return Promise.reject(e as Error); } },
    onPressed: (h: (e: { id: string }) => void): void => { this.pressedHandler = h; },
  };
  readonly themeNs = {
    get: (): Promise<ThemeInfo> => Promise.resolve(THEME),
    onChanged: (h: (t: ThemeInfo) => void): void => { this.themeHandler = h; },
  };

  host(): MainHost {
    return { storage: this.storage, theme: this.themeNs, gamelog: this.gamelog as never, overlays: this.overlays, windows: { displays: () => { this.displaysCalls++; return Promise.resolve(this.displayList); } }, hotkeys: this.hotkeys };
  }
  /** One batch of the game log reaches the page. */
  send(events: GameEvent[], o: { dropped?: number; replayEnd?: boolean } = {}): void {
    this.eventHandler!({ events, dropped: o.dropped ?? 0, ...(o.replayEnd === true ? { replayEnd: true as const } : {}) });
  }
  /** Settles every held setBounds call. */
  releaseBounds(): void { for (const r of this.pendingBounds.splice(0)) r(); }
  /** The clickThrough values sent with overlays.update, in order. */
  clickThrough(): boolean[] { return this.overlayCalls.flatMap((c) => (c.m === 'update' && c.p.clickThrough !== undefined ? [c.p.clickThrough] : [])); }
  created(): OverlayCreateParams[] { return this.overlayCalls.flatMap((c) => (c.m === 'create' ? [c.p] : [])); }
  boundsSet(): Rect[] { return this.overlayCalls.flatMap((c) => (c.m === 'setBounds' ? c.p.items.map((i) => i.bounds) : [])); }
}

/** The bus as the tests see it: what the main page posts (a JSON copy, as the real channel clones), and a way to send it a message. */
export class FakeChannel implements Channel {
  readonly posted: unknown[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  postMessage(m: unknown): void { this.posted.push(JSON.parse(JSON.stringify(m))); }
  say(m: unknown): void { this.onmessage?.({ data: m } as MessageEvent); }
  ofType(t: string): Array<Record<string, unknown>> { return this.posted.filter((m): m is Record<string, unknown> => (m as { t?: string }).t === t); }
}

/** Timeouts on a hand-set clock (the number fields' debounce). */
export class AppClock implements AppTimers {
  private seq = 1;
  private t = 1_800_000_000_000;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): number { const id = this.seq++; this.pending.set(id, { at: this.t + ms, fn }); return id; }
  clearTimeout(id: number): void { this.pending.delete(id); }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const next = [...this.pending.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined) break;
      this.pending.delete(next[0]); this.t = next[1].at; next[1].fn();
    }
    this.t = end;
  }
  pendingTimeouts(): number { return this.pending.size; }
  /** This PC's clock. */
  now = (): number => this.t;
}
