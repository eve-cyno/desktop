/** Plain-language text for the codes and ids the engine speaks; no code or id reaches the player. */
import { logDetail } from '../log.js';
import { counted } from '../plural.js';
/** A plain sentence for every code of the engine warning registry (2.6.0) (test/fixtures/engine/warnings.json, checked by wizard.test.ts and words.test.ts).
 *  The engine's own detail is written for its developers and never reaches the page; warningText says the case of a few codes in words of its own. A code
 *  not listed here reads as UNKNOWN_CHECK: no raw code reaches the page. */
export const LABELS: Record<string, string> = {
  blueprint_assumed: 'A Tech I original that is not in your blueprint list is assumed owned and costs nothing',
  blueprint_runs_short: 'Your blueprint copies have too few runs; the rest are planned on an assumed blueprint',
  cheapest_unstable: 'The cheapest choice for a step changed when the plan was refined; the first choice is kept',
  copy_recipe_missing: 'An inventor has no copy job (a relic, for example); each invention attempt uses one up',
  facility_place_unknown: 'The place of a facility is not known',
  fee_rule_unverified: 'The fees of copy, invention and research jobs are estimates: how the game works them out is not confirmed yet',
  implant_slot_conflict: 'Two implants use the same slot; only one counts',
  implant_unknown: 'An implant is not known and counts for nothing',
  input_not_used: 'A setting is accepted but not used yet',
  market_only: 'An item cannot be built from game data; buy it on the market',
  no_rig: 'No installed rig applies to this product',
  price_depth_short: 'The market has too few orders for the whole quantity; the rest is priced at the last order',
  price_top_of_book: 'No order depth is known; every unit is priced at the best price',
  product_pick_default: 'Several inventors can invent this blueprint and none was picked; the first one is used',
  product_type_unknown: 'A product is not known in game data',
  rig_disallowed_highsec: 'A rig does not work in high-security space and counts for nothing',
  rig_filter_excludes: 'An installed rig does not cover this product',
  rig_no_structure: 'A facility with no structure takes no rigs, so the rigs set for it count for nothing',
  rig_overlap: 'Several rigs of one kind apply; by default each one multiplies the result, and the rule is not yet confirmed in the game',
  rig_size_mismatch: 'A rig does not fit the size of its structure and counts for nothing',
  rig_unknown: 'A rig is not known in game data and counts for nothing',
  rig_unmodelled: 'The bonus of a rig is not modelled yet and counts for nothing',
  rule_unverified: 'Not yet confirmed in game',
  security_unknown: 'The security of a system is not known',
  slots_short: 'More jobs run at once than you have slots',
  sov_upgrade_unconfirmed: 'A supercapital build needs a sovereignty upgrade in the system that is not confirmed yet',
  structure_unknown: 'A structure is not known in game data',
  tax_capped: 'A facility tax is over the cap; the cap counts',
  thirty_day_unbounded: 'A job takes no time per run; no thirty-day limit applies',
  time_skills_unset: 'Some skills that speed this job have no level; their time bonus is left out',
  // Track
  basis_missing: 'This plan was saved before progress tracking; tracking starts from your current stock and linked jobs',
  claim_beyond_demand: 'More stock is set aside than the plan needs; the rest is not used',
  claims_not_ticked: 'Stock is set aside at a place the plan does not take stock from',
  drift_deferred: 'A plan item has changes that cannot be checked yet; they are shown once its jobs are settled',
  estimate_inputs: 'A running job outside the plan has no recipe in game data or no run count; its inputs are not estimated',
  fact_correction_taken: 'A correction names a progress entry that was already taken into the plan, so it changes nothing',
  fact_ignored: 'A progress entry does not match the plan and was left out',
  job_activity_unknown: 'A job in the game has an activity that is not known; it is not matched to the plan',
  job_runs_differ: 'A linked job runs a different number of times than planned; its inputs and outputs follow the game',
  linked_job_missing: 'A linked job is no longer listed by the game; it counts as running until you mark it delivered or skipped',
  replan_suggested: 'Your stock or jobs no longer match the plan; plan again',
  track_wip_ignored: 'Work in progress listed when the plan was made is not read; tracking uses the saved plan and the live jobs',
  // Assignment, snapshot skills and slots, pins and Assist
  assignment_invalid: 'A character assignment is not valid and was ignored',
  assignment_key_unknown: 'A character is assigned to an item or stage the plan does not have; that assignment was ignored',
  assignment_no_slots: 'A character has no slots for the jobs assigned to them; those jobs are not limited by slots',
  assignment_skills_missing: 'A character is below a skill level that a job needs',
  assist_budget_exhausted: 'The suggestion search ran out of steps; the remaining items went to the first character who can do them',
  assist_pin_delayed: 'With these suggestions a job with a start time starts later than its inputs and its start time',
  assist_pins_capped: 'More start pins were suggested than a plan can hold; the rest were left out',
  assist_pins_invalid: 'The job pins could not be read or break a limit; none of them were used',
  assist_req_skills_unavailable: 'Game data has no required skills, so the suggestions do not check who can do a job',
  pin_dependency_conflict: 'A pinned job starts when its inputs are ready, after its pinned start time',
  pin_duplicate: 'Two pins name the same target; only the first one counts',
  pin_overrides_assignment: 'A job pin names another character than the assignment; the pin wins',
  pin_skills_differ: 'Characters have different skills, so the times of an item follow its slowest character',
  pin_slot_conflict: 'A pinned job starts later than its inputs and its start time because its character\'s slots are full',
  pin_target_unknown: 'A pin names a job, item or stage the plan does not have; it was skipped',
  skills_invalid: 'A character\'s skills were read with levels that cannot be; their jobs are timed with the plan\'s own skills',
  skills_unknown: 'The skills of a character are not read; their jobs are timed with the plan\'s own skills',
  slots_busy_invalid: 'More busy slots are listed for a character than they have; the latest ones are used',
  slots_unknown: 'The slots of a character are not known; their jobs of one kind share one slot',
  // Engine 2.4.0: a buy line deeper than the order depth
  price_rest_used: 'My market has too few orders for the whole quantity; the rest is priced at the hub\'s sell orders',
  // Blocking: the plan is incomplete, so Review shows no cost; the first five keep the jobs and leave out a price or a fee
  price_missing: 'An item the plan buys has no market price at this price basis; the cost leaves it out',
  adjusted_price_missing: 'An input has no adjusted price from the game; the jobs that use it have no fee',
  index_missing: 'A system has no cost index for an activity; its jobs have no fee',
  fee_incomplete: 'A job fee cannot be worked out from game data; that job has no fee',
  invention_probability_zero: 'An invention has no chance of success; it never yields a blueprint',
  rig_factor_nonpositive: 'The rigs of one kind take a bonus to zero or below; the step they apply to is not planned',
  job_limit: 'A step would need more jobs than a plan can hold; it is not planned',
  int64_overflow: 'A number in the plan is too large to work with; what it belongs to is left out',
  demand_implausible: 'An item is needed in a quantity too large to be real; it is neither built nor bought',
  recipe_cycle: 'An item needs itself to be built in game data; it is not planned',
  research_invalid: 'A research request is not valid and is not planned',
  research_overflow: 'A research request runs past the highest level; it is not planned',
  confidence_unreachable: 'The invention confidence asked for cannot be reached; that invention is not planned',
  facility_activity_unsupported: 'A reaction is placed in a structure that is no refinery; it is not planned',
  supercap_requires_sotiyo: 'A titan or supercarrier needs a Sotiyo in null security space; it is not planned',
  capital_requires_35881: 'A capital ship needs a structure with a capital shipyard outside high security space; it is not planned',
  reaction_highsec: 'Reactions cannot run in high security space; the reaction is not planned',
  service_missing: 'A facility lacks the service module a job needs; that job is not planned',
};

