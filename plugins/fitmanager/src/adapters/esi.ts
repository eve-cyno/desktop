// ESI adapter: reads /characters/{id}/fittings and nothing else, maps the answer
// with the engine, swaps the owned list in one store call and keeps the last good list on every failure. Texts come from strings.ts.
import type { CharacterInfo, CharactersNamespace, EsiNamespace, EsiResult } from '@eve-cyno/plugin-api';
import type { EngineFit, EsiFitting, Priority } from '../engine/types.js';
import type { EsiOverlay, FitBody, LibraryRow } from '../logic/model.js';
import { plural } from '../logic/format.js';
import { t } from '../logic/strings.js';
import type { StringId } from '../logic/strings.js';

export type ReadReason = 'expand' | 'refresh' | 'retry' | 'timer';
export interface CharState {
  kind: 'notRead' | 'reading' | 'live' | 'zero' | 'busy' | 'reauth' | 'error' | 'offline' | 'engine' | 'starting';
  id?: StringId; text?: string; chip?: StringId;
  asOf?: number; retryAt?: number; status?: number;
}
export type OwnersResult =
  | { kind: 'notGranted' | 'none'; id: StringId; text: string }
  | { kind: 'list'; characters: CharacterInfo[] };

export interface EsiAdapterDeps {
  esi?: Pick<EsiNamespace, 'get'>;
  characters?: Pick<CharactersNamespace, 'list'>;
  engine: {
    /** One call per fitting: the mapped fit and its hash (API 1.15.0). 'idle': bulk work, the limiter leaves headroom to interactive calls. */
    fromEsi(f: EsiFitting, p?: Priority): Promise<{ fit: EngineFit; name: string; description: string; unmapped: Array<{ typeId: number; flag: string }>; hash: string; hashVersion: number }>;
    /** The engine's state and changes: a character is not read while the engine is not `ready`, and is read when it turns ready. Optional: no state means ready. */
    state?(): string;
    onState?(fn: (s: string) => void): () => void;
  };
  store: {
    replaceCharacterList(characterId: number, entries: Array<{ row: LibraryRow; body: FitBody }>, asOf: string): Promise<void>;
    overlays: { list(): Promise<EsiOverlay[]> };
    /** The ISO as-of of the owned list the store keeps for a character (written by replaceCharacterList), or null. */
    asOf?(characterId: number): Promise<string | null>;
  };
  settings: { get(): Promise<Record<string, unknown>>; onChanged(h: (c: { key: string }) => void): void };
  visibility: { state(): 'visible' | 'hidden'; onChange(fn: (s: 'visible' | 'hidden') => void): void };
  clock: { now(): number; setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void };
  formatTime(ms: number): string;
  /** What Fit saved and deleted lately applied to a fittings read: ESI caches the list for 300 s. Absent: the read is used as it came. */
  overlay?(characterId: number, body: EsiFitting[]): EsiFitting[];
}

export interface EsiAdapter {
  /** `maxWaitMs`: the most the list may be waited for in total (the app start must not hang on a busy host); no cap when absent. */
  owners(opts?: { maxWaitMs?: number }): Promise<OwnersResult>;
  state(id: number): CharState;
  read(id: number, reason: ReadReason): Promise<CharState>;
  readAll(reason: ReadReason): Promise<CharState[]>;
  offline(): boolean;
  start(): Promise<void>;
  stop(): void;
  onState(fn: (id: number, s: CharState) => void): () => void;
  /** The refresh running now (a readAll, or a read for 'refresh'), `{done: 0, total}` from its first moment; null when none runs. */
  progress(): RefreshProgress | null;
  /** One event per finished character, in order (`done` 1 to `total`), then one `null` when the refresh and its states are over. */
  onProgress(fn: (p: RefreshProgress | null) => void): () => void;
}
/** {total} is the characters of this refresh, {done} those finished, read or failed. */
export interface RefreshProgress { done: number; total: number }

const RETRY_MS = 60_000;
/** 420, 429 and every 5xx mean busy; the last good list stays. */
const isBusyStatus = (status: number): boolean => status === 420 || status === 429 || (status >= 500 && status <= 599);
/** The engine is not there (no `fit` namespace), stopped or too slow: the list is kept, ESI is not blamed and nothing polls; the read comes back when the engine turns ready. */
const ENGINE_DOWN = new Set(['absent', 'unavailable', 'timeout']);
/** A transient throttle of the engine: the list is kept and the read is tried again after RETRY_MS. */
const ENGINE_THROTTLE = 'rate_limited';

type Outcome = { state: CharState; unavailable: boolean };

