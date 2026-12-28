// "Can fly" and "Cannot fly" with the missing-skills list: the badge and the list of one hull or module for the shown pilot, from the engine's
// `canUse` answer (and, for "Can fly: temporary", the requirement closure of `requiredSkills`). Pure: the count is in the list, never in the badge.
import type { Evaluation, FitCanUse, FitSkillReq, SkillInput, SkillLevel } from '../engine/types.js';
import { t, type StringId } from './strings.js';

export interface FlyBadge { tone: 'ok' | 'warn' | 'bad'; icon: string; text: string }
export interface MissingList { header: string; lines: string[]; note: string }
export interface FlyResult { kind: 'can' | 'cannot' | 'temporary'; badge: FlyBadge; list: MissingList | null }
export interface FlyOpts {
  /** The requirement of the type (`requiredSkills`): needed for "Can fly: temporary". Only `direct` counts: the game checks an item's own skills, not the prerequisites of a skill the pilot trained (data 102b8f3). */
  required?: FitSkillReq;
  /** The pilot's skill ids whose active level is above the trained one (an expert system). */
  temporary: readonly number[];
  nameOf(skillTypeId: number): string;
}

export const levelText = (level: SkillLevel): string => t(`fm.sk.7.lv.${level}` as StringId);

export function flyResult(use: FitCanUse, o: FlyOpts): FlyResult {
  if (!use.ok) {
    const n = use.missing.length;
    return {
      kind: 'cannot', badge: { tone: 'warn', icon: '!', text: t('fm.bd.cannotFly') },
      list: {
        header: t(n === 1 ? 'fm.sk.7.missing.one' : 'fm.sk.7.missing.other', { n }),
        lines: use.missing.map((m) => t('fm.sk.7.line', { skill: o.nameOf(m.typeId), needs: levelText(m.needs), has: levelText(m.has) })),
        note: t('fm.sk.7.note'),
      },
    };
  }
  const temp = new Set(o.temporary);
  if (o.required !== undefined && o.required.direct.some(([id]) => temp.has(id))) return { kind: 'temporary', badge: { tone: 'warn', icon: '!', text: t('fm.bd.canFlyTemp') }, list: null };
  return { kind: 'can', badge: { tone: 'ok', icon: '✓', text: t('fm.bd.canFly') }, list: null };
}

const BLOCKS = ['resources', 'dps', 'tank', 'capacitor', 'navigation', 'targeting', 'drones', 'range'] as const;
/**
 * Numbers under real skills (kind `levels`: a character, or a What if) are Estimated until the engine's reference numbers pass. The engine's own flags stay; every block gets the
 * reason once. All skills V and All skills 0 are unchanged. Returns the same object (the evaluation is the caller's own copy).
 */
export function withRealSkillFlag(ev: Evaluation, skills: SkillInput): Evaluation {
  if (skills.kind !== 'levels') return ev;
  const reason = t('fm.ed.10.real');
  for (const block of BLOCKS) if (!ev.flags.estimated.some((f) => f.block === block && f.reason === reason)) ev.flags.estimated.push({ block, reason });
  return ev;
}
