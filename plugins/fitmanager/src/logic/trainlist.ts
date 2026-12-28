// The training list of missing skills, the same rule as the data module's `withPrereqs` (2026-11-14): each missing skill of the item first, then the unmet prerequisites of
// those skills (`requiredSkills(skill).all`, each at the level the game asks to start training), in that order; a skill listed twice keeps the higher level. `canUse` itself
// names only the item's own skills (the game does not re-check the prerequisites of a skill the pilot trained), so a list the user reads as "train these" goes through here.
import type { EngineClient, FitCanUse, FitSkillReq, Priority, SkillInput, SkillLevel } from '../engine/types.js';

export type MissingSkill = FitCanUse['missing'][number];

/** The pilot's level of a skill under a skill input, as the engine reads it: `levels` counts an unlisted skill 0 unless its base is `allV`. */
export function levelFn(input: SkillInput): (skillTypeId: number) => SkillLevel {
  if (input.kind === 'allV') return () => 5;
  if (input.kind === 'allZero') return () => 0;
  const listed = new Map<number, SkillLevel>(input.levels);
  const rest: SkillLevel = input.base === 'allV' ? 5 : 0;
  return (id) => listed.get(id) ?? rest;
}

/** Pure: `missing` (own skills, a skill twice keeps the higher need), then the unmet prerequisites of those skills from `reqs` (skill type id to its `all` list). */
export function withPrereqs(missing: readonly MissingSkill[], reqs: ReadonlyMap<number, FitSkillReq['all']>, level: (skillTypeId: number) => SkillLevel): MissingSkill[] {
  const out: MissingSkill[] = [];
  const at = new Map<number, number>();
  const add = (m: MissingSkill): void => {
    const i = at.get(m.typeId);
    if (i === undefined) { at.set(m.typeId, out.length); out.push({ ...m }); } else if (m.needs > out[i]!.needs) out[i] = { ...out[i]!, needs: m.needs };
  };
  for (const m of missing) add(m);
  for (const m of missing) {
    for (const [id, needs] of reqs.get(m.typeId) ?? []) if (level(id) < needs) add({ typeId: id, needs, has: level(id) });
  }
  return out;
}

/** The training list of `missing` for a pilot: one `requiredSkills` call (the client splits above 512 ids) and none when nothing is missing. Rejects when that call fails. */
export async function trainingList(engine: Pick<EngineClient, 'requiredSkills'>, input: SkillInput, missing: readonly MissingSkill[], p?: Priority): Promise<MissingSkill[]> {
  if (missing.length === 0) return [];
  const r = await engine.requiredSkills([...new Set(missing.map((m) => m.typeId))], p);
  return withPrereqs(missing, new Map(r.items.map((i) => [i.typeId, i.all])), levelFn(input));
}

/** `trainingListOrOwn` that also says whether the prerequisite lookup failed (`ownOnly`), so a caller that reports the list to someone else can mark it incomplete. */
export async function trainingListChecked(engine: Pick<EngineClient, 'requiredSkills'>, input: SkillInput, missing: readonly MissingSkill[], p?: Priority): Promise<{ list: MissingSkill[]; ownOnly: boolean }> {
  try { return { list: await trainingList(engine, input, missing, p), ownOnly: false }; } catch { return { list: withPrereqs(missing, new Map(), levelFn(input)), ownOnly: true }; }
}

/** `trainingList`, but a failing `requiredSkills` leaves the own missing skills (a skill listed twice at its higher level), so the screen still shows. */
export async function trainingListOrOwn(engine: Pick<EngineClient, 'requiredSkills'>, input: SkillInput, missing: readonly MissingSkill[], p?: Priority): Promise<MissingSkill[]> {
  return (await trainingListChecked(engine, input, missing, p)).list;
}
