// The Assist call (engine 2.2.0 industry/assist.go at the f94e7f3 pin).
//
// - The call: AssistInput {input, snapshots, characters}. The input is the plan input as the Plan call sends it (run.ts buildPlanCall:
//   the live skills, no carried keys); the snapshots always carry each character's own skills, since Assist reads them for every
//   character. A tracked project passes the engine's re-plan base (replan.ts onEngineBase: its stock, stockPlaces and WIP) and
//   `frozen: {}`, as the re-plan's Plan call does, so Assist's finish is that plan's makespan and accepting every proposal plans to the
//   answer's finishAll. A what-if (the Wizard) sends no `frozen`.
// - The cap: at most ASSIST_MAX_CHARACTERS go, the engine's own bound; the measurement in packages/industry-wasm/README.md
//   (Assist) keeps a 200-character call under a fifth of the call timeout and under 5% of the params limit. The characters are
//   ordered by free slots in the pools the plan needs (totals minus running jobs), most first, then by id; the cut ones are counted.
// - The words: every reason code and Assist warning has a sentence; a raw code is never shown. `skillIds` become skill names
//   (skill-names.ts; one with no name there is counted, its number never shown), `seconds` a duration.
// - The rebase: a pin's startAfter counts from the plan's start, so a call at a later `now` than the revision's createdAt moves
//   it back by the whole seconds elapsed; at 0 the field is dropped.
// - A call is made only when the user turned Assist on (Settings.assist === true).
import { buildPlanCall } from './run.js';
import type { PlanInput } from './input.js';
import { buildSnapshots, withBasis, withSlotLimits } from './snapshots.js';
import type { Live, Snapshots } from './snapshots.js';
import { SKILL_NAMES } from './skill-names.js';
import { poolOfActivity } from './slots.js';
import type { BusyLists, Pool } from './slots.js';
import type { Settings, SlotLimits } from '../store/schema.js';

/** The engine's bound on AssistInput.characters, and the plugin's cap (measured, see the package README). */
export const ASSIST_MAX_CHARACTERS = 200;
/** The source label of every Assist answer the plugin shows. */
export const ASSIST_SOURCE = 'Industry: assist';
/** The source chip of an AI Chat flip, and of the engine proposals of an assist run AI Chat asked for (board plugin-industry-jobs.html). */
export const AI_SOURCE = 'AI Chat';
export const AI_ASSIST_SOURCE = 'AI Chat: assist';
/** The label beside slack: the Track answer counts a busy slot from the time it frees, and a job with no character or unknown slots as having a free one (engine 2.5.0). */
export const SLACK_NOTE = 'slack counts busy slots';
/** The note when the cap left `n` pooled characters out of the Assist call. */
export const leftOutText = (n: number): string =>
  `${n} character${n === 1 ? '' : 's'} left out. Only ${ASSIST_MAX_CHARACTERS} of ${ASSIST_MAX_CHARACTERS + n} pooled characters are compared: those with the most free slots in the pools this plan needs come first.`;

export interface AssistCharacter { characterId: number; member: string }
export interface AssistPin { target: string; characterId: number; startAfter?: number }
export interface AssistReason { code: string; skillIds?: number[]; seconds?: number }
export interface AssistWarning { code: string; typeId?: number; node?: string; jobId?: string; detail?: string }
export interface AssistProposal { kind: 'assign' | 'pin'; pin: AssistPin; member: string; finishChange: number; reasons: AssistReason[] }
export interface AssistUnplaced { target: string; characterId?: number; reasons: AssistReason[] }
export interface AssistResult {
  engineVersion?: string; packSha256?: string;
  finish: number; finishAll: number; finishSingle: number; singleCharacterId?: number; finishChange: number;
  proposals: AssistProposal[]; unplaced: AssistUnplaced[]; warnings: AssistWarning[];
}
export interface AssistClient { assist(params: Record<string, unknown>): Promise<unknown> }

/** The twelve reason codes of the engine's fixed list (3.6). */
export const REASON_CODES = [
  'earliest_finish', 'only_candidate', 'single_character', 'budget_exhausted', 'free_slots', 'has_skills', 'skills_unknown',
  'slots_unknown', 'shortens_node', 'critical_path', 'no_skill', 'no_pool',
] as const;

/** The name of a character id; undefined when unknown. The skills name themselves (skill-names.ts). */
export interface AssistNames { character?(id: number): string | undefined }

/** Whether the user turned Assist on; no Assist call is made otherwise. */
export const assistEnabled = (settings: Pick<Settings, 'assist'>): boolean => settings.assist === true;

/** A duration in words: "45 s", "12 min", "2 h", "5 h 20 min", "1 d 9 h". */
export function duration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) { const h = Math.floor(min / 60), r = min % 60; return r === 0 ? `${h} h` : `${h} h ${r} min`; }
  const h = Math.round(s / 3600), d = Math.floor(h / 24), r = h % 24;
  return r === 0 ? `${d} d` : `${d} d ${r} h`;
}

