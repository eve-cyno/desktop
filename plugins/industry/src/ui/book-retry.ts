// The failed reads of the plan on screen, asked again by themselves while Build or buy or Review is open: order books at the hub and at Home, a
// structure Home, adjusted prices and cost indices. As the skill reads do (skill-share.ts), it asks one first and the others, a few at a time, only while they
// succeed, so with ESI down it costs one error a minute. The read that failed longest ago goes first, so one that never answers does not hold up the others.
import { FAILED_RETRY_MS } from '../prices/cache.js';
import { homeIsHub } from '../prices/basis.js';
import type { Timer } from '../prices/gateway.js';
import { homeSince, marketCellOf, marketRefOf } from './wizard-plan.js';
import type { FPlan } from './wizard-plan.js';
import type { Ctx } from './wizard-steps.js';

/** The reads asked at once, after the first one answered. */
const BATCH = 4;
/** One failed read. `at`: when it failed. `ask` settles with whether it was read; `lacks`: `plan` was made without it. */
interface Failed { readonly key: string; readonly at: number; ask(): Promise<boolean>; lacks(plan: FPlan): boolean }

export const unrefTimer: Timer = { set: (fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?(): void }).unref?.(); return h; }, clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

function failedReads(c: Ctx, plan: FPlan): Failed[] {
  const { prices, structures, fees } = c.deps;
  const out: Failed[] = [];
  const hubBad = (t: number): string | undefined => { const x = prices.cell?.(t); return x?.state === 'failed' && !x.pending ? x.error?.at : undefined; };
  if (prices.request !== undefined) for (const t of plan.typeIds) {
    const at = hubBad(t);
    if (at !== undefined) out.push({ key: `h${t}`, at: Date.parse(at), ask: async () => { await prices.request!([t]); return prices.cell?.(t)?.state === 'depth'; }, lacks: (p) => p.priced.get(t) !== 'depth' });
  }
  const basis = c.s.basis, home = basis?.home;
  const homeNew = (p: FPlan): boolean => homeSince(c, p).landed;
  if (basis !== null && home !== undefined && !homeIsHub(home, basis.hub)) {
    if (home.kind === 'structure') {
      // One read brings every type; a refusal (no access, not found) is no failure and waits for its own time.
      const bad = plan.typeIds.flatMap((t) => { const x = structures?.cell(home.structureId, t); return x?.state === 'failed' && !x.pending && x.error !== undefined ? [Math.max(Date.parse(x.error.at), Date.parse(x.retryAt ?? x.error.at) - FAILED_RETRY_MS)] : []; });
      if (bad.length > 0) out.push({ key: 's', at: Math.max(...bad), ask: async () => { await structures!.request(home.structureId, plan.typeIds); return plan.typeIds.some((t) => structures!.cell(home.structureId, t)?.state === 'ok'); }, lacks: homeNew });
    } else if (prices.requestMarket !== undefined && !(home.kind === 'hub' && home.hub === (c.deps.hub ?? 'jita'))) for (const t of plan.typeIds) {
      const x = marketCellOf(c, home, t);
      if (x?.error !== undefined && !x.pending) out.push({ key: `m${t}`, at: Date.parse(x.error.at), ask: async () => { await prices.requestMarket!(marketRefOf(home), [t]); return marketCellOf(c, home, t)?.error === undefined; }, lacks: homeNew });
    }
  }
  if (fees !== undefined) for (const f of plan.gaps?.failed ?? []) out.push({ key: f.read, at: f.at, ask: async () => (await fees[f.read]()).ok, lacks: (p) => (p.gaps?.failed ?? []).some((x) => x.read === f.read) });
  return out;
}

/**
 * `plan` is the one on screen. `landed` is called once a round when something the plan was made without was read. `watch` is called with every drawing:
 * a read that fails later brings a new drawing, so nothing listens here.
 */
export function bookRetry(c: Ctx, plan: () => FPlan | null, landed: () => void): { watch(): void; stop(): void } {
  const timer = c.deps.timer ?? unrefTimer;
  const now = (): number => c.deps.clock.now();
  /** When a read asked here failed again: a fee read's own time is that of the plan. */
  const again = new Map<string, number>();
  let handle: unknown = null, running = false, stopped = false, last = -Infinity;
  const list = (): Failed[] => {
    const p = plan();
    return p === null ? [] : failedReads(c, p).map((f) => ({ ...f, at: Math.max(f.at, again.get(f.key) ?? -Infinity) })).sort((a, b) => a.at - b.at);
  };
  const watch = (): void => {
    if (stopped || running || handle !== null) return;
    const first = list()[0];
    if (first === undefined) return;
    handle = timer.set(() => { handle = null; void round(); }, Math.max(0, Math.max(first.at, last) + FAILED_RETRY_MS - now()));
  };
  const round = async (): Promise<void> => {
    running = true;
    const got: Failed[] = [];
    try {
      const due = list().filter((f) => now() >= f.at + FAILED_RETRY_MS);
      for (let from = 0, n = 1; from < due.length && !stopped; from += n, n = BATCH) {
        const asked = due.slice(from, from + n);
        const ok = await Promise.all(asked.map((f) => f.ask().catch(() => false)));
        asked.forEach((f, i) => { if (ok[i]) { again.delete(f.key); got.push(f); } else again.set(f.key, now()); });
        if (ok.includes(false)) break;
      }
    } finally { running = false; last = now(); }
    if (stopped) return;
    const p = plan();
    if (p !== null && got.some((f) => f.lacks(p))) landed();
    watch();
  };
  return { watch, stop: () => { stopped = true; if (handle !== null) timer.clear(handle); handle = null; } };
}
