// The solver dialogs' logic: the request (the policy a dialog sends), the
// result as lines of text, and the warning lines. Pure: no DOM. Skills and results live in page memory only; nothing here stores them.
import type { EngineFit, Evaluation, FitSolveResult, FitSolveWarning, SkillLevel } from '../engine/types.js';
import { fallback, signedPercent, type Kind, type Policy } from './acceptance.js';
import { formatNumber, plural } from './format.js';
import { levelText } from './skillbadges.js';
import { t, type StringId } from './strings.js';

export type { Kind };
export const TOLERANCE_MIN = 90;
export const TOLERANCE_MAX = 100;
/** The engine caps train lines at 3; the page cuts again so a wrong engine cannot fill the list. */
export const MAX_TRAIN = 3;

/** What the dialog asks. Prefilled from the fallback every time; nothing is remembered. */
export interface Form { baseline: 'flown' | 'designed'; tolerance: number; allowT2toT1: boolean; allowRigChanges: boolean }

export function initialForm(kind: Kind): Form {
  const f = fallback(kind);
  return { baseline: f.baseline, tolerance: f.gates[0]?.atLeast ?? 98, allowT2toT1: f.allowT2toT1, allowRigChanges: f.allowRigChanges };
}

/** The tolerance field: whole percent from 90 to 100, else null (Find stays disabled). */
export function toleranceOf(text: string): number | null {
  const s = text.trim();
  if (!/^\d{2,3}$/.test(s)) return null;
  const n = Number(s);
  return n >= TOLERANCE_MIN && n <= TOLERANCE_MAX ? n : null;
}

/**
 * The policy a dialog sends: the dialog is the request, so `from` is 'request' and the dialog never sends 'fallback'. Only Fix gates on numbers. Fix and Downgrade send
 * `allowT2toT1: true` (the engine ignores it since 2026-11-09; their dialogs have no such option); Convert sends its box.
 */
export function policyOf(kind: Kind, form: Form): Policy {
  return {
    gates: kind === 'refit' ? [{ stat: 'dps', atLeast: form.tolerance }, { stat: 'ehp', atLeast: form.tolerance }] : [],
    baseline: form.baseline, allowT2toT1: kind === 'convert' ? form.allowT2toT1 : true, allowRigChanges: form.allowRigChanges, from: 'request',
  };
}

export const titleId = (kind: Kind): StringId => (kind === 'refit' ? 'fm.sv.title.fix' : kind === 'downgrade' ? 'fm.sv.title.downgrade' : 'fm.sv.title.convert');
export const baselineWord = (b: 'flown' | 'designed'): string => t(b === 'flown' ? 'fm.sv.base.flown' : 'fm.sv.base.designed');

/** Why the baseline does not fit, from the first hard violation of the evaluation; null when it fits. */
export function nofitHint(ev: Pick<Evaluation, 'violations'> | null): string | null {
  const hard = ev?.violations.filter((x) => x.severity === 'hard') ?? [];
  if (hard.length === 0) return null;
  const f = (n: number): string => formatNumber(Math.round(n * 10) / 10);
  // The first resource violation with figures names them, even behind another hard violation; "does not fit" alone is the last fallback.
  const v = hard.find((x) => (x.code === 'cpu' || x.code === 'pg') && x.use !== undefined);
  if (v?.use !== undefined) {
    return t('fm.sv.1.nofit', { what: t(v.code === 'cpu' ? 'fm.sv.1.what.cpu' : 'fm.sv.1.what.pg', { used: f(v.use.used), capacity: f(v.use.capacity) }) });
  }
  return t('fm.sv.1.nofit.bare');
}

// ---------------------------------------------------------------- warning lines

/** One line of the warning list: the mark (`!` for a warning, an arrow for a train line) and its text. The text may carry engine words: the view writes it as text only. */
export interface WarnLine { mark: '!' | '→'; text: string }

const isLevel = (n: unknown): n is SkillLevel => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 5;
const nonEmpty = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '';

