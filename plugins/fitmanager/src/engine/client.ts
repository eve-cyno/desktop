// EngineClient over the host's `fit` namespace (API 1.14+). The namespace is probed through src/host.ts.
// No namespace: state `absent` and every call rejects { code: 'absent' }. `unavailable` means the engine stopped; an info() that
// answers `starting` means it is still starting. A change of sdeVersion or hashVersion is announced through onMetaChange.
import { api } from '../host.js';
import { createIdleQueue } from '../logic/idle.js';
import { cleanParseText } from '../logic/cleantext.js';
import type { HostBudget } from '../logic/budget.js';
import type { EngineClient, EngineError, EngineMeta, EngineState, EsiFitting, FitCanUse, FitImplantSet, FitJobStatus, ImplantBonusesResult, FitSkillReq, FitSolveResult, ItemInfo, ParsedFit, Priority } from './types.js';

export interface EngineClientHandle extends EngineClient {
  /** Ends the `starting` re-ask timer. */
  dispose(): void;
  /** Called when a result carries another sdeVersion or hashVersion than the stored meta (never for the first meta). */
  onMetaChange(fn: (meta: EngineMeta, previous: EngineMeta) => void): () => void;
}
export interface EngineClientOptions {
  namespace?: () => unknown;
  /** The timer the `starting` re-ask uses (default: the globals); a test passes its own. */
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
}
/** While the host answers info() with `starting` the client asks again after 1, 2 and 5 s, then every 5 s: it reaches `ready` with no other call. */
const INFO_RETRY_MS = [1_000, 2_000, 5_000];

const CODES: ReadonlyArray<EngineError['code']> = ['absent', 'bad_params', 'unavailable', 'timeout', 'rate_limited', 'too_large', 'not_found'];
const ITEM_INFO_MAX = 512;

/** The ids of one requiredSkills or canUse call, split into host calls of at most 512 (duplicates asked once). */
function chunks(typeIds: number[]): number[][] {
  const ids = [...new Set(typeIds)];
  const out: number[][] = [];
  for (let i = 0; i < ids.length; i += ITEM_INFO_MAX) out.push(ids.slice(i, i + ITEM_INFO_MAX));
  return out;
}

type Fn = (params?: unknown) => unknown;
type Failure = Error & EngineError;

function failure(code: EngineError['code'], message: string): Failure {
  return Object.assign(new Error(message), { code });
}
function normalise(e: unknown): Failure {
  const o = (e && typeof e === 'object' ? e : {}) as { code?: unknown; message?: unknown };
  const message = typeof o.message === 'string' ? o.message : typeof e === 'string' ? e : 'The engine call failed.';
  const code = CODES.find((c) => c === o.code);
  return failure(code ?? 'unavailable', message);
}
const defaultProbe = (): unknown => {
  try { return (api() as unknown as { fit?: unknown }).fit; } catch { return undefined; }   // no eveCyno global at all: absent
};

