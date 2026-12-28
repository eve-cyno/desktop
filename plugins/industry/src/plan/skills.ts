// The engine's one `PlanInput.skills` from the ESI skills of the characters ticked in Who.
//
// The best active level per skill over the characters: the times of a job without a pilot. The six named skills always
// get a field (0 when no character has them). `levels` holds the other skills that shorten a job, and only those: the
// TIME_SKILLS that a character has above level 0, lowest type id first. The shape is the engine's Skills (eve-cyno-data industry/rigs.go); implants are not sent.

/** One character's `/characters/{id}/skills` answer, as far as it is read here. `active_skill_level` is the level an alpha clone can use. */
export interface EsiSkills {
  readonly skills: readonly { readonly skill_id: number; readonly active_skill_level: number; readonly trained_skill_level?: number }[];
}

/** The engine's Skills (industry/rigs.go), without implants. */
export interface Skills {
  industry: number; advancedIndustry: number; reactions: number;
  science: number; research: number; metallurgy: number;
  levels?: Record<number, number>;
}

/** The skills the engine reads from its named fields, never from `levels` (SDE type ids, checked by test/slots.test.ts). */
export const NAMED_SKILLS = {
  industry: { typeId: 3380, name: 'Industry' },
  advancedIndustry: { typeId: 3388, name: 'Advanced Industry' },
  reactions: { typeId: 45746, name: 'Reactions' },
  science: { typeId: 3402, name: 'Science' },
  research: { typeId: 3403, name: 'Research' },
  metallurgy: { typeId: 3409, name: 'Metallurgy' },
} as const;
type Named = keyof typeof NAMED_SKILLS;

/**
 * The skills beyond the named ones that shorten a manufacturing job (attribute 1982, manufactureTimePerLevel), by type id: ship and component
 * construction, the science and encryption skills. The engine's Catalog does not list them. test/time-skills.test.ts compares the list
 * with every recipe of the real engine, so a data release that adds or drops one fails there.
 */
export const TIME_SKILLS: readonly number[] = [
  3395, 3396, 3397, 3398, 3400, 11433, 11441, 11442, 11443, 11444, 11445, 11446, 11447, 11448, 11449, 11450, 11451, 11452, 11453, 11454, 11455,
  11529, 52307, 77725, 81050, 81896,
];
/** The engine's maxSkillLevels: the most entries `levels` may hold. */
export const MAX_SKILL_LEVELS = 64;

const isLevel = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5;

/** Skill type id to active level for one character; rows that are not a positive skill id and a level 0..5 are left out. */
export function levelsOf(esi: EsiSkills): Map<number, number> {
  const out = new Map<number, number>();
  const rows: readonly unknown[] = Array.isArray(esi?.skills) ? esi.skills : [];
  for (const r of rows) {
    if (r === null || typeof r !== 'object') continue;
    const { skill_id: id, active_skill_level: lvl } = r as { skill_id?: unknown; active_skill_level?: unknown };
    if (!Number.isSafeInteger(id) || (id as number) < 1 || !isLevel(lvl)) continue;
    out.set(id as number, lvl);
  }
  return out;
}

/** The best level per skill over several characters' level maps. */
export function bestLevels(perChar: Iterable<ReadonlyMap<number, number>>): Map<number, number> {
  const best = new Map<number, number>();
  for (const m of perChar) for (const [id, lvl] of m) if (lvl > (best.get(id) ?? -1)) best.set(id, lvl);
  return best;
}

/** Whether every one of `perChar` runs a job in the same time: the named skills and TIME_SKILLS, each at one level. */
export function sameTimes(perChar: Iterable<Skills>): boolean {
  const keys = new Set([...perChar].map((s) => JSON.stringify([
    ...(Object.keys(NAMED_SKILLS) as Named[]).map((k) => s[k]), ...TIME_SKILLS.map((id) => s.levels?.[id] ?? 0),
  ])));
  return keys.size <= 1;
}

/** One Skills for the plan: the best active level per skill over `perChar` (character id to ESI skills). */
export function mergeSkills(perChar: ReadonlyMap<number, EsiSkills>): Skills {
  const best = bestLevels([...perChar.values()].map(levelsOf));
  const named = Object.fromEntries(Object.entries(NAMED_SKILLS).map(([k, s]) => [k, best.get(s.typeId) ?? 0])) as Record<Named, number>;
  const timeIds = TIME_SKILLS.filter((id) => (best.get(id) ?? 0) > 0);
  const skills: Skills = { ...named };
  if (timeIds.length > 0) skills.levels = Object.fromEntries(timeIds.map((id) => [id, best.get(id)!]));
  return skills;
}

/** The most `levels` one `snapshots.skills` entry may hold; the engine leaves a longer entry unchecked. */
export const MAX_CHARACTER_LEVELS = 1024;

/**
 * Every skill of one character, as `snapshots.skills` takes it: the check of who can run an item reads all of them, not only the ones that
 * shorten a job. A skill at level 0 is left out, which the engine reads the same.
 */
export function fullSkills(levels: ReadonlyMap<number, number>): Skills {
  const named = Object.fromEntries(Object.entries(NAMED_SKILLS).map(([k, s]) => [k, levels.get(s.typeId) ?? 0])) as Record<Named, number>;
  const namedIds = new Set<number>(Object.values(NAMED_SKILLS).map((s) => s.typeId));
  const others = [...levels].filter(([id, lvl]) => lvl > 0 && !namedIds.has(id)).sort(([a], [b]) => a - b).slice(0, MAX_CHARACTER_LEVELS);
  return others.length > 0 ? { ...named, levels: Object.fromEntries(others) } : { ...named };
}
