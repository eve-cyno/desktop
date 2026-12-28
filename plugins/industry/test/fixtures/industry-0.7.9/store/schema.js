// The stored shapes of the Industry plugin (spec sections 7, 8 and 18) and the Store's limits. Plan outputs are never stored: a
// revision keeps the engine input and the hashes that pin it, and the plan is recomputed from them.
/**
 * The stored schema. The validators are strict and a value that fails one is quarantined on open, so an older build would reset
 * a value that carries a field it does not know: every change to a stored shape or to what a validator accepts, an additive field
 * included, needs a bump here and a step in migrate.ts. Schema 1 shipped in 0.1.0. Schema 2 (2026-12-08) lets ESI fill a profile's
 * `rigTypeIds`, `services` and `label`; a 0.1.0 build refuses a schema-2 store untouched (schema_newer) instead of quarantining
 * the imported profiles. Schema 3 (IND-STEP0, 2026-12-20) adds `assume` on a revision and a draft, `Settings.defaults` and the v2
 * `priceBasis` (prices/basis.ts), and drops `Settings.splitRule`, which no build ever wrote (migrate.ts strips it); a 0.5.0 build
 * refuses a schema-3 store untouched instead of quarantining the settings or reading a v2 basis as hub sell. Schema 4 (IND-FIX1,
 * 2026-12-22) adds the optional `assume.spread`; a 0.7.0 build refuses a schema-4 store untouched instead of quarantining the
 * project's revisions. The next bump is 5.
 */
export const SCHEMA_VERSION = 4;
// The byte budget and its limits live in budget.ts; they are re-exported here for the modules that read the schema.
export { BUDGET_BASIS, FACTS_CHUNK_MAX, FULL_BYTES, MAX_VALUE_BYTES, WARN_BYTES, levelOf } from './budget.js';
export { ISK_DIGITS_MAX, formatIsk, parseIsk } from './isk.js';
/** Industry activities with their own tax line: manufacturing, TE and ME research, copying, invention, reactions. */
export const ACTIVITIES = ['1', '3', '4', '5', '8', '11'];
export const HUBS = ['jita', 'amarr', 'dodixie', 'rens', 'hek'];
/**
 * The fields an ESI read may fill; every other field is the user's or the SDE's. From an authenticated answer only ids and the
 * structure's name (as the label) are stored, never its state, fuel, timers or roles (owner 2026-12-08).
 */
export const ESI_FIELDS = ['structureId', 'structureTypeId', 'stationId', 'systemId', 'security', 'services', 'rigTypeIds', 'label'];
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