export function createEngineClient(opts: EngineClientOptions = {}): EngineClientHandle {
  const probe = opts.namespace ?? defaultProbe;
  let state: EngineState = probe() ? 'starting' : 'absent';
  let meta: EngineMeta | null = null;
  const timers = opts.timers ?? { setTimeout: (fn: () => void, ms: number) => { const h = setTimeout(fn, ms) as { unref?: () => void }; h.unref?.(); return h; }, clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>) };
  let infoTimer: unknown; let infoTries = 0; let disposed = false;
  const stateFns = new Set<(s: EngineState) => void>();
  const metaFns = new Set<(m: EngineMeta, prev: EngineMeta) => void>();

  const setState = (s: EngineState): void => {
    if (s === state) return;
    state = s;
    for (const fn of [...stateFns]) fn(s);
  };
  const refresh = (): Record<string, unknown> | null => {
    const ns = probe() as Record<string, unknown> | undefined | null;
    if (!ns || typeof ns !== 'object') { setState('absent'); return null; }
    if (state === 'absent') setState('starting');
    return ns;
  };
  const observe = (seen: { version?: string; sdeVersion?: string; hashVersion?: number }): void => {
    const prev = meta;
    const next: EngineMeta | null = prev
      ? { ...prev, ...(seen.version !== undefined ? { version: seen.version } : {}), ...(seen.sdeVersion !== undefined ? { sdeVersion: seen.sdeVersion } : {}), ...(seen.hashVersion !== undefined ? { hashVersion: seen.hashVersion } : {}) }
      : seen.version !== undefined && seen.sdeVersion !== undefined && seen.hashVersion !== undefined
        ? { version: seen.version, sdeVersion: seen.sdeVersion, hashVersion: seen.hashVersion, demo: false } : null;
    if (!next) return;
    meta = next;
    if (prev && (prev.sdeVersion !== next.sdeVersion || prev.hashVersion !== next.hashVersion)) for (const fn of [...metaFns]) fn(next, prev);
  };

  /** info() answered `starting`: ask again later, until the answer is not `starting` (ready), the call fails (the failure sets the state) or dispose(). */
  function askAgain(): void {
    if (disposed || infoTimer !== undefined || state !== 'starting') return;
    const ms = INFO_RETRY_MS[Math.min(infoTries++, INFO_RETRY_MS.length - 1)]!;
    infoTimer = timers.setTimeout(() => {
      infoTimer = undefined;
      if (disposed || state !== 'starting') return;
      call('info').catch(() => undefined);
    }, ms);
  }

  async function call<T>(method: string, params?: unknown): Promise<T> {
    const ns = refresh();
    if (!ns) throw failure('absent', 'There is no fitting engine in this host.');
    const fn = ns[method];
    if (typeof fn !== 'function') throw failure('unavailable', `The fitting engine does not offer ${method}.`);
    let result: unknown;
    try { result = await (fn as Fn).call(ns, params); } catch (e) {
      const f = normalise(e);
      if (f.code === 'unavailable') setState('stopped');
      throw f;
    }
    if (method === 'info') {
      const r = result as { version: string; sdeVersion: string; hashVersion: number; state?: string };
      observe(r);
      if (r.state === 'starting') { setState('starting'); askAgain(); } else { infoTries = 0; setState('ready'); }
    } else setState('ready');
    return result as T;
  }

  const c: EngineClientHandle = {
    dispose: () => { disposed = true; if (infoTimer !== undefined) timers.clearTimeout(infoTimer); infoTimer = undefined; },
    state: () => { refresh(); return state; },
    onState: (fn) => { stateFns.add(fn); return () => { stateFns.delete(fn); }; },
    onMetaChange: (fn) => { metaFns.add(fn); return () => { metaFns.delete(fn); }; },
    meta: () => meta,
    info: () => call('info'),
    parse: async (text) => {
      const r = await call<{ fits: ParsedFit[] }>('parse', { text: cleanParseText(text) }); // the one door every paste, file, drag-drop, backup chunk and model EFT passes
      const v = r.fits.find((f) => f.hashVersion !== undefined)?.hashVersion;
      if (v !== undefined) observe({ hashVersion: v });
      return r;
    },
    render: async (fit, name) => (await call<{ text: string }>('render', { fit, name, format: 'eft' })).text,
    hash: async (fit) => {
      const r = await call<Awaited<ReturnType<EngineClient['hash']>>>('hash', { fit });
      observe({ hashVersion: r.hashVersion });
      return r;
    },
    validate: async (fit, skills, _p, options) => {
      const r = await call<Awaited<ReturnType<EngineClient['validate']>>>('validate', { fit, skills, ...(options ? { options } : {}) });
      observe(r.engine);
      return r;
    },
    evaluate: async (fit, skills, options) => {
      const r = await call<Awaited<ReturnType<EngineClient['evaluate']>>>('evaluate', { fit, skills, ...(options ? { options } : {}) });
      observe(r.engine);
      return r;
    },
    searchItems: (q) => call('searchItems', q),
    itemInfo: async (typeIds) => {
      const ids = [...new Set(typeIds)];
      const out = new Map<number, ItemInfo>();
      for (let i = 0; i < ids.length; i += ITEM_INFO_MAX) {
        const part = await call<unknown>('itemInfo', { typeIds: ids.slice(i, i + ITEM_INFO_MAX) });
        for (const info of itemInfoList(part)) out.set(info.typeId, info);
      }
      return out;
    },
    fromEsi: async (fitting: EsiFitting) => {
      const r = await call<Awaited<ReturnType<EngineClient['fromEsi']>>>('fromEsi', { fitting });
      observe({ hashVersion: r.hashVersion });
      return r;
    },
    toEsi: (fit, name, description) => call('toEsi', { fit, name, description }),
    requiredSkills: async (typeIds) => {
      const out = { items: [] as FitSkillReq[], unknown: [] as number[] };
      for (const part of chunks(typeIds)) {
        const r = await call<{ items: FitSkillReq[]; unknown: number[]; engine?: EngineMeta }>('requiredSkills', { typeIds: part });
        if (r.engine) observe(r.engine);
        out.items.push(...r.items); out.unknown.push(...r.unknown);
      }
      return out;
    },
    canUse: async (skills, typeIds) => {
      const out = { items: [] as FitCanUse[], unknown: [] as number[], skillsIgnored: 0 };
      for (const part of chunks(typeIds)) {
        const r = await call<{ items: FitCanUse[]; unknown: number[]; skillsIgnored: number; engine?: EngineMeta }>('canUse', { skills, typeIds: part });
        if (r.engine) observe(r.engine);
        out.items.push(...r.items); out.unknown.push(...r.unknown); out.skillsIgnored = Math.max(out.skillsIgnored, r.skillsIgnored);   // the same skills in every part: one count
      }
      return out;
    },
    solve: async (p) => {
      const r = await call<FitSolveResult>('solve', p);
      observe(r.engine);
      return r;
    },
    jobStart: async (spec) => {
      const r = await call<Awaited<ReturnType<EngineClient['jobStart']>> & { engine?: EngineMeta }>('jobStart', { spec });
      if (r.engine) observe(r.engine);
      return r;
    },
    jobStatus: async (jobId) => { const r = await call<FitJobStatus>('jobStatus', { jobId }); observe(r.engine); return r; },
    jobPage: async (jobId, limit, cursor) => {
      const r = await call<Awaited<ReturnType<EngineClient['jobPage']>> & { engine?: EngineMeta }>('jobPage', { jobId, limit, ...(cursor !== undefined ? { cursor } : {}) });
      if (r.engine) observe(r.engine);
      return r;
    },
    jobCancel: async (jobId) => { const r = await call<FitJobStatus>('jobCancel', { jobId }); observe(r.engine); return r; },
    implantSets: async () => {   // 1.20.0; a host without the method answers `unavailable` from `call` (no state change), the caller shows no sets
      const r = await call<{ sets: FitImplantSet[]; engine?: EngineMeta }>('implantSets');
      if (r.engine) observe(r.engine);
      return { sets: Array.isArray(r.sets) ? r.sets : [] };
    },
    implantBonuses: async (implants) => {   // 1.21.0; same handling as implantSets: a host without the method answers `unavailable` (no state change); bad ids are the host's `bad_params`
      const r = await call<Partial<ImplantBonusesResult> & { engine?: EngineMeta }>('implantBonuses', { implants });
      if (r.engine) observe(r.engine);
      const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
      return { items: list(r.items), totals: list(r.totals).map((x) => (Array.isArray(x.targets) ? x : { ...x, targets: [] })), sets: list(r.sets), unknown: list(r.unknown), ignored: list(r.ignored) };
    },
  };
  return c;
}