/** "<lead>: Industry, Science."; the skills without a name are counted ("Industry and 1 more"), and with none named the sentence is `bare`. */
function skillText(ids: readonly number[] = [], lead: string, bare: string): string {
  const named = ids.flatMap((id) => SKILL_NAMES.get(id) ?? []);
  if (named.length === 0) return bare;
  return `${lead}: ${named.join(', ')}${named.length < ids.length ? ` and ${ids.length - named.length} more` : ''}.`;
}

/** The sentence of one reason; an unknown code gets a general sentence, never the code. */
export function reasonText(r: AssistReason): string {
  const s = r.seconds ?? 0;
  switch (r.code) {
    case 'earliest_finish': return s > 0 ? `Finishes ${duration(s)} sooner than with the next-best character.` : 'Finishes no later than with the next-best character.';
    case 'only_candidate': return 'The only character who can do this step.';
    case 'single_character': return 'Part of the fastest plan that keeps the work on one character.';
    case 'budget_exhausted': return 'Chosen without a full comparison: the plan is too large to compare everyone, so this is the first character who can do it.';
    case 'free_slots': return s > 0 ? `Waits ${duration(s)} for a free slot.` : 'Has a free slot when the step can start.';
    case 'has_skills': return skillText(r.skillIds, 'Has the required skills', 'Has the required skills.');
    case 'skills_unknown': return 'This character\'s skills are not known, so they count as met.';
    case 'slots_unknown': return 'This character\'s slots are not known, so one slot is assumed.';
    case 'shortens_node': return `This character's skills make the step ${duration(s)} shorter.`;
    case 'critical_path': return 'On the critical path: pinning keeps this job on its character.';
    case 'no_skill': return skillText(r.skillIds, 'Missing skills', 'Does not have the skills this step needs.');
    case 'no_pool': return 'No character with the skills has a slot for this kind of job.';
    default: return 'A reason this version of Industry cannot describe.';
  }
}

/** The sentence of one Assist warning; an unknown code gets a general sentence, never the code. */
export function warningText(w: Pick<AssistWarning, 'code' | 'detail'>): string {
  switch (w.code) {
    case 'assist_pins_capped': {
      const n = /: (\d+)$/.exec(w.detail ?? '')?.[1];
      return `${n === undefined ? 'Some' : n} pin proposals were left out: a plan holds at most 10000 pins.`;
    }
    case 'assist_budget_exhausted': return 'The plan is large, so some steps went to the first capable character without a full comparison.';
    case 'assist_req_skills_unavailable': return 'The game data names no required skills, so every character counts as having them.';
    case 'assist_pin_delayed': return 'This pinned job starts later than its inputs allow: its character has no free slot sooner.';
    default: return 'Assist has a note that this version of Industry cannot describe.';
  }
}

/** Each startAfter moved back by the whole seconds from `fromMs` to `toMs`, never below 0; at 0 the field is dropped. */
export function rebasePins(pins: readonly AssistPin[] | undefined, fromMs: number, toMs: number): AssistPin[] {
  const d = Math.max(0, Math.floor((toMs - fromMs) / 1000));
  return (pins ?? []).map((p) => {
    const { startAfter, ...rest } = p;
    const s = startAfter === undefined ? 0 : Math.max(0, startAfter - d);
    return s > 0 ? { ...rest, startAfter: s } : rest;
  });
}

/** The pools of a Plan answer's jobs, in a fixed order. */
export function poolsOfPlan(plan: unknown): Pool[] {
  const jobs = (plan as { jobs?: unknown } | null)?.jobs;
  const have = new Set<Pool>();
  for (const j of Array.isArray(jobs) ? jobs : []) {
    const a = (j as { activity?: unknown } | null)?.activity;
    const p = typeof a === 'number' ? poolOfActivity(a) : null;
    if (p !== null) have.add(p);
  }
  return (['manufacturing', 'science', 'reactions'] as const).filter((p) => have.has(p));
}

export interface AssistCallOpts {
  /** The snapshots to send instead of the live ones (a tracked project's re-plan base); each character's skills are added. */
  snapshots?: Snapshots;
  /**
   * Send `frozen: {}` with the input, as a re-plan's Plan call does (planOnBase): a tracked project's Assist plans
   * the input the re-plan plans, so its finish is that plan's makespan. A what-if (the Wizard) leaves it out.
   */
  frozen?: boolean;
  /** The pools the plan needs, for the character order; all three when not given. */
  pools?: readonly Pool[];
  /** The draft's or head revision's slot limits: each pilot's slots are capped before the character order and Assist's own snapshots. */
  slotLimits?: SlotLimits;
  /** Each pilot's busy entries of the project's own running jobs (Track), kept when the limits trim busy slots (withSlotLimits). */
  ownBusy?: ReadonlyMap<number, BusyLists>;
}
export interface AssistCall { params: Record<string, unknown>; leftOut: number; notes: string[] }