/** The placement texts above for a group of several blocked nodes. The Sotiyo text is written in Review itself (it names the hull), so it has no entry here. */
export const LABELS_MANY: Record<string, string> = {
  facility_activity_unsupported: 'Reactions are placed in a structure that is no refinery; they are not planned',
  capital_requires_35881: 'Capital ships need a structure with a capital shipyard outside high security space; they are not planned',
  reaction_highsec: 'Reactions cannot run in high security space; they are not planned',
  service_missing: 'Facilities lack the service module these jobs need; they are not planned',
};

const readsLogged = new Set<string>();
/**
 * Why a read failed, in plain words, for the failure codes of the ESI client, the broker and this plugin's own readers; never the code. `who` is what was asked.
 * It carries no full stop: the caller puts it into its own sentence. The code itself goes to the console, once: a page draws the same failure many times.
 */
export function readFailure(code: string, who = 'ESI'): string {
  const seen = `${who}|${code}`;
  if (!readsLogged.has(seen)) { readsLogged.add(seen); logDetail(`a read failed (${who})`, code); }
  if (/^(?:http|esi)_40[13]$/.test(code) || code === 'not_permitted' || code === 'invalid_grant' || code === 'invalid_token') return `${who} did not allow it`;
  if (/^(?:http|esi)_404$/.test(code) || code === 'not_found') return `${who} does not know it`;
  if (/^(?:http|esi)_4(?:20|29)$/.test(code) || code === 'rate_limited' || code === 'esi_paused') return `${who} takes no more requests for now`;
  if (/^(?:http|esi)_5\d\d$/.test(code) || code === 'unavailable' || code === 'timeout' || code === 'esi_timeout') return `${who} is not answering now`;
  if (code === 'bad_body' || code === 'bad_table' || code === 'page_drift') return `${who} gave an answer Industry cannot read`;
  return 'the cause is not known';
}

