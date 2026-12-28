// Batch conversion, the setup side: the target hulls (picked, or every hull the character can fly, by class), the time
// estimate from info(), the request a job is started with and the progress line. Pure: no DOM, no store. Skills and per-pair results live in page memory only.
import type { EngineClient, EngineFit, FitJobSpec, FitJobStatus, FitSolvePolicy, FitSolveWarning } from '../engine/types.js';
import type { SourceRef } from './model.js';
import { formatNumber, plural } from './format.js';
import { policyOf, type Form } from './solver.js';
import { t } from './strings.js';

/** The engine's limits as the plugin may rely on them when `info()` does not say (30 minutes; the host: 5,000 pairs a job). */
export const DEFAULT_MAX_JOB_MS = 30 * 60_000;
export const MAX_PAIRS = 5000;
/** The host caps a spec's `ref` at 128 bytes; a longer fit id cannot be a ref. */
export const MAX_REF_BYTES = 128;

/** `slots`: the hull's high, mid, low and rig slots together, from the engine's row; absent when the engine does not say. */
export interface HullRef { typeId: number; name: string; hullClass: string; race?: string; slots?: number }
/** The fits a batch converts: `ref` is the library id of the fit (the engine's name for it in the job; 1 to 128 bytes, once per spec). */
export interface BatchFit {
  ref: string; fit: EngineFit; name: string; description?: string;
  /** Where the fit comes from, for the draft's link back; null (or absent) for an in-game fit, whose link is the owned `origins` table's. */
  origin?: { ref: SourceRef; hash: string } | null;
}
export interface BatchSource { label: string; fits: BatchFit[] }
type Info = Awaited<ReturnType<EngineClient['info']>>;

/** All hulls of the engine's list, a page at a time. A failed page ends the list (then the setup has fewer classes, never a wrong one). */
export async function loadHulls(engine: Pick<EngineClient, 'searchItems'>): Promise<HullRef[]> {
  const out = new Map<number, HullRef>();
  let cursor: string | undefined;
  for (let guard = 0; guard < 100; guard++) {
    const page = await engine.searchItems({ category: 'ship', limit: 200, ...(cursor !== undefined ? { cursor } : {}) });
    for (const i of page.items) out.set(i.typeId, { typeId: i.typeId, name: i.name, hullClass: i.group, ...(typeof i.race === 'string' && i.race !== '' ? { race: i.race } : {}), ...(typeof i.hullSlots === 'number' ? { slots: i.hullSlots } : {}) });
    if (page.cursor === undefined) break;
    cursor = page.cursor;
  }
  return [...out.values()];
}

/** The hulls any hull list offers (the New fit picker, the Convert lists and the batch dialog use this one filter): a hull with no high, mid, low or rig slot at all (a capsule) is left out; one whose slot count is not known stays. */
export const pickableHulls = (hulls: readonly HullRef[]): HullRef[] => hulls.filter((h) => h.slots === undefined || h.slots > 0);

/** The hulls a character can fly (`canUse` says ok for the hull), sorted by class then name. Skills go to the engine and nowhere else. */
export async function flyableHulls(engine: Pick<EngineClient, 'canUse'>, skills: Parameters<EngineClient['canUse']>[0], hulls: readonly HullRef[]): Promise<HullRef[]> {
  if (hulls.length === 0) return [];
  const got = await engine.canUse(skills, hulls.map((h) => h.typeId), 'now');
  const ok = new Set(got.items.filter((i) => i.ok).map((i) => i.typeId));
  return hulls.filter((h) => ok.has(h.typeId)).sort((a, b) => a.hullClass.localeCompare(b.hullClass) || a.name.localeCompare(b.name));
}

/** The classes of the flyable hulls, in order, each with its hulls. */
export function byClass(hulls: readonly HullRef[]): Array<{ hullClass: string; hulls: HullRef[] }> {
  const m = new Map<string, HullRef[]>();
  for (const h of hulls) m.set(h.hullClass, [...(m.get(h.hullClass) ?? []), h]);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([hullClass, list]) => ({ hullClass, hulls: list }));
}

/** The hulls of the chosen classes (13.3: "every hull {name} can fly", filtered by class). */
export function targetsOf(flyable: readonly HullRef[], classes: ReadonlySet<string>): HullRef[] {
  return flyable.filter((h) => classes.has(h.hullClass));
}

/** Pairs x evaluations per solve x time per evaluation / workers (13.3), in ms; null when the engine did not report all three figures. */
export function estimateMs(pairs: number, info: Pick<Info, 'evalMs' | 'workers' | 'evaluationsPerSolve'> | null): number | null {
  const evals = info?.evaluationsPerSolve?.convert;
  if (info === null || evals === undefined || info.evalMs === undefined || info.workers === undefined || info.workers < 1) return null;
  if (![evals, info.evalMs].every((n) => Number.isFinite(n) && n >= 0)) return null;
  return Math.ceil((pairs * evals * info.evalMs) / info.workers);
}

