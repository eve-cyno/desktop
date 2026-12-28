// Mining Ledger entry point: wires the host (gamelog, characters, dataapi, files, storage, theme) to the pure modules.
// `start` takes the api, the root element, a clock and an optional renderer, so a test can run it with fakes.
// Rules kept here:
// - `Prices.ensure()` / `refresh()` can stay pending for many seconds (market calls are paced): never awaited on an event or UI path.
// - One `Prices` instance per app.
// - Replay is not time ordered: events go to the reducer as they come, never sorted or buffered.
// - Names are display text only and reach the view as strings; this file creates no elements (view.ts does).
import type { EveCyno, GameEvent, GameEventBatch, ThemeInfo } from '@eve-cyno/plugin-api';
import { api as hostApi, hasHost } from './host.js';
import { applyEvent, createSession, newSession as ledgerNewSession, type LedgerEvent } from './ledger.js';
import { COMPRESSED_PAIRS, oreInfo } from './ores.js';
import { materialIds, mineralValuePerUnit } from './reprocess.js';
import { createPrices, type Basis } from './prices.js';
import { createStore, cleanName } from './store.js';
import { summarize, type ViewModel } from './summary.js';
import { csvName, toCsv } from './csv.js';
import { render as viewRender } from './view.js';

export type { Basis } from './prices.js';

export interface UiState {
  state: 'rebuilding' | 'live' | 'waiting' | 'revoked' | 'language';
  notes: string[];
  basis: Basis;
  expanded: Set<string>;
  actions: {
    newSession(): Promise<void>;
    exportCsv(): Promise<void>;
    refreshPrices(): void;
    setBasis(b: Basis): Promise<void>;
    toggleRow(key: string): void;
    nameIt(key: string, name: string): Promise<void>;
  };
}

export interface Clock {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

export interface StartOptions {
  render?: (vm: ViewModel, ui: UiState) => void;
}

const MINING_KINDS = new Set<string>(['MiningYield', 'MiningResidue', 'MiningStop']);
const STOPS = new Set<string>(['HoldFull', 'AsteroidDepleted', 'TargetLost']);
/** A language check also runs every this many ticks while no character has produced a parsed line. */
const LANGUAGE_RECHECK_TICKS = 30;
/** No replay batch for this long after subscribing: leave "rebuilding" (the host ends a replay itself at 60 s; this fallback only covers a replay that sends nothing). */
export const REPLAY_FALLBACK_MS = 20_000;
/** A failed vault-name lookup is retried once more, not before this long after the last try. */
export const VAULT_RETRY_MS = 60_000;

/** The page renderer: view.ts into the root (the actions travel in `ui.actions`). */
function defaultRender(root: HTMLElement): (vm: ViewModel, ui: UiState) => void {
  return (vm, ui) => viewRender(root, vm, ui);
}

/** The wire shape is checked field by field: junk is dropped, never thrown on. */
function toLedgerEvent(e: unknown): LedgerEvent | null {
  if (typeof e !== 'object' || e === null) return null;
  const g = e as Partial<GameEvent>;
  if (typeof g.key !== 'string' || g.key === '') return null;
  if (typeof g.kind !== 'string' || !MINING_KINDS.has(g.kind)) return null;
  if (typeof g.t !== 'number' || !Number.isFinite(g.t)) return null;
  const out: LedgerEvent = { key: g.key, t: g.t, kind: g.kind as LedgerEvent['kind'] };
  if (typeof g.amount === 'number') out.amount = g.amount;
  if (typeof g.ore === 'string') out.ore = g.ore;
  if (g.crit === true) out.crit = true;
  if (typeof g.stop === 'string' && STOPS.has(g.stop)) out.stop = g.stop;
  if (typeof g.characterId === 'number' && Number.isInteger(g.characterId)) out.characterId = g.characterId;
  return out;
}

function localStamp(ms: number | null): string {
  if (ms === null) return '';
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Only values of the right type are written; a bad field is left out (the previous value stays). */
function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors, f = t.fonts;
  const all: Record<string, unknown> = {
    '--ml-window': c.window, '--ml-bg': c.background, '--ml-surface': c.surface, '--ml-raised': c.raised, '--ml-line': c.line,
    '--ml-text': c.text, '--ml-text-muted': c.textMuted, '--ml-text-dim': c.textDim, '--ml-ok': c.ok, '--ml-warn': c.warn, '--ml-bad': c.bad,
    '--ml-own': c.own, '--ml-radius': typeof t.radius === 'number' && Number.isFinite(t.radius) ? `${t.radius}px` : undefined,
    '--ml-font-display': f.display, '--ml-font-body': f.body, '--ml-font-mono': f.mono,
  };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(all)) if (typeof v === 'string') out[k] = v;
  return out;
}

