// The stored shapes of the Industry plugin (spec sections 7, 8 and 18) and the Store's limits. Plan outputs are never stored: a
// revision keeps the engine input and the hashes that pin it, and the plan is recomputed from them.
/**
 * The stored schema. The validators are strict and a value that fails one is quarantined on open, so an older build would reset
 * a value that carries a field it does not know: every change to a stored shape, an additive field included, needs a bump here
 * and a step in migrate.ts. Nothing has shipped at schema 1 yet, so shapes may still change at 1 until the first release.
 */
export const SCHEMA_VERSION = 1;
// The byte budget and its limits live in budget.ts; they are re-exported here for the modules that read the schema.
export { BUDGET_BASIS, FACTS_CHUNK_MAX, FULL_BYTES, MAX_VALUE_BYTES, WARN_BYTES, levelOf } from './budget.js';
export { ISK_DIGITS_MAX, formatIsk, parseIsk } from './isk.js';
/** Industry activities with their own tax line: manufacturing, TE and ME research, copying, invention, reactions. */
export const ACTIVITIES = ['1', '3', '4', '5', '8', '11'];
export const HUBS = ['jita', 'amarr', 'dodixie', 'rens', 'hek'];
/** The fields an ESI read may fill; every other field is the user's or the SDE's. */
export const ESI_FIELDS = ['structureId', 'structureTypeId', 'stationId', 'systemId', 'security', 'services'];
/**
 * The engine's PlanInput keys (eve-cyno-data industry engine 2.2.0, commit f94e7f3). `frozen` is an engine input key, but a stored
 * input never holds it: a revision keeps it in `basis.frozen` (C18), and the validators refuse it in an input.
 */
export const PLAN_INPUT_KEYS = [
    'targets', 'defaultPolicy', 'pi', 'decisions', 'me', 'te', 'split', 'manufacturing', 'reactions', 'skills', 'invention',
    'research', 'alpha', 'facilities', 'assign', 'blueprints', 'splits', 'stockPlaces', 'reserve', 'assignmentUnit', 'assistPins',
    'priceBasis', 'rigOverlap', 'frozen',
];
/** The engine's PlanResult keys, plus the names a plan goes by: none of them is ever stored. */
export const PLAN_OUTPUT_KEYS = [
    'engineVersion', 'sdeBuild', 'packSha256', 'rules', 'targets', 'nodes', 'jobs', 'buyList', 'surplus', 'haulList', 'totals',
    'warnings', 'suggestions', 'makespan', 'criticalPath', 'slotLoad', 'slotPeak', 'coveredJobs', 'result', 'plan', 'tree',
    'stockTaken', 'carried',
];
export const FACT_KINDS = ['job_linked', 'job_unlinked', 'step_done_manual', 'step_skipped', 'delivered_seen', 'correction', 'blocked_choice'];
/**
 * The user's answer to a blocked step on the Build view (IND-M7 T5.1): buy the item instead, or a copy is now owned. Stored as a
 * `blocked_choice` fact for the log; the plugin keeps it out of the engine's facts, since the engine knows no such kind.
 */
export const BLOCKED_CHOICES = ['buy_instead', 'have_copy'];