/** "4 min", "6 h": whole minutes below an hour (at least 1), then whole hours. */
export function durationText(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return min < 60 ? t('fm.sv.time.min', { n: min }) : t('fm.sv.time.h', { n: Math.round(min / 60) });
}

export const limitOf = (info: Pick<Info, 'maxJobMs'> | null): number => info?.maxJobMs ?? DEFAULT_MAX_JOB_MS;

export interface SetupModel {
  pairs: number;
  /** The estimate is over the limit (or the pairs over the host's cap). Start stays disabled. */
  tooLong: boolean;
  /** The estimate line (the too-long one when `tooLong`). */
  text: string;
  canStart: boolean;
}

type CountedId = 'fm.sv.7.fit' | 'fm.sv.7.pair' | 'fm.sv.7.hull';
/** "1 fit", "40 fits": the count with its noun, numbers with thousands separators. */
export const counted = (n: number, id: CountedId): string => t(plural(n, { one: `${id}.one`, other: `${id}.other` }) as 'fm.sv.7.fit.one', { n: formatNumber(n) });

/** The estimate (normal or too long) for `fits` x `hulls` under the engine's figures. */
export function setupModel(i: { name: string; fits: number; hulls: number; info: Pick<Info, 'evalMs' | 'workers' | 'evaluationsPerSolve' | 'maxJobMs'> | null }): SetupModel {
  const pairs = i.fits * i.hulls;
  const ms = estimateMs(pairs, i.info);
  const max = limitOf(i.info);
  // Over the limit only when the engine gave the figures for an estimate; without them the host decides at jobStart (`too_large`). More than MAX_PAIRS pairs counts as over.
  const tooLong = ms !== null && (ms > max || pairs > MAX_PAIRS);
  if (tooLong) return { pairs, tooLong, canStart: false, text: t('fm.sv.12', { time: durationText(ms), max: durationText(max) }) };
  const head = { name: i.name, f: counted(i.fits, 'fm.sv.7.fit'), h: counted(i.hulls, 'fm.sv.7.hull'), p: counted(pairs, 'fm.sv.7.pair') };
  return { pairs, tooLong, canStart: pairs > 0, text: ms === null ? t('fm.sv.7.notime', head) : t('fm.sv.7', { ...head, time: durationText(ms) }) };
}

/** The form of the Convert dialog: the baseline of the report and the two options. Convert gates nothing, so the policy has no tolerance. */
export type BatchForm = Pick<Form, 'baseline' | 'allowT2toT1' | 'allowRigChanges'> & { gates?: FitSolvePolicy['gates']; from?: FitSolvePolicy['from'] };
/** A dialog sends the form (no gates, a request). A service call may carry the whole rule: its gates and `from` are kept, so a batch with no rule says so. */
export function batchPolicy(f: BatchForm): FitSolvePolicy {
  const p = policyOf('convert', { baseline: f.baseline, allowT2toT1: f.allowT2toT1, allowRigChanges: f.allowRigChanges, tolerance: 100 });
  return { ...p, gates: f.gates ?? p.gates, from: f.from ?? p.from };
}

/** The job spec: fits outer, hulls inner (the engine's pair order). Refs are the fits' library ids, checked for the host's rule (1 to 128 bytes, once). */
export function jobSpec(i: { fits: readonly BatchFit[]; hulls: readonly number[]; skills: FitJobSpec['skills']; policy: FitSolvePolicy }): FitJobSpec {
  const seen = new Set<string>();
  const fits: FitJobSpec['fits'] = [];
  for (const f of i.fits) {
    if (seen.has(f.ref) || f.ref === '' || new TextEncoder().encode(f.ref).length > MAX_REF_BYTES) continue;
    seen.add(f.ref);
    fits.push({ ref: f.ref, fit: structuredClone(f.fit) });
  }
  return { kind: 'convert', fits, hulls: [...i.hulls], skills: i.skills, policy: i.policy };
}

/** "Converting… {done} of {p}. {ok} found, {nc} without a fit." `found` counts the drafts the job makes (ok and ok_with_downgrades). */
export function progressText(s: Pick<FitJobStatus, 'done' | 'total' | 'counts'>): string {
  return t('fm.sv.8', { done: s.done, p: s.total, ok: s.counts.ok + s.counts.ok_with_downgrades, nc: s.counts.no_candidate });
}

/** The progress meter as a whole percent, 0 to 100. */
export const progressPct = (s: Pick<FitJobStatus, 'done' | 'total'>): number => (s.total <= 0 ? 0 : Math.max(0, Math.min(100, Math.floor((s.done * 100) / s.total))));

/** The flags of a report row. Officer first (the order of the board); a flag shows only where the row has a line to go with it. */
export function warningFlags(warnings: readonly FitSolveWarning[] | undefined | null): Array<'officer' | 'capacitor'> {
  const has = (code: string): boolean => (Array.isArray(warnings) ? warnings : []).some((w) => typeof w === 'object' && w !== null && w.code === code && typeof w.message === 'string' && w.message.trim() !== '');
  return [...(has('officer') ? ['officer' as const] : []), ...(has('capacitor') ? ['capacitor' as const] : [])];
}
