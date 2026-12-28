// A test shim that gives any EngineClient the host's limits for the `fit` namespace (host/src/hostapi/fitmethods.ts FitCaps): one token bucket of 50 calls a second
// (burst 50, TokenBuckets.take's algorithm), at most 4 calls in flight, and no queue: a call over a cap rejects at once with { code: 'rate_limited' }. As in FitCaps.begin,
// a call refused for the in-flight cap has already taken its token. Each accepted call takes `latencyMs` of the manual clock before the wrapped engine answers.
import type { EngineClient } from '../src/engine/types.js';
import type { Clock } from './clock.js';

export const HOST_RATE = 50;
export const HOST_IN_FLIGHT = 4;

export interface CappedStats { accepted: number; rejected: number; byMethod: Map<string, number>; peak: number }
export type Capped = EngineClient & { stats: CappedStats };

export function capped(engine: EngineClient, clock: Clock, o: { latencyMs?: number } = {}): Capped {
  const latency = o.latencyMs ?? 2;
  const stats: CappedStats = { accepted: 0, rejected: 0, byMethod: new Map(), peak: 0 };
  let tokens = HOST_RATE; let at = clock.now(); let inFlight = 0;
  const limited = (message: string): Error => Object.assign(new Error(message), { code: 'rate_limited' as const });
  const take = (): boolean => {
    const t = clock.now();
    tokens = Math.min(HOST_RATE, tokens + Math.max(0, t - at) * HOST_RATE / 1000); at = t;
    const ok = tokens >= 1; if (ok) tokens -= 1; return ok;
  };
  const guard = async <T>(method: string, fn: () => Promise<T>): Promise<T> => {
    if (!take()) { stats.rejected++; throw limited(`fit: at most ${HOST_RATE} calls a second`); }
    if (inFlight >= HOST_IN_FLIGHT) { stats.rejected++; throw limited(`fit: at most ${HOST_IN_FLIGHT} calls in flight`); }
    inFlight++; stats.peak = Math.max(stats.peak, inFlight); stats.accepted++; stats.byMethod.set(method, (stats.byMethod.get(method) ?? 0) + 1);
    try { await new Promise<void>((r) => clock.setTimeout(r, latency)); return await fn(); } finally { inFlight--; }
  };
  const c: Capped = {
    stats,
    state: () => engine.state(), onState: (fn) => engine.onState(fn), meta: () => engine.meta(), onMetaChange: (fn) => engine.onMetaChange(fn),
    info: () => guard('info', () => engine.info()),
    parse: (text) => guard('parse', () => engine.parse(text)),
    render: (fit, name) => guard('render', () => engine.render(fit, name)),
    hash: (fit) => guard('hash', () => engine.hash(fit)),
    validate: (fit, skills, p, options) => guard('validate', () => engine.validate(fit, skills, p, options)),
    evaluate: (fit, skills, options, p) => guard('evaluate', () => engine.evaluate(fit, skills, options, p)),
    searchItems: (q) => guard('searchItems', () => engine.searchItems(q)),
    itemInfo: (ids) => guard('itemInfo', () => engine.itemInfo(ids)),
    fromEsi: (f) => guard('fromEsi', () => engine.fromEsi(f)),
    toEsi: (fit, name, description) => guard('toEsi', () => engine.toEsi(fit, name, description)),
    requiredSkills: (ids, p) => guard('requiredSkills', () => engine.requiredSkills(ids, p)),
    canUse: (skills, ids, p) => guard('canUse', () => engine.canUse(skills, ids, p)),
    solve: (params, p) => guard('solve', () => engine.solve(params, p)),
    jobStart: (spec) => guard('jobStart', () => engine.jobStart(spec)),
    jobStatus: (id) => guard('jobStatus', () => engine.jobStatus(id)),
    jobPage: (id, limit, cursor) => guard('jobPage', () => engine.jobPage(id, limit, cursor)),
    jobCancel: (id) => guard('jobCancel', () => engine.jobCancel(id)),
    implantSets: (p) => guard('implantSets', () => engine.implantSets(p)),
    implantBonuses: (implants, p) => guard('implantBonuses', () => engine.implantBonuses(implants, p)),
  };
  return c;
}