export async function start(api: EveCyno, root: HTMLElement, clock: Clock, opts: StartOptions = {}): Promise<{ stop(): void }> {
  const render = opts.render ?? defaultRender(root);
  const store = createStore(api.storage ?? null);
  const session = createSession();
  const vault = new Map<number, string>();
  const vaultTries = new Map<number, { n: number; t: number }>();
  const seenTypeIds = new Set<number>();
  const requested = new Set<number>();
  const expanded = new Set<string>();
  let stopped = false;
  let basis: Basis = 'average';
  let names: Record<string, string> = {};
  let replaying = true;
  let revoked = api.gamelog === undefined;
  let language = false;
  let dropped = false;
  let latestT: number | null = null;
  let ticks = 0;
  let exporting: Promise<void> | null = null;
  let lastReplayAt = 0;
  let subscribedAt: number | null = null;
  let interval: unknown;

  const prices = createPrices(api.dataapi === undefined ? null : {
    call: (p) => api.dataapi!.call(p),
    now: () => clock.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    load: () => store.priceCacheIO.load(),
    save: (v) => store.priceCacheIO.save(v),
    onChange: () => draw(),
  }, COMPRESSED_PAIRS, (raw, _compressed, isk, book) => {
    // The view's outlier guard: a Jita sell above twice the minerals' value is not a price, so the raw ore is still asked.
    const m = mineralValuePerUnit(raw, book, 'jita');
    return m === null || isk <= 2 * m;
  });

  const label = (key: string, characterId?: number): string | null => {
    if (characterId !== undefined) { const v = vault.get(characterId); if (v !== undefined) return v; }
    return Object.hasOwn(names, key) ? names[key]! : null;
  };

  function uiState(vm: ViewModel): UiState {
    let state: UiState['state'];
    if (revoked) state = 'revoked';
    else if (replaying) state = 'rebuilding';
    else if (vm.chars.length === 0) state = language ? 'language' : 'waiting';
    else state = 'live';
    const notes: string[] = [];
    if (dropped) notes.push('Some events were dropped: totals may be low.');
    return { state, notes, basis, expanded, actions };
  }

  // The log's clock and the PC's clock can differ by seconds (clock drift, read latency). `isMiningAt` and the mining clock compare log time with "now", so
  // "now" is moved onto the log's clock by the median of rx - t over the latest live events (replayed events say nothing about it).
  const OFFSET_KEEP = 21, OFFSET_MAX_MS = 600_000;
  const offsets: number[] = [];
  let offset = 0;
  function noteOffset(raw: unknown): void {
    if (replaying) return;
    const g = raw as { rx?: unknown; t?: unknown } | null;
    if (typeof g?.rx !== 'number' || typeof g.t !== 'number' || !Number.isFinite(g.rx) || !Number.isFinite(g.t)) return;
    offsets.push(Math.max(-OFFSET_MAX_MS, Math.min(OFFSET_MAX_MS, g.rx - g.t)));
    if (offsets.length > OFFSET_KEEP) offsets.shift();
    offset = [...offsets].sort((a, b) => a - b)[offsets.length >> 1]!;
  }
  const logNow = (): number => clock.now() - offset;

  function draw(): void {
    if (stopped) return;
    try {
      const vm = summarize(session, prices, basis, logNow(), label);
      render(vm, uiState(vm));
    } catch (e) {
      console.error('miningledger: render failed', e);
    }
  }

  const actions: UiState['actions'] = {
    async newSession(): Promise<void> {
      if (latestT === null) return; // nothing seen: nothing to clear
      ledgerNewSession(session, latestT);
      dropped = false;
      draw();
      await store.saveBaseline(session.baselineT);
    },
    exportCsv(): Promise<void> {
      // No await before saveText: the host needs the click's user gesture.
      const files = api.files;
      if (files === undefined) return Promise.resolve();
      if (exporting !== null) return exporting; // a save dialog is already open
      const vm = summarize(session, prices, basis, logNow(), label);
      const book = prices.book();
      const text = toCsv(vm, localStamp(vm.startT), basis, book.asOf, book.fetchedAt);
      const p = files.saveText({ suggestedName: csvName(new Date(clock.now())), text, extensions: ['csv'] }).then(() => undefined, () => undefined);
      const done = p.then(() => { exporting = null; });
      exporting = done;
      return done;
    },
    refreshPrices(): void {
      if (seenTypeIds.size === 0) return;
      prices.refresh(withMaterials([...seenTypeIds])).catch(() => undefined);
    },
    async setBasis(b: Basis): Promise<void> {
      if (b !== 'average' && b !== 'jita') return;
      basis = b;
      draw();
      await store.saveBasis(b);
    },
    toggleRow(key: string): void {
      if (!expanded.delete(key)) expanded.add(key);
      draw();
    },
    async nameIt(key: string, name: string): Promise<void> {
      await store.saveName(key, name);
      names = await store.loadNames();
      draw();
    },
  };

  async function loadVault(): Promise<void> {
    if (api.characters === undefined) return;
    try {
      const list = await api.characters.list();
      for (const c of Array.isArray(list) ? list : []) {
        if (typeof c?.id === 'number' && typeof c.name === 'string') { const n = cleanName(c.name); if (n !== '') vault.set(c.id, n); }
      }
    } catch { /* names stay "Client N" */ }
    draw();
  }

  async function checkLanguage(): Promise<void> {
    if (api.gamelog === undefined) return;
    try {
      const list = await api.gamelog.characters();
      const rows = Array.isArray(list) ? list : [];
      const low = rows.some((c) => c.parsedShare < 0.2 && c.eventLines >= 20);
      const healthy = rows.some((c) => c.parsedShare >= 0.2 && c.eventLines > 0);
      language = low && !healthy;
    } catch { language = false; }
    draw();
  }

  // Ore ids, the compressed ids priced in their place, then the mineral ids they reprocess into (the price book orders the best-sell calls).
  function withMaterials(ids: number[]): number[] {
    const compressed = ids.flatMap((id) => COMPRESSED_PAIRS.get(id) ?? []);
    return [...ids, ...compressed, ...materialIds(ids)];
  }

  function requestPrices(ids: number[]): void {
    const todo = withMaterials(ids).filter((id) => !requested.has(id));
    for (const id of todo) requested.add(id);
    if (todo.length > 0) prices.ensure(todo).catch(() => undefined);
  }

  function onBatch(batch: GameEventBatch): void {
    if (stopped || typeof batch !== 'object' || batch === null) return;
    const events = Array.isArray(batch.events) ? batch.events : [];
    const fresh = new Set<number>();
    let unknownVault = false;
    for (const raw of events) {
      noteOffset(raw);
      const e = toLedgerEvent(raw);
      if (e === null) continue;
      if (latestT === null || e.t > latestT) latestT = e.t;
      applyEvent(session, e);
      if (e.kind === 'MiningYield' && e.ore !== undefined) {
        const info = oreInfo(e.ore);
        if (info !== null && !seenTypeIds.has(info.typeId)) { seenTypeIds.add(info.typeId); fresh.add(info.typeId); }
      }
      if (e.characterId !== undefined && !vault.has(e.characterId)) {
        const tried = vaultTries.get(e.characterId);
        if (tried === undefined || (tried.n < 2 && clock.now() - tried.t >= VAULT_RETRY_MS)) {
          vaultTries.set(e.characterId, { n: (tried?.n ?? 0) + 1, t: clock.now() });
          unknownVault = true;
        }
      }
    }
    if (!replaying && typeof batch.dropped === 'number' && batch.dropped > 0) dropped = true;
    const wasReplaying = replaying;
    if (batch.replayEnd === true) replaying = false;
    if (replaying) lastReplayAt = clock.now();
    // Prices: not before replayEnd; then once for every ore replayed, later only for new ids. Never awaited here.
    if (!replaying) requestPrices(wasReplaying ? [...seenTypeIds] : [...fresh]);
    if (unknownVault) void loadVault();
    if (wasReplaying && !replaying) void checkLanguage();
    draw();
  }

  // Storage first (fast): settings, names, baseline, price cache. A bad value gives a default.
  basis = await store.loadBasis();
  names = await store.loadNames();
  session.baselineT = await store.loadBaseline();
  try { await prices.loadCache(); } catch { /* no cache */ }

  if (api.theme !== undefined) {
    const apply = (t: ThemeInfo): void => {
      if (stopped) return;
      if (typeof t !== 'object' || t === null || typeof t.colors !== 'object' || t.colors === null || typeof t.fonts !== 'object' || t.fonts === null) return;
      const doc = (root as { ownerDocument?: { documentElement?: HTMLElement } }).ownerDocument?.documentElement ?? root;
      for (const [k, v] of Object.entries(themeVars(t))) doc.style.setProperty(k, v);
    };
    void api.theme.get().then(apply, () => undefined);
    api.theme.onChanged(apply);
  }

  interval = clock.setInterval(() => {
    if (stopped) return;
    ticks++;
    if (replaying && subscribedAt !== null && clock.now() - Math.max(subscribedAt, lastReplayAt) >= REPLAY_FALLBACK_MS) {
      // No replayEnd and no replay batch for a while: do not stay "rebuilding" forever. A real replayEnd later is harmless.
      replaying = false;
      requestPrices([...seenTypeIds]);
      void checkLanguage();
    }
    if (ticks % LANGUAGE_RECHECK_TICKS === 0 && !replaying && session.characters.size === 0) void checkLanguage();
    draw();
  }, 1000);

  const handle = { stop(): void { if (stopped) return; stopped = true; clock.clearInterval(interval); } };

  if (api.gamelog === undefined) { draw(); return handle; }

  api.gamelog.onEvents(onBatch);
  draw();
  void loadVault();
  try {
    await api.gamelog.subscribe({ families: ['mining'], replay: 'session' });
  } catch {
    revoked = true; // not granted or refused: the same plain message
    draw();
    return handle;
  }
  subscribedAt = clock.now();
  void checkLanguage();
  return handle;
}

// Real page: run with the host's global. Skipped where there is no DOM (tests import this module).
if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root !== null) {
    // No host: an empty api renders the plain unavailable state (the revoked message) instead of a blank page.
    void start(hasHost() ? hostApi() : ({} as EveCyno), root, {
      now: () => Date.now(),
      setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
      clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
    });
  }
}