/**
 * The namespace's itemInfo answer is `{ items, unknown, engine }` (plugin-api FitNamespace). Only `items` are resolved types: an id in `unknown` stays out of the
 * map, so every caller shows it as unresolved, and an id the engine did resolve is never taken for unknown. Entries without a numeric typeId are dropped.
 */
function itemInfoList(part: unknown): ItemInfo[] {
  const items = (part as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? (items as ItemInfo[]).filter((i) => typeof i?.typeId === 'number') : [];
}

/** The host `fit` namespace's token bucket (host/src/hostapi/fitmethods.ts: 50 calls a second, burst 50) and the headroom bulk work leaves to interactive calls. */
const HOST_RATE_PER_SECOND = 50;
const BULK_RESERVE = 10;
const RETRY_BACKOFF_MS = [20, 50, 120, 250, 500];     // a rate_limited call waits and tries again this many times (the host bucket gives a token back every 20 ms)
const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface LimitOptions {
  maxInFlight?: number;
  /** calls a second, also the burst (default 50, the host's cap) */
  ratePerSecond?: number;
  /** tokens that a call of priority 'idle' (bulk work) leaves in the bucket for interactive calls (default 10) */
  reserve?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** waits before the retries of a call the host refused with rate_limited (default 20, 50, 120, 250, 500 ms) */
  backoffMs?: readonly number[];
  /** the plugin's view of the host's all-methods bucket: a call of priority 'idle' waits until it leaves the bucket's reserve alone (default: no such wait) */
  budget?: HostBudget;
}

/**
 * One shared limiter for every engine call of the plugin. Three rules, whoever calls:
 *  - at most 4 calls in flight, interactive ones ('now', the default) before idle ones;
 *  - a token bucket of 50 calls a second (burst 50), the same numbers and algorithm as the host's FitCaps, which never queues and refuses an over-cap call at once; a token is
 *    taken when the call starts, so the host sees the calls at the pace the bucket allows. A call with priority 'idle' is bulk work (rehash, ESI swap-in, import): it takes a token
 *    only while 10 stay behind, so an interactive call (an evaluate while the editor is open) never waits for the bulk work's tokens;
 *  - a rate_limited answer from the host (the two buckets drifted: the call may have waited, the host counts its own clock) is tried again after 20, 50, 120, 250 and 500 ms, then goes on.
 *    Every other error passes unchanged.
 * The queues in the app, the Why view and the browser view each cap their own callers; this wrapper caps the total. Calls that carry a priority keep it.
 * The wrapper is the client the app should hand to everything: createApp({ engine: limitEngine(...) }).
 */
export function limitEngine(engine: EngineClient, o: LimitOptions = {}): EngineClient & { inFlight(): number; peak(): number } {
  const q = createIdleQueue(o.maxInFlight === undefined ? {} : { maxInFlight: o.maxInFlight });
  const rate = o.ratePerSecond ?? HOST_RATE_PER_SECOND;
  const reserve = o.reserve ?? BULK_RESERVE;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? realSleep;
  const backoff = o.backoffMs ?? RETRY_BACKOFF_MS;
  let tokens = rate; let at = now();
  /** 0 when a token was taken, else the ms to wait until one can be taken with `keep` tokens left behind. */
  const take = (keep: number): number => {
    const t = now();
    tokens = Math.min(rate, tokens + Math.max(0, t - at) * rate / 1000); at = t;
    if (tokens - 1 >= keep) { tokens -= 1; return 0; }
    return Math.max(1, Math.ceil((keep + 1 - tokens) * 1000 / rate));
  };
  const paced = async <T>(p: Priority | undefined, fn: () => Promise<T>, retry = true): Promise<T> => {
    const keep = p === 'idle' ? reserve : 0;
    for (let i = 0; ; i++) {
      if (p === 'idle' && o.budget) await o.budget.room(1);
      for (let wait = take(keep); wait > 0; wait = take(keep)) await sleep(wait);
      try { return await fn(); } catch (e) {
        if (!retry || (e as { code?: string } | null)?.code !== 'rate_limited' || i >= backoff.length) throw e;
        await sleep(backoff[i]!);
      }
    }
  };
  const via = <T>(p: Priority | undefined, fn: () => Promise<T>, retry = true): Promise<T> => q.run(() => paced(p, fn, retry), p ?? 'now');
  return {
    state: () => engine.state(), onState: (fn) => engine.onState(fn), meta: () => engine.meta(), onMetaChange: (fn) => engine.onMetaChange(fn),
    info: () => via(undefined, () => engine.info()),
    parse: (text) => via(undefined, () => engine.parse(text)),
    render: (fit, name) => via(undefined, () => engine.render(fit, name)),
    hash: (fit, p) => via(p, () => engine.hash(fit, p)),
    validate: (fit, skills, p, options) => via(p, () => engine.validate(fit, skills, p, options)),
    evaluate: (fit, skills, options, p) => via(p, () => engine.evaluate(fit, skills, options, p)),
    searchItems: (query) => via(undefined, () => engine.searchItems(query)),
    itemInfo: async (typeIds) => {   // one host call, one token and one retry budget per 512 ids
      const ids = [...new Set(typeIds)];
      const out = new Map<number, ItemInfo>();
      for (let i = 0; i < ids.length; i += ITEM_INFO_MAX) {
        const part = ids.slice(i, i + ITEM_INFO_MAX);
        for (const [id, v] of await via(undefined, () => engine.itemInfo(part))) out.set(id, v);
      }
      return out;
    },
    fromEsi: (f, p) => via(p, () => engine.fromEsi(f, p)),
    toEsi: (fit, name, description) => via(undefined, () => engine.toEsi(fit, name, description)),
    requiredSkills: async (typeIds, p) => {   // one token and one retry budget per 512 ids, like itemInfo
      const out = { items: [] as FitSkillReq[], unknown: [] as number[] };
      for (const part of chunks(typeIds)) {
        const r = await via(p, () => engine.requiredSkills(part, p));
        out.items.push(...r.items); out.unknown.push(...r.unknown);
      }
      return out;
    },
    canUse: async (skills, typeIds, p) => {
      const out = { items: [] as FitCanUse[], unknown: [] as number[], skillsIgnored: 0 };
      for (const part of chunks(typeIds)) {
        const r = await via(p, () => engine.canUse(skills, part, p));
        out.items.push(...r.items); out.unknown.push(...r.unknown); out.skillsIgnored = Math.max(out.skillsIgnored, r.skillsIgnored);
      }
      return out;
    },
    solve: (params, p) => via(p, () => engine.solve(params, p)),
    jobStart: (spec) => via(undefined, () => engine.jobStart(spec), false),   // rate_limited here means a second job of this plugin, not the bucket: it is not retried
    jobStatus: (jobId) => via(undefined, () => engine.jobStatus(jobId)),
    jobPage: (jobId, limit, cursor) => via(undefined, () => engine.jobPage(jobId, limit, cursor)),
    jobCancel: (jobId) => via(undefined, () => engine.jobCancel(jobId)),
    implantSets: (p) => via(p, () => engine.implantSets(p)),
    implantBonuses: (implants, p) => via(p, () => engine.implantBonuses(implants, p)),
    inFlight: () => q.inFlight(), peak: () => q.peak(),
  };
}