/** What a blocked step waits for, in a player's words: the six reasons of the engine's track registry (eve-cyno-data industry/track.go). */
export const BLOCK_REASON: Record<string, string> = {
  producer_cancelled: 'A job this one needs was cancelled',
  producer_skipped: 'A job this one needs was skipped',
  node_blocked: 'A step this one needs is blocked',
  input_short: 'An input is short and nothing is left to cover it',
  reserved_elsewhere: 'The stock is set aside for a higher-priority project',
  no_blueprint: 'No blueprint is available for it',
};
const UNKNOWN_BLOCK = 'Needs a decision';
/** The text of a blocked step's reason: a known code reads as its sentence, an unknown code never reaches the page, any other text stays. */
export function blockReason(reason: string | null): string {
  if (reason === null) return UNKNOWN_BLOCK;
  const known = BLOCK_REASON[reason];
  if (known !== undefined) return known;
  return /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(reason) ? UNKNOWN_BLOCK : reason;
}

/** A recorded fact's kind in a player's words (the five engine kinds, the correction and the plugin's own blocked_choice). */
export const FACT_KIND: Record<string, string> = {
  job_linked: 'Job linked', job_unlinked: 'Job unlinked', step_done_manual: 'Step marked done', step_skipped: 'Step skipped',
  delivered_seen: 'Delivery seen', correction: 'Correction', blocked_choice: 'Choice on a blocked step',
};
/** The text of a fact kind; a kind not listed reads as a generic word, never as the code. */
export const factKind = (kind: string): string => FACT_KIND[kind] ?? 'Recorded fact';

/** The type id of a `typeId:activity[:n]` key, or null. */
export const keyType = (k: string): number | null => { const n = Number(k.split(':')[0]); return Number.isSafeInteger(n) && n > 0 ? n : null; };
/** The line of a fact a re-plan leaves out (Build and Prices pages): the item name (`tn`) when its key names a type, else a plain noun. */
export function factLine(f: { jobKey?: string; nodeKey?: string; step?: string }, tn: (typeId: number) => string): string {
  // never a raw key, step number or fact id
  const k = f.jobKey ?? f.nodeKey;
  const t = k === undefined ? null : keyType(k);
  if (t !== null) return `${tn(t)}, ${f.jobKey ? 'job' : 'step'}`;
  if (f.jobKey) return 'a job';
  return f.nodeKey !== undefined || f.step !== undefined ? 'a step' : 'a change';
}

/** The Longest job lines of Build or buy. */
export const overCapText = (n: number, cap: string, run: string): string => `${n} ${n === 1 ? 'job runs' : 'jobs run'} longer than ${cap}: one run takes ${run}.`;
/** Invention and copy jobs the Longest job setting never cuts (a blueprint job is one run of its own): said apart, so they do not read as a failed cut. */
export const uncutText = (n: number, cap: string, run: string): string => `${n} invention or copy ${n === 1 ? 'job takes' : 'jobs take'} longer than ${cap} (${run}); Longest job does not cut them.`;
export const capJobsText = (item: string, cap: string): string => `${item}: a ${cap} longest job would need more than 100,000 jobs. Choose a longer longest job.`;
/**
 * A cap refused because the plan would pass the 5,000 jobs a saved plan holds. With `n`, pass 1's estimate at the cap; without it,
 * the engine's answer was too large to take, so the count is not known.
 */
export const planJobsText = (cap: string, n?: number): string => (n === undefined
  ? `A ${cap} longest job would need more than 5,000 jobs. Choose a longer longest job.`
  : `A ${cap} longest job would need about ${counted(n, 'job', undefined, n.toLocaleString('en-US'))}; a plan holds at most 5,000. Choose a longer longest job.`);
