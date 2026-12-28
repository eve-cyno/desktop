// Track's live skills, read once and shared (boot.ts wires it as `live` of the session). One read asks every signed-in
// pilot at once; overlapping callers share that read. A read in which a pilot's skills FAILED (any error but the host's no-scope
// refusal, which esiSkillsReader answers as null) is handed to the callers that waited for it but not kept: the next caller reads again,
// so ESI failing in the first seconds does not leave Track planning without skills until a restart. No retry loop and no timer: the
// callers are the tracker's run (once per run, every TICK_MS and on a click) and the Invention Reset, each one user action or one tick,
// so a failing ESI is asked once per such call. Assist reads nothing: it takes its characters from its run (assistCharacters). The
// reads go through the plugin's one gateway, whose count of failed answers keeps them and the wizard's under the broker's 30 a minute (prices/gateway.ts).
// A null (no scope) is an answer and stays.
import type { EsiSkills } from '../plan/skills.js';
import { fullSkills, levelsOf, mergeSkills } from '../plan/skills.js';
import { slotTotals } from '../plan/slots.js';
import type { AssistCharacter } from '../plan/assist.js';
import type { RunnerLive } from './runner.js';

/** The characters Assist may propose: those whose skills the run's live read has, in the order of `list`. */
export const assistCharacters = (list: ReadonlyArray<{ readonly id: number; readonly name: string }>, live: Pick<RunnerLive, 'charSkills'>): AssistCharacter[] =>
  list.filter((c) => live.charSkills?.has(c.id) === true).map((c) => ({ characterId: c.id, member: c.name }));

export interface CharLiveDeps {
  /** The signed-in characters, in their order. */
  readonly list: ReadonlyArray<{ readonly id: number }>;
  readonly esi: { skills(characterId: number): Promise<EsiSkills | null> };
  /** The skills of a run with nothing read (ui/wizard-steps.ts ZERO_SKILLS). */
  readonly zero: () => RunnerLive['skills'];
}

/**
 * Track's live read: the best level per skill over the characters for PlanInput.skills, and per character its own skills and slot totals
 * (engine 2.2.0). None when there are no characters or none of their skills could be read.
 */
export function createCharLive(d: CharLiveDeps): () => Promise<RunnerLive> {
  const read = async (): Promise<{ out: RunnerLive; failed: boolean }> => {
    const { list } = d;
    if (list.length === 0) return { out: { skills: d.zero() }, failed: false };
    let failed = false;
    // All pilots at once; `per` is filled in the list's order, whatever order the answers land in.
    const got = await Promise.all(list.map((c) => d.esi.skills(c.id).catch(() => { failed = true; return null; })));
    const per = new Map<number, EsiSkills>();
    list.forEach((c, i) => { const sk = got[i]; if (sk !== null && sk !== undefined) per.set(c.id, sk); });
    const signedIn = list.map((c) => c.id), unread = failed ? { skillsFailed: true as const } : {};
    if (per.size === 0) return { out: { skills: d.zero(), signedIn, ...unread }, failed };
    const slots = new Map([...per].map(([id, r]) => [id, slotTotals(levelsOf(r))] as const));
    const levels = new Map([...per].map(([id, r]) => [id, levelsOf(r)] as const));
    // Every skill, not only those that time a job: the engine warns when a pilot lacks one that a job needs.
    const charSkills = new Map([...levels].map(([id, l]) => [id, fullSkills(l)] as const));
    return { out: { skills: mergeSkills(per), slots, charSkills, levels, signedIn, ...unread }, failed };
  };
  let held: Promise<RunnerLive> | null = null;
  return () => {
    if (held !== null) return held;
    const p: Promise<RunnerLive> = read().then(
      (r) => { if (r.failed && held === p) held = null; return r.out; },
      () => { if (held === p) held = null; return { skills: d.zero() }; },
    );
    held = p;
    return p;
  };
}
