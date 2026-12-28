// Violation lines: one text per engine violation, numbers through formatNumber. The codes hullRestriction, rigSize and skill; the soft suffix
// goes on any line the engine sends soft (resource violations under allV and allZero without implants, plugin-api 1.16.0), never on its own.
import type { EngineFit, Violation } from '../engine/types.js';
import { formatNumber, plural } from './format.js';
import type { SkillLevel } from '../engine/types.js';
import { levelText } from './skillbadges.js';
import { t } from './strings.js';
import { SUBSYSTEM_KINDS, extraText, missingText, subsystemKind, type SubsystemKind } from './subsystems.js';

export interface ViolationLine {
  code: Violation['code']; severity: 'hard' | 'soft'; text: string; resource: 'cpu' | 'pg' | 'calibration' | null;
  /** The skill of a `skill` line (the Missing skill list puts the hull's skills first). */
  skillTypeId?: number;
  /** The level a `skill` line needs: several items may need the same skill at different levels (missingSkillView keeps the highest). */
  skillNeeds?: number;
  /** A `subsystemMissing` line names the kind that is missing, a `subsystemDuplicate` line the kind that has a second module (derived on the client: the engine's violation has no slot name). */
  subsystem?: { kind: SubsystemKind; role: 'missing' | 'extra' };
}
export interface ViolationContext { fit: EngineFit; name(typeId: number): string | undefined; group?(typeId: number): string | undefined }

const cap = (s: string): string => (s === '' ? s : s[0]!.toUpperCase() + s.slice(1));

function textOf(v: Violation, ctx: ViolationContext): string | null {
  const used = v.use?.used ?? 0;
  const capacity = v.use?.capacity ?? 0;
  const nums = { used: formatNumber(used), capacity: formatNumber(capacity), over: formatNumber(used - capacity) };
  const typeId = v.subject?.typeId;
  const item = typeId === undefined ? '' : ctx.name(typeId) ?? `#${typeId}`;
  switch (v.code) {
    case 'cpu': return t('fm.vi.cpu', nums);
    case 'pg': return t('fm.vi.pg', nums);
    case 'calibration': return t('fm.vi.calibration', nums);
    case 'turrets': return t('fm.vi.turrets', nums);
    case 'launchers': return t('fm.vi.launchers', nums);
    case 'droneBandwidth': return t('fm.vi.droneBandwidth', nums);
    case 'droneBay': return t('fm.vi.droneBay', nums);
    case 'slots': return t('fm.vi.slots', { slot: cap(v.subject?.group ?? ''), used: nums.used, capacity: nums.capacity });
    case 'subsystemMissing': return t('fm.vi.subsystemMissing', {});
    case 'subsystemDuplicate': return t('fm.vi.subsystemDuplicate', { item });
    case 'groupLimit': return t('fm.vi.groupLimit', { max: nums.capacity, group: (typeId === undefined ? undefined : ctx.group?.(typeId)) ?? item });
    case 'alpha': return t('fm.vi.alpha', { item });
    case 'notFittable': return t('fm.vi.notFittable', { item });
    case 'unknownItem': return t('fm.vi.unknownItem', { name: item });
    case 'charge': {
      const m = ctx.fit.modules.find((x) => x.group === v.subject?.group && x.index === (v.subject?.index ?? null));
      const c = m?.chargeTypeId;
      return t('fm.vi.charge', { module: item, charge: c === undefined ? '' : ctx.name(c) ?? `#${c}` });
    }
    case 'hullRestriction': return typeId === undefined ? null : t('fm.vi.hullRestriction', { item, hull: ctx.name(ctx.fit.hullTypeId) ?? `#${ctx.fit.hullTypeId}` });
    case 'rigSize': return typeId === undefined ? null : t('fm.vi.rigSize', { item });
    case 'skill': {
      const s = v.skill;
      return s === undefined ? null : t('fm.vi.skill', { skill: ctx.name(s.typeId) ?? `#${s.typeId}`, level: levelText(s.needs as SkillLevel), has: levelText(s.has as SkillLevel) });
    }
    default: return null;
  }
}