export function createEsiAdapter(deps: EsiAdapterDeps): EsiAdapter {
  const { esi, characters, engine, store, settings, visibility, clock, formatTime } = deps;
  const states = new Map<number, CharState>();
  const lastGood = new Map<number, number>();
  const retryTimers = new Map<number, number>();
  const listeners = new Set<(id: number, s: CharState) => void>();
  const progressListeners = new Set<(p: RefreshProgress | null) => void>();
  let running: RefreshProgress | null = null;
  let offlineNow = false;
  let started = false;
  let subscribed = false;
  let unsubEngine: (() => void) | null = null;
  let disposed = false;     // set by stop(), cleared by start(): a read after stop() must not subscribe again
  let timer: number | undefined;
  let listRetry: number | undefined;   // the read of all characters, tried again after the list could not be asked

  /** Subscribed from creation, not from start(): the engine can turn ready while the app is still opening its store, before start() runs, and that event must not be lost. */
  function subscribeEngine(): void {
    if (disposed || unsubEngine || !engine.onState) return;
    unsubEngine = engine.onState((s) => {
      if (s === 'starting') return;
      if (s !== 'ready') {                                   // the engine went away while a character waited for it: it will not start, say so (no ESI read, no timer)
        for (const [id, st] of [...states]) if (st.kind === 'starting') emit(id, engineDown(id));
        return;
      }
      for (const [id, st] of [...states]) if (st.kind === 'engine' || st.kind === 'starting') void read(id, 'retry');
    });
  }

  const emit = (id: number, s: CharState): CharState => { states.set(id, s); for (const fn of listeners) fn(id, s); return s; };
  const withLast = (id: number, s: CharState): CharState => { const a = lastGood.get(id); return a === undefined ? s : { ...s, asOf: a }; };
  const clearRetry = (id: number): void => { clock.clearTimeout(retryTimers.get(id)); retryTimers.delete(id); };

  const loadedAsOf = new Set<number>();
  /** After a restart the last good time is the one the store kept with the list. */
  async function loadAsOf(id: number): Promise<void> {
    if (loadedAsOf.has(id) || !store.asOf) return;
    loadedAsOf.add(id);
    try {
      const iso = await store.asOf(id);
      const ms = iso === null ? NaN : Date.parse(iso);
      if (!Number.isNaN(ms) && !lastGood.has(id)) { lastGood.set(id, ms); if (!states.has(id)) states.set(id, { kind: 'notRead', asOf: ms }); }
    } catch { /* no stored time: the first read says it */ }
  }

  /** characters.list() answers busy (a reload with a large library empties the host's token bucket), too slow or not ready for a moment: it is asked again after these waits before the list is given up. */
  const OWNERS_BACKOFF_MS = [500, 1_500, 4_000];
  const waiters = new Set<{ handle: number; done: () => void }>();
  const wait = (ms: number): Promise<void> => new Promise((done) => {
    const w = { handle: 0, done: () => { clock.clearTimeout(w.handle); waiters.delete(w); done(); } };
    w.handle = clock.setTimeout(w.done, ms);
    waiters.add(w);
  });

  type Listed = { kind: 'ok'; list: CharacterInfo[] } | { kind: 'denied' } | { kind: 'failed' };
  let listing: Promise<Listed> | null = null;
  /**
   * The one place that asks characters.list(): every caller (owners, one character's read, the read of all) shares the answer of a call in flight and the same backoff.
   * A revoked Characters permission is final ('denied'). A busy, slow or not-ready host is asked again with a growing wait; anything else, or running out of waits or of
   * `maxWaitMs`, is 'failed': a host-call failure with no list, and ESI is not to blame.
   */
  function listAll(maxWaitMs = Infinity): Promise<Listed> {
    if (!characters || !esi) return Promise.resolve({ kind: 'ok', list: [] });
    if (listing) return listing;
    const list = characters.list.bind(characters);
    const p = (async (): Promise<Listed> => {
      let waited = 0;
      for (let k = 0; ; k++) {
        try { return { kind: 'ok', list: await list() }; } catch (e) {
          const code = (e as { code?: string }).code;
          if (code === 'not_permitted') return { kind: 'denied' };
          const transient = code !== undefined && ENGINE_DOWN.has(code) || code === ENGINE_THROTTLE;
          const ms = OWNERS_BACKOFF_MS[k];
          if (!transient || ms === undefined || waited + ms > maxWaitMs || disposed) return { kind: 'failed' };
          waited += ms;
          await wait(ms);
          if (disposed) return { kind: 'failed' };
        }
      }
    })().finally(() => { listing = null; });
    listing = p;
    return p;
  }

  async function owners(opts: { maxWaitMs?: number } = {}): Promise<OwnersResult> {
    if (!characters || !esi) return { kind: 'notGranted', id: 'fm.lb.3', text: t('fm.lb.3') };
    const r = await listAll(opts.maxWaitMs);
    if (r.kind === 'denied') return { kind: 'notGranted', id: 'fm.lb.3', text: t('fm.lb.3') };
    if (r.kind === 'failed') return { kind: 'notGranted', id: 'fm.lb.3.fail', text: t('fm.lb.3.fail') };
    if (r.list.length === 0) return { kind: 'none', id: 'fm.lb.4', text: t('fm.lb.4') };
    return { kind: 'list', characters: r.list };
  }

  async function swapIn(char: CharacterInfo, body: EsiFitting[], asOfMs: number): Promise<void> {
    const asOf = new Date(asOfMs).toISOString();
    const overlays = new Map((await store.overlays.list()).map((o) => [o.key, o]));
    const entries: Array<{ row: LibraryRow; body: FitBody }> = [];
    for (const f of body) {
      const m = await engine.fromEsi(f, 'idle');
      const ov = overlays.get(`esi/${char.id}/${m.hash}/${m.name}`);
      const id = `esi/${char.id}/${f.fitting_id}`;
      entries.push({
        row: {
          id, root: 'characters', ownerKey: `char:${char.id}`, folderId: ov?.folderId ?? null, name: m.name, hullTypeId: m.fit.hullTypeId, hullName: '', hullClass: '',
          tags: [...(ov?.tags ?? [])], hash: m.hash, hashVersion: m.hashVersion, designKey: m.hash, kind: 'fit', badges: [],
          provenance: { source: 'esi', ref: { kind: 'esi', characterId: char.id, fittingId: f.fitting_id }, fetchedAt: asOf }, createdAt: asOf, updatedAt: asOf,
        },
        body: { id, name: m.name, description: m.description, fit: m.fit, unresolved: m.unmapped.map((u) => ({ line: `${u.typeId} ${u.flag}` })), comments: [] },
      });
    }
    await store.replaceCharacterList(char.id, entries, asOf);
  }

  /** The engine is there but still starting: not an error and not "Not read". No chip, no timer; the engine turning ready brings the read back. */
  function engineStarting(id: number): CharState {
    clearRetry(id);
    return withLast(id, { kind: 'starting', id: 'fm.ed.5.starting', text: t('fm.ed.5.starting') });
  }

  /** The engine cannot map a read: an ESI error state would be a lie (ESI is fine), so the state names the engine. No retry timer: the engine turning ready brings the read back. */
  function engineDown(id: number): CharState {
    clearRetry(id);
    return withLast(id, { kind: 'engine', id: 'fm.ed.5.lists', text: t('fm.ed.5.lists'), chip: 'fm.chip.notRead' });
  }

  function failed(id: number, kind: 'busy' | 'reauth' | 'error', extra: Partial<CharState>, textId: StringId, params: Record<string, string | number> = {}): CharState {
    return withLast(id, { kind, id: textId, text: t(textId, params), ...extra });
  }

  function busy(id: number, res?: Pick<EsiResult, 'expiresAt'>): CharState {
    const now = clock.now();
    const retryAt = res?.expiresAt != null && res.expiresAt > now ? res.expiresAt : now + RETRY_MS;
    const last = lastGood.get(id);
    const seconds = Math.ceil((retryAt - now) / 1000);
    // no cached read yet: there is no time to show, so the "as of" clause is dropped rather than left empty
    const s = last === undefined
      ? failed(id, 'busy', { chip: 'fm.chip.esiBusy', retryAt }, 'fm.lb.6.nolast', { seconds })
      : failed(id, 'busy', { chip: 'fm.chip.esiBusy', retryAt }, 'fm.lb.6', { time: formatTime(last), seconds });
    scheduleRetry(id, retryAt - now);
    return s;
  }

  function scheduleRetry(id: number, ms: number): void {
    clearRetry(id);
    retryTimers.set(id, clock.setTimeout(() => { retryTimers.delete(id); void read(id, 'retry'); }, ms));
  }

  async function attempt(char: CharacterInfo): Promise<Outcome> {
    const id = char.id;
    const es = engine.state ? engine.state() : 'ready';
    if (es === 'starting') return { state: engineStarting(id), unavailable: false };                            // wait for the ready event, no timer
    if (es !== 'ready') return { state: engineDown(id), unavailable: false };      // nothing to map a read with: do not ask ESI
    let res: EsiResult;
    try {
      res = await esi!.get({ characterId: id, path: `/characters/${id}/fittings` });
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'not_permitted') return { state: failed(id, 'reauth', { chip: 'fm.chip.reauth' }, 'fm.lb.5'), unavailable: false };
      if (code === 'unavailable') return { state: failed(id, 'reauth', { chip: 'fm.chip.reauth' }, 'fm.lb.5'), unavailable: true };
      if (code === 'rate_limited' || code === 'timeout') return { state: busy(id), unavailable: false };
      return { state: hostFail(id), unavailable: false };
    }
    if (isBusyStatus(res.status)) return { state: busy(id, res), unavailable: false };
    if (res.status !== 200 || !Array.isArray(res.body)) return { state: errorState(id, res.status), unavailable: false };
    const asOfMs = res.lastModified ?? clock.now();
    const listed = deps.overlay ? deps.overlay(id, res.body as EsiFitting[]) : (res.body as EsiFitting[]);
    try {
      await swapIn(char, listed, asOfMs);
    } catch (e) {
      // The engine refused: nothing was swapped and the previous list stays. Not an ESI status.
      const code = (e as { code?: string }).code ?? '';
      if (ENGINE_DOWN.has(code)) {
        const s = engineDown(id);
        if (engine.state?.() === 'ready') scheduleRetry(id, RETRY_MS);   // a slow call on a ready engine ('timeout') sends no ready event: try again like a throttle
        return { state: s, unavailable: false };
      }
      if (code === ENGINE_THROTTLE) return { state: busy(id), unavailable: false };
      return { state: hostFail(id), unavailable: false };
    }
    lastGood.set(id, asOfMs);
    const count = listed.length;
    const s: CharState = count === 0
      ? { kind: 'zero', id: 'fm.lb.8', text: t('fm.lb.8'), asOf: asOfMs }
      : { kind: 'live', id: 'fm.lb.9', text: t(plural(count, { one: 'fm.lb.9.one', other: 'fm.lb.9' }) as 'fm.lb.9', { name: char.name, count }), asOf: asOfMs };
    return { state: s, unavailable: false };
  }

  /** The host could not be asked (or the engine/store failed in a way that is not an ESI answer): ESI is not blamed, no status number is shown, and the read is tried again. */
  function hostFail(id: number): CharState {
    const last = lastGood.get(id);
    scheduleRetry(id, RETRY_MS);
    return last === undefined
      ? { kind: 'error', chip: 'fm.chip.notRead', status: 0, id: 'fm.lb.7.host', text: t('fm.lb.7.host') }
      : { kind: 'error', chip: 'fm.chip.notRead', status: 0, id: 'fm.lb.7.host.last', text: t('fm.lb.7.host.last', { time: formatTime(last) }), asOf: last };
  }

  function errorState(id: number, status: number): CharState {
    const last = lastGood.get(id);
    return last === undefined
      ? { kind: 'error', chip: 'fm.chip.notRead', status, id: 'fm.lb.7.nolast', text: t('fm.lb.7.nolast', { status }) }
      : { kind: 'error', chip: 'fm.chip.notRead', status, id: 'fm.lb.7', text: t('fm.lb.7', { status, time: formatTime(last) }), asOf: last };
  }

  /**
   * One read per character at a time: a second caller (timer, readAll) joins the pending one, so two list swaps never interleave. A manual refresh (`fresh`, also the re-read
   * after a write) does not join: that read may have fetched its list before the write landed, so it runs after the pending one, never beside it.
   */
  const inFlight = new Map<number, Promise<Outcome>>();
  /** Per character: the fresh read chained behind the pending one that has not started yet. */
  const queued = new Map<number, Promise<Outcome>>();
  function run(id: number, known?: CharacterInfo[], fresh = false): Promise<Outcome> {
    subscribeEngine();
    const pending = inFlight.get(id);
    if (pending && !fresh) return pending;
    const waiting = queued.get(id);
    if (waiting) return waiting;          // a fresh read is queued and not started: join it, so at most one runs and one waits
    const start = (): Promise<Outcome> => { if (pending && queued.get(id) === p) queued.delete(id); return runOnce(id, known); };
    const p: Promise<Outcome> = (pending ? pending.then(start, start) : start()).finally(() => { if (inFlight.get(id) === p) inFlight.delete(id); });
    inFlight.set(id, p);
    if (pending) queued.set(id, p);
    return p;
  }

  async function runOnce(id: number, known?: CharacterInfo[]): Promise<Outcome> {
    let list = known;
    if (!list) {
      const r = await listAll();
      if (r.kind !== 'ok') { clearRetry(id); return { state: hostFail(id), unavailable: false }; }
      list = r.list;
    }
    const char = list.find((c) => c.id === id);
    clearRetry(id);
    await loadAsOf(id);
    if (!char) return { state: failed(id, 'reauth', { chip: 'fm.chip.reauth' }, 'fm.lb.5'), unavailable: false };
    emit(id, withLast(id, { kind: 'reading' }));
    return attempt(char);
  }

  const tell = (p: RefreshProgress | null): void => { for (const fn of progressListeners) fn(p); };
  /**
   * One refresh in progress, however many reads join it: a read that starts while another runs adds its characters to the total and the refresh ends when the last of
   * them has ended, so Refresh and the status line do not drop out while a readAll still runs after a single refresh.
   */
  let joined = 0;
  function begin(total: number): void {
    if (running === null) running = { done: 0, total }; else { running.total += total; tell({ ...running }); }
    joined++;
  }
  function finish(): void { if (running !== null) { running.done++; tell({ ...running }); } }
  function end(): void { joined = Math.max(0, joined - 1); if (joined === 0 && running !== null) { running = null; tell(null); } }

  async function read(id: number, _reason: ReadReason): Promise<CharState> {
    if (_reason === 'refresh') {
      begin(1);
      try { return await readOne(id, _reason); } finally { finish(); end(); }
    }
    return readOne(id, _reason);
  }

  async function readOne(id: number, _reason: ReadReason): Promise<CharState> {
    const o = await run(id, undefined, _reason === 'refresh');
    if (!o.unavailable) offlineNow = false;
    const s = emit(id, o.state);
    if (s.kind === 'starting' && engine.state?.() === 'ready') return readOne(id, _reason);      // it turned ready while this read ended: no event is coming for it (only 'starting': 'engine' would loop)
    return s;
  }

  async function readAll(_reason: ReadReason): Promise<CharState[]> {
    const r = await listAll();
    if (r.kind !== 'ok') {                                                                  // no list to read from: ask again later, the characters keep their states
      clock.clearTimeout(listRetry);
      if (!disposed) listRetry = clock.setTimeout(() => { listRetry = undefined; void readAll('retry'); }, RETRY_MS);
      return [];
    }
    const list = r.list;
    begin(list.length);
    let outs: Outcome[];
    try {
      outs = await Promise.all(list.map((c) => run(c.id, list).finally(() => { finish(); })));
    } catch (e) { end(); throw e; }
    offlineNow = outs.length > 0 && outs.every((o) => o.unavailable);
    const result = outs.map((o, i) => {
      const id = list[i].id;
      if (offlineNow) return emit(id, withLast(id, { kind: 'offline', id: 'fm.lb.10', text: t('fm.lb.10') }));
      const s = emit(id, o.state);
      if (s.kind === 'starting' && engine.state?.() === 'ready') void read(id, 'retry');
      return s;
    });
    end();                                                                                  // after the final states: the status line never shows "0 read" between the two
    return result;
  }

  async function intervalMs(): Promise<number> {
    const v = (await settings.get()).autoRefreshEsi;
    return typeof v === 'number' && v > 0 ? v * 60_000 : 0;
  }

  async function arm(): Promise<void> {
    clock.clearTimeout(timer); timer = undefined;
    if (!started) return;
    const ms = await intervalMs();
    if (!started || ms === 0) return;
    clock.clearTimeout(timer);
    timer = clock.setTimeout(() => {
      timer = undefined;
      void arm();
      if (visibility.state() === 'visible') void readAll('timer');
    }, ms);
  }

  subscribeEngine();

  return {
    owners,
    state: (id) => states.get(id) ?? { kind: 'notRead' },
    read, readAll,
    offline: () => offlineNow,
    async start() {
      if (started) return;
      started = true; disposed = false;
      if (!subscribed) { subscribed = true; settings.onChanged((c) => { if (c.key === 'autoRefreshEsi' && started) void arm(); }); }
      subscribeEngine();
      try { const r = await listAll(); if (r.kind === 'ok') await Promise.all(r.list.map((c) => loadAsOf(c.id))); } catch { /* the first read reports a failing list */ }
      await arm();
    },
    stop() {
      started = false; disposed = true;
      unsubEngine?.(); unsubEngine = null;
      clock.clearTimeout(timer); timer = undefined; running = null; joined = 0;
      clock.clearTimeout(listRetry); listRetry = undefined;
      for (const w of [...waiters]) w.done();                                                // a backoff wait ends now and sees `disposed`
      for (const id of [...retryTimers.keys()]) clearRetry(id);
    },
    onState(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    progress: () => (running ? { ...running } : null),
    onProgress(fn) { progressListeners.add(fn); return () => { progressListeners.delete(fn); }; },
  };
}