/**
 * In the engine's order, one line per `officer` warning (the engine's sentence, verbatim) and one line per `capacitor` warning (its sentence verbatim) followed by
 * its train lines (at most 3: "Train {skill} to {level} to improve the capacitor."). A train line whose skill name is unknown is dropped, never shown with an id. Unknown codes
 * and entries without a sentence are skipped. `skillName` resolves a type id through itemInfo.
 */
export function warningLines(warnings: readonly FitSolveWarning[] | undefined | null, skillName: (typeId: number) => string | undefined): WarnLine[] {
  const out: WarnLine[] = [];
  for (const w of Array.isArray(warnings) ? warnings : []) {
    if (typeof w !== 'object' || w === null || !nonEmpty((w as { message?: unknown }).message)) continue;
    if (w.code === 'officer') out.push({ mark: '!', text: w.message });
    else if (w.code === 'capacitor') {
      out.push({ mark: '!', text: w.message });
      let shown = 0;
      for (const l of Array.isArray(w.train) ? w.train : []) {
        if (shown >= MAX_TRAIN) break;
        if (typeof l !== 'object' || l === null || !isLevel(l.level)) continue;
        const skill = skillName(l.skillTypeId);
        if (!nonEmpty(skill)) continue;
        out.push({ mark: '→', text: t('fm.sv.w.train', { skill, level: levelText(l.level) }) });
        shown++;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- the result

export interface ChangeLine { op: 'out' | 'in'; name: string; slot: string }
export interface ResultModel {
  variant: 'found' | 'none' | 'uncertain';
  /** Found. */
  summary: string | null;
  /** The paragraphs of the message box: the no-candidate lines, the lines of a found fit. */
  messages: string[];
  /** "Training time: not computed." */
  time: string | null;
  warnings: WarnLine[];
  changes: ChangeLine[];
  /** The rule came from the fallback. */
  sv14: string | null;
  /** The fit "Open draft" opens, and the closest fit "Open closest as draft" opens. */
  fit: EngineFit | null;
  closest: EngineFit | null;
}

/** Every type id a result names (changes, closest changes, train lines, the binding skill): one itemInfo call resolves them. */
export function typeIdsOf(r: FitSolveResult): number[] {
  const ids = new Set<number>();
  const add = (n: unknown): void => { if (typeof n === 'number') ids.add(n); };
  const fromChanges = (cs: FitSolveResult['changes'] | undefined): void => { for (const c of cs ?? []) { add(c.from); add(c.to); add(c.chargeFrom); add(c.chargeTo); } };
  fromChanges(r.changes);
  for (const c of r.closest ?? []) fromChanges(c.changes);
  for (const x of r.train ?? []) add(x.skillTypeId);
  add(r.binding?.skill?.typeId);
  for (const w of Array.isArray(r.warnings) ? r.warnings : []) if (w?.code === 'capacitor') for (const x of Array.isArray(w.train) ? w.train : []) add(x?.skillTypeId);
  return [...ids];
}

export interface ResultInput { kind: Kind; name: string; hullName: string; result: FitSolveResult; nameOf(typeId: number): string | undefined }

const pct = (cand: number, base: number): string => signedPercent(cand, base) ?? '–';
const num = (n: number): string => formatNumber(Math.round(n));

function changeLines(cs: FitSolveResult['changes'], nameOf: (id: number) => string): ChangeLine[] {
  const out: ChangeLine[] = [];
  for (const c of cs) {
    const slot = c.index === null || c.index === undefined ? String(c.group) : `${c.group} ${c.index + 1}`;
    if (c.from !== null && c.from !== undefined) out.push({ op: 'out', name: nameOf(c.from), slot });
    if (c.to !== null && c.to !== undefined) out.push({ op: 'in', name: nameOf(c.to), slot });
    if (c.chargeFrom !== undefined && c.chargeFrom !== c.chargeTo) {
      if (c.chargeFrom !== null) out.push({ op: 'out', name: nameOf(c.chargeFrom), slot });
      if (c.chargeTo !== null && c.chargeTo !== undefined) out.push({ op: 'in', name: nameOf(c.chargeTo), slot });
    }
  }
  return out;
}

// The reasons of a "fitting rule" binding, by the engine's violation code (FitViolation['code']): a binding with one of these codes is a hard rule the search could not satisfy.
const RULE_WHY: Readonly<Record<string, StringId>> = {
  hullRestriction: 'fm.sv.5.why.hullRestriction', rigSize: 'fm.sv.5.why.rigSize', groupLimit: 'fm.sv.5.why.groupLimit', subsystemMissing: 'fm.sv.5.why.subsystemMissing',
  subsystemDuplicate: 'fm.sv.5.why.subsystemDuplicate', alpha: 'fm.sv.5.why.alpha', unknownItem: 'fm.sv.5.why.unknownItem', notFittable: 'fm.sv.5.why.notFittable', charge: 'fm.sv.5.why.charge',
};
// One line per binding code. The wire codes are violation codes (cynod wireBinding); the report's own words (slot, hardpoint, drone_bay, drone_bandwidth) are accepted too.
const RULE_LINE: Readonly<Record<string, StringId>> = {
  pg: 'fm.sv.5.lim.pg', cpu: 'fm.sv.5.lim.cpu', calibration: 'fm.sv.5.lim.calibration', slots: 'fm.sv.5.lim.slot', slot: 'fm.sv.5.lim.slot',
  turrets: 'fm.sv.5.lim.hardpoint', launchers: 'fm.sv.5.lim.hardpoint', hardpoint: 'fm.sv.5.lim.hardpoint', droneBay: 'fm.sv.5.lim.droneBay', drone_bay: 'fm.sv.5.lim.droneBay',
  droneBandwidth: 'fm.sv.5.lim.droneBandwidth', drone_bandwidth: 'fm.sv.5.lim.droneBandwidth', subsystems: 'fm.sv.5.lim.subsystems',
};

/**
 * The "Limited by" line of a no_candidate's binding, or null when there is none to show. Every line begins "Limited by ". No line for no binding, for `none`, and
 * for `capacitor` (a worse capacitor is allowed; the engine no longer sends it). A skill binding needs a known skill name, a gate binding its stat and both figures; else
 * no line (never a type id). A code the plugin does not know falls to "Limited by a fitting rule." and never throws. `skillName` resolves a type id through itemInfo.
 */
export function limitedBy(b: FitSolveResult['binding'], skillName: (typeId: number) => string | undefined): string | null {
  if (typeof b !== 'object' || b === null) return null;
  const code = (b as { code?: unknown }).code;
  if (typeof code !== 'string' || code === 'none' || code === 'capacitor') return null;
  if (code === 'skill') {
    const id = (b.skill as { typeId?: unknown } | undefined)?.typeId;
    const skill = typeof id === 'number' ? skillName(id) : undefined;
    return nonEmpty(skill) ? t('fm.sv.5.lim.skill', { skill }) : null;
  }
  if (code === 'gate') {
    const f = (n: number): string => formatNumber(Math.round(n * 10) / 10);
    if ((b.stat !== 'dps' && b.stat !== 'ehp') || typeof b.reached !== 'number' || typeof b.atLeast !== 'number' || !Number.isFinite(b.reached) || !Number.isFinite(b.atLeast)) return null;
    return t('fm.sv.5.lim.gate', { stat: b.stat === 'dps' ? 'DPS' : 'EHP', reached: f(b.reached), atLeast: f(b.atLeast) });
  }
  const line = Object.hasOwn(RULE_LINE, code) ? RULE_LINE[code] : undefined;
  if (line !== undefined) return t(line);
  const why = Object.hasOwn(RULE_WHY, code) ? RULE_WHY[code] : undefined;
  return why !== undefined ? t('fm.sv.5.lim.other', { what: t(why) }) : t('fm.sv.5.lim.unknown');
}

/** A candidate's module set as a key (slot, charge, state and type of every module, in slot order), so two candidates that fit the same modules count once. */
function setKey(c: { fit?: { modules?: Array<{ group: string; index: number | null; typeId: number; chargeTypeId?: number; state?: string }> }; changes: unknown[] }): string {
  const m = c.fit?.modules;
  if (!Array.isArray(m)) return JSON.stringify(c.changes);
  return JSON.stringify([...m].map((x) => [x.group, x.index, x.typeId, x.chargeTypeId ?? null, x.state ?? null]).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)));
}
/** The result lists the closest candidates; the engine may send the same module set twice (the list would then name one fit twice). */
export function distinctCandidates<T extends { fit?: unknown; changes: unknown[] }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((c) => { const k = setKey(c as Parameters<typeof setKey>[0]); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** The fallback-rule line for a stored proposal: the line of a draft the solver made under the fallback rule of `kind`, without a result in hand. Only Fix gates on numbers. */
export function sv14Line(kind: Kind, baseline: 'flown' | 'designed'): string {
  const gate = fallback(kind).gates[0];
  return gate === undefined ? t('fm.sv.14.other') : t('fm.sv.14.fix', { tol: gate.atLeast, baseline: baselineWord(baseline) });
}

export function resultModel(i: ResultInput): ResultModel {
  const r = i.result;
  const nameOf = (id: number): string => i.nameOf(id) ?? `#${id}`;
  const used = r.baseline.used;
  const base = r.baseline[used];
  const word = baselineWord(used);
  const warnings = warningLines(r.warnings, i.nameOf);
  const sv14 = r.policy.from !== 'fallback' ? null
    : r.policy.gates.length > 0 ? t('fm.sv.14.fix', { tol: r.policy.gates[0]!.atLeast, baseline: word }) : t('fm.sv.14.other');
  const empty = { summary: null, messages: [] as string[], time: null, warnings, changes: [] as ChangeLine[], sv14, fit: null, closest: null };

  if (r.status === 'no_candidate') {
    const messages: string[] = [];
    const gated = r.policy.gates.length > 0;
    messages.push(gated ? t('fm.sv.5.gate', { tol: r.policy.gates[0]!.atLeast, baseline: word, name: i.name }) : t('fm.sv.5.valid', { name: i.name, hull: i.hullName }));
    const limit = limitedBy(r.binding, i.nameOf);
    if (limit !== null) messages.push(limit);
    // Two candidates that differ in modules but print the same line (same figures, same change count) are one line to the reader: list each printed line once.
    const shown = new Set<string>();
    const near: Array<NonNullable<typeof r.closest>[number]> = [];
    const parts: string[] = [];
    for (const c of distinctCandidates(r.closest ?? [])) {
      const line = t(plural(c.changes.length, { one: 'fm.sv.5.closest.one', other: 'fm.sv.5.closest.other' }) as 'fm.sv.5.closest.one',
        { d: pct(c.result.dps, base.dps), e: pct(c.result.ehp, base.ehp), k: c.changes.length });
      if (shown.has(line)) continue;
      shown.add(line); near.push(c); parts.push(line);
      if (near.length === 2) break;
    }
    if (near.length > 0) messages.push(t('fm.sv.5.closest', { closest: parts.join('; ') }));
    for (const x of (r.train ?? []).slice(0, MAX_TRAIN)) {
      const skill = i.nameOf(x.skillTypeId);
      if (skill !== undefined && isLevel(x.level)) messages.push(t('fm.sv.5.train', { skill, level: levelText(x.level) }));
    }
    return { ...empty, variant: 'none', messages, time: t('fm.sv.5.time'), closest: near[0]?.fit ?? null };
  }

  const changes = changeLines(r.changes, nameOf);
  if (r.status === 'uncertain') {
    const messages = (r.uncertain ?? []).map((u) => t('fm.sv.6', { effect: u.what }));
    return { ...empty, variant: 'uncertain', messages, changes, fit: r.fit ?? null };
  }
  const k = r.changes.length;
  const summary = r.result === undefined ? null : t(plural(k, { one: 'fm.sv.3.one', other: 'fm.sv.3.other' }) as 'fm.sv.3.one', {
    name: i.name, k, baseline: word, a: num(base.dps), b: num(r.result.dps), d: pct(r.result.dps, base.dps), x: num(base.ehp), y: num(r.result.ehp), e: pct(r.result.ehp, base.ehp),
  });
  return { ...empty, variant: 'found', summary, changes, fit: r.fit ?? null };
}