/** The kinds nothing is fitted for: the four kinds minus those of the fitted subsystems; null when a fitted subsystem has no known kind (then only the generic line can be told). */
function missingKinds(ctx: ViolationContext): SubsystemKind[] | null {
  const fitted = new Set<SubsystemKind>();
  for (const m of ctx.fit.modules) {
    if (m.group !== 'subsystem') continue;
    const k = subsystemKind(ctx.group?.(m.typeId));
    if (k === null) return null;
    fitted.add(k);
  }
  const out = SUBSYSTEM_KINDS.filter((k) => !fitted.has(k));
  return out.length === 0 ? null : out;
}

export function violationLines(violations: Violation[], ctx: ViolationContext): ViolationLine[] {
  const out: ViolationLine[] = [];
  let missingSeen = false;      // the engine sends one subsystem_missing per empty slot; the first one lists every missing kind, so the others add nothing
  for (const v of violations) {
    if (v.code === 'subsystemMissing') { if (missingSeen) continue; missingSeen = true; }
    if (v.code === 'subsystemMissing' || v.code === 'subsystemDuplicate') {
      const kinds = v.code === 'subsystemMissing' ? missingKinds(ctx) : v.subject === undefined ? null : [subsystemKind(ctx.group?.(v.subject.typeId))].filter((k): k is SubsystemKind => k !== null);
      if (kinds !== null && kinds.length > 0) {
        const role = v.code === 'subsystemMissing' ? 'missing' : 'extra';
        for (const kind of kinds) out.push({ code: v.code, severity: v.severity, text: (role === 'missing' ? missingText(kind) : extraText(kind)) + (v.severity === 'soft' ? t('fm.vi.soft') : ''), resource: null, subsystem: { kind, role } });
        continue;
      }
    }
    const text = textOf(v, ctx);
    if (text === null) continue;
    out.push({ code: v.code, severity: v.severity, text: v.severity === 'soft' ? text + t('fm.vi.soft') : text,
      resource: v.code === 'cpu' || v.code === 'pg' || v.code === 'calibration' ? v.code : null,
      ...(v.code === 'skill' && v.skill !== undefined ? { skillTypeId: v.skill.typeId, skillNeeds: v.skill.needs } : {}) });
  }
  return out;
}

/** The rail lists at most 8 Missing skill lines. The hull's skills come first, then the engine's order; the rest is a count with Show all. */
export const MISSING_SHOWN = 8;
export interface MissingView { lines: ViolationLine[]; more: number; moreText: string | null }
export function missingSkillView(allLines: ViolationLine[], o: { hullSkills: ReadonlySet<number>; expanded: boolean }): MissingView {
  // One line per skill: the engine reports a skill once per item that needs it, so the same skill may come at II and at V. The highest level wins, at the
  // place of the first line; the count is then the number of skills, the same one the Fly as strip counts: the editor adds the unmet prerequisites as further skill lines (the training list), the engine names only each item's own skills.
  const at0 = new Map<number, number>();
  const lines: ViolationLine[] = [];
  for (const l of allLines) {
    const id = l.code === 'skill' ? l.skillTypeId : undefined;
    const first = id === undefined ? undefined : at0.get(id);
    if (id === undefined || first === undefined) { if (id !== undefined) at0.set(id, lines.length); lines.push(l); continue; }
    if ((l.skillNeeds ?? 0) > (lines[first]!.skillNeeds ?? 0)) lines[first] = l;
  }
  const isSkill = (l: ViolationLine): boolean => l.code === 'skill' && l.skillTypeId !== undefined;
  const skills = lines.filter(isSkill);
  const ordered = [...skills.filter((l) => o.hullSkills.has(l.skillTypeId!)), ...skills.filter((l) => !o.hullSkills.has(l.skillTypeId!))];
  const keep = o.expanded ? ordered : ordered.slice(0, MISSING_SHOWN);
  const more = ordered.length - keep.length;
  let at = 0;                                                  // the other lines keep their places; the skill lines are filled in the new order
  const out = lines.flatMap((l) => (isSkill(l) ? (at < keep.length ? [keep[at++]!] : []) : [l]));
  return { lines: out, more, moreText: more === 0 ? null : t(plural(more, { one: 'fm.ed.8.more.one', other: 'fm.ed.8.more.other' }) as 'fm.ed.8.more.one', { k: formatNumber(more) }) };
}

/** The validity header: "Cannot fly" when the only violations are missing skills, "Does not fit" for any slot or resource violation. */
export function railHeader(violations: readonly Violation[]): string {
  return violations.length > 0 && violations.every((v) => v.code === 'skill') ? t('fm.ed.8.header.skills') : t('fm.ed.8.header');
}