/** The Assist params of an input on the live sources, with at most ASSIST_MAX_CHARACTERS characters and the count left out. */
export function assistCall(input: PlanInput, rawLive: Live, characters: readonly AssistCharacter[], o: AssistCallOpts = {}): AssistCall {
  // The limits cap the slots once, here: Assist's own snapshots and the character order both read the capped live. Given snapshots go as given.
  const live = withSlotLimits(rawLive, o.slotLimits, o.ownBusy);
  const { params: call, notes } = buildPlanCall(input, live, o.frozen === true ? { frozen: true } : {});
  delete call.snapshots;
  const snaps: Record<string, unknown> = { ...structuredClone(o.snapshots ?? buildSnapshots(withBasis(live, input))) };
  const own = buildSnapshots({ now: live.now, skills: live.skills, ...(live.charSkills === undefined ? {} : { charSkills: live.charSkills }) }).skills;
  if (snaps.skills === undefined && own !== undefined) snaps.skills = own;

  const pools = o.pools ?? ['manufacturing', 'science', 'reactions'];
  const free = (c: number): number => {
    const s = live.slots?.get(c);
    if (s === undefined) return 0;
    const b = live.busy?.get(c);
    // A slot that frees at 0 (a ready job, or an active one past its end) is free now.
    return pools.reduce((n, p) => n + Math.max(0, s[p] - (b?.[p]?.filter((at) => at > 0).length ?? 0)), 0);
  };
  const seen = new Set<number>();
  const unique = characters.filter((c) => (seen.has(c.characterId) ? false : (seen.add(c.characterId), true)));
  const ordered = unique.map((c) => ({ c, f: free(c.characterId) })).sort((a, b) => b.f - a.f || a.c.characterId - b.c.characterId);
  const sent = ordered.slice(0, ASSIST_MAX_CHARACTERS).map(({ c }) => ({ characterId: c.characterId, member: c.member }));

  const params: Record<string, unknown> = { input: call, characters: sent };
  if (Object.keys(snaps).length > 0) params.snapshots = snaps;
  return { params, leftOut: unique.length - sent.length, notes };
}

export interface AssistViewProposal {
  pin: AssistPin; kind: 'assign' | 'pin'; member: string;
  /** The proposal's finishChange (seconds; below 0 is sooner than the next-best character). */
  effect: number;
  reasons: string[];
  /** The reason codes, parallel to `reasons` (the pane writes them as data-code). */
  codes: string[];
  /** The warnings about this proposal's job or node (assist_pin_delayed), kept with it. */
  warnings: string[];
}
export interface AssistView {
  finish: number; finishAll: number; finishSingle: number; single?: number;
  proposals: AssistViewProposal[];
  unplaced: Array<{ target: string; character?: string; reasons: string[]; codes: string[] }>;
  /**
   * The warnings not kept with a proposal, and the delayed job-id pins kept with their node's proposal; `jobId` and `node` place a
   * delayed input pin beside its job (pin-warn).
   */
  warnings: Array<{ code: string; text: string; jobId?: string; node?: string }>;
  /** How many pooled characters the cap left out. */
  leftOut: number;
  source: typeof ASSIST_SOURCE;
  slackNote: typeof SLACK_NOTE;
}

/** The Assist answer as the panes read it: sentences only, the delayed-pin warnings kept with their proposals. */
export function toView(r: AssistResult, o: { leftOut?: number; names?: AssistNames } = {}): AssistView {
  const names = o.names ?? {};
  const placed = new Set<AssistWarning>();
  const proposals = r.proposals.map((p) => {
    const mine = r.warnings.filter((w) => w.code === 'assist_pin_delayed' && (w.jobId === p.pin.target || w.node === p.pin.target));
    // A warning whose job id is not this proposal's target (a job-id pin under a node proposal) stays listed too: pin-warn finds it there.
    for (const w of mine) if (w.jobId === undefined || w.jobId === p.pin.target) placed.add(w);
    return {
      pin: { target: p.pin.target, characterId: p.pin.characterId, ...(p.pin.startAfter === undefined ? {} : { startAfter: p.pin.startAfter }) }, kind: p.kind, member: p.member, effect: p.finishChange,
      reasons: p.reasons.map((x) => reasonText(x)), codes: p.reasons.map((x) => x.code), warnings: mine.map(warningText),
    };
  });
  const unplaced = r.unplaced.map((u) => {
    const who = u.characterId === undefined || u.characterId === 0 ? undefined : names.character?.(u.characterId) ?? `character ${u.characterId}`;
    return { target: u.target, ...(who === undefined ? {} : { character: who }), reasons: u.reasons.map((x) => reasonText(x)), codes: u.reasons.map((x) => x.code) };
  });
  const warnings = r.warnings.filter((w) => !placed.has(w)).map((w) => ({
    code: w.code, text: warningText(w), ...(w.jobId === undefined ? {} : { jobId: w.jobId }), ...(w.node === undefined ? {} : { node: w.node }),
  }));
  return {
    finish: r.finish, finishAll: r.finishAll, finishSingle: r.finishSingle,
    ...(r.singleCharacterId === undefined || r.singleCharacterId === 0 ? {} : { single: r.singleCharacterId }),
    proposals, unplaced, warnings, leftOut: o.leftOut ?? 0, source: ASSIST_SOURCE, slackNote: SLACK_NOTE,
  };
}
