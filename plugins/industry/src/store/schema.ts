// The stored shapes of the Industry plugin and the Store's limits. Plan outputs are never stored: a
// revision keeps the engine input and the hashes that pin it, and the plan is recomputed from them.

/**
 * The stored schema. The validators are strict and a value that fails one is quarantined on open, so an older build would reset
 * a value that carries a field it does not know: every change to a stored shape or to what a validator accepts, an additive field
 * included, needs a bump here and a step in migrate.ts. Schema 1 shipped in 0.1.0. Schema 2 (2026-12-08) lets ESI fill a profile's
 * `rigTypeIds`, `services` and `label`; a 0.1.0 build refuses a schema-2 store untouched (schema_newer) instead of quarantining
 * the imported profiles. Schema 3 (2026-12-20) adds `assume` on a revision and a draft, `Settings.defaults` and the v2
 * `priceBasis` (prices/basis.ts), and drops `Settings.splitRule`, which no build ever wrote (migrate.ts strips it); a 0.5.0 build
 * refuses a schema-3 store untouched instead of quarantining the settings or reading a v2 basis as hub sell. Schema 4 (
 * 2026-12-22) adds the optional `assume.spread`; a 0.7.0 build refuses a schema-4 store untouched instead of quarantining the
 * project's revisions. Schema 5 (the estimate mark, 2026-12-27) adds the optional `summary.costLacks`; a 0.7.9 build refuses a
 * schema-5 store untouched instead of quarantining the project index. The next bump is 6.
 */
export const SCHEMA_VERSION = 5;
// The byte budget and its limits live in budget.ts; they are re-exported here for the modules that read the schema.
export { BUDGET_BASIS, FACTS_CHUNK_MAX, FULL_BYTES, MAX_VALUE_BYTES, WARN_BYTES, levelOf } from './budget.js';
export type { Usage, UsageLevel } from './budget.js';

import type { IskString } from './isk.js';
import type { Stage } from '../plan/labels.js';
import type { SlotCount } from '../plan/slots.js';
export type { IskString } from './isk.js';
export { ISK_DIGITS_MAX, formatIsk, parseIsk } from './isk.js';

export type IsoTime = string;
export type Uuid = string;

export type Meta = {
  schema: number;
  createdAt: IsoTime;
  /**
   * usage().bytes when meta was last written. Meta is written on open when it changes (a fresh store, a schema bump, a reset),
   * and after a write or delete that moves the usage to another level (ok, warn, full) than this value reads as; never on every
   * put. A meta the host cannot write then stays pending and goes out before the next write. Informational: usage() always counts
   * the keys themselves.
   */
  quotaBytesSeen: number;
  lastReset?: { at: IsoTime; reason: string };
};

/** Industry activities with their own tax line: manufacturing, TE and ME research, copying, invention, reactions. */
export const ACTIVITIES = ['1', '3', '4', '5', '8', '11'] as const;
export type ActivityId = (typeof ACTIVITIES)[number];
export const HUBS = ['jita', 'amarr', 'dodixie', 'rens', 'hek'] as const;

/**
 * The user's own market, stored under its own key `market` (keys.ts MARKET_KEY), outside `settings`. The key needed no
 * SCHEMA_VERSION bump of its own: 0.1.0 leaves a key of no family alone, and the 1 -> 2 step (migrate.ts) keeps it as it is.
 * Since schema 2 a 0.1.0 build refuses the whole store (schema_newer) and writes nothing, so a downgrade no longer opens it.
 * `v` is checked strictly (only 1 passes), so a new kind or a `v: 2` needs a SCHEMA_VERSION bump like any other family change.
 * The ids and `name` come from ESI (the name for display only, validate.ts bounds it). A structure market is read with one character's token:
 * `characterId` is that character.
 */
export type MyMarket =
  | { v: 1; kind: 'hub'; hub: (typeof HUBS)[number] }
  | { v: 1; kind: 'station'; stationId: number; systemId: number; regionId: number; name: string }
  | { v: 1; kind: 'structure'; structureId: number; name: string; characterId: number };

export type Settings = {
  priceBasis?: 'depth' | 'estimate';
  /** typeId -> ISK in hundredths, as a decimal string (isk.ts). */
  ownPrices?: Record<string, IskString>;
  blacklist?: number[];
  /** Invention confidence, 0..10000. */
  inventionConfidence?: number;
  /** activity -> facility id. */
  defaultFacility?: Partial<Record<ActivityId, Uuid>>;
  assist?: boolean;
  priority?: Uuid[];
  /** The notification choices, one per event (job finished, step unblocked, stock short). */
  notifications?: { jobFinished?: boolean; stepUnblocked?: boolean; stockShort?: boolean };
  hub?: (typeof HUBS)[number];
  /** What a new project copies; every field optional, absent = not set. */
  defaults?: SettingsDefaults;
};

/** Character id (decimal string) -> the slots a project may use per kind; a kind left out is not limited. */
export type SlotLimits = Record<string, Partial<SlotCount>>;
export type SettingsDefaults = {
  /** The hub price side; absent = sell. */
  side?: 'sell' | 'buy';
  /** Hauling from the hub as the fixed-point integers of prices/basis.ts Haul; each value kept on its own while another is empty. */
  haul?: { rateH?: number; feeE4?: number; maxM3E4?: number; minRewardH?: number };
  slotLimits?: SlotLimits;
};

/**
 * A project's planning assumptions, on a revision and a wizard draft. Not engine input and not in `inputsHash`.
 * `fromSlots` is true while `slotLimits` is still the copied default; `invention` absent means the lowest level among the ticked pilots.
 */
export type Assume = {
  /** The longest job allowed, in seconds (1 h to 30 d). */
  longestJobS: number;
  slotLimits?: SlotLimits;
  fromSlots: boolean;
  /** The two science skills and the encryption skill for invention, 0..5 each; `fromSkills` true while taken from the pilots. */
  invention?: { science1: number; science2: number; encryption: number; fromSkills: boolean };
  /**
   * Schema 4: present when the plan put jobs on pilots by itself. `pilots` is the pool, and `own` the job ids whose
   * pin the user made or accepted. Every other job pin of the input is a placement of ours: a re-plan drops it and places again.
   */
  spread?: { pilots: number[]; own: string[] };
};

export type Security = 'high' | 'low' | 'null';
export type FieldSource = 'esi' | 'user' | 'sde';
/**
 * The fields an ESI read may fill; every other field is the user's or the SDE's. From an authenticated answer only ids and the
 * structure's name (as the label) are stored, never its state, fuel, timers or roles.
 */
export const ESI_FIELDS = ['structureId', 'structureTypeId', 'stationId', 'systemId', 'security', 'services', 'rigTypeIds', 'label'] as const;

/**
 * A facility profile: ids only. Names are looked up when shown; the only stored text is the label, which is the user's own text
 * or, with source 'esi', the corporation structure's name.
 */
export type FacilityProfile = {
  id: Uuid;
  label: string;
  kind: 'structure' | 'npc';
  structureTypeId?: number;
  structureId?: number;
  stationId?: number;
  systemId: number;
  security: Security;
  /** Fitted service module type ids (never their online state), typed by the user or read from ESI. */
  services?: number[];
  rigTypeIds: number[];
  taxE4?: number;
  activityTaxE4?: Partial<Record<ActivityId, number>>;
  /** The user's cost-index override per activity (for wormholes), times 10000 like the engine's Snapshots.Indices. */
  costIndexE4?: Partial<Record<ActivityId, number>>;
  sovUpgradeConfirmed?: boolean;
  exordium?: boolean;
  rigOverlap?: 'multiply' | 'sum' | 'strongest';
  source: Partial<Record<FacilityField, FieldSource>>;
  prefilledAt?: IsoTime;
};
export type FacilityField = Exclude<keyof FacilityProfile, 'id' | 'source' | 'prefilledAt'>;

export type ProjectStatus = 'active' | 'paused' | 'done' | 'archived';
export type ProjectEntry = {
  id: Uuid;
  name: string;
  status: ProjectStatus;
  priority: number;
  headRev: number;
  createdAt: IsoTime;
  /**
   * A cache of numbers derived from the plan, marked so nothing mistakes it for input. Costs are ISK in hundredths (isk.ts).
   * The project card fields are rebuilt from the head revision's input and one Plan call: `stages` counts jobs per
   * stage in stage order, empty stages left out (`done` is 0 until a Track run counts progress); a job whose node has no stage counts only in
   * `jobsTotal`. `qty` is kept only for a project of one target. `costLacks` marks `costTotal` as an estimate and is stored only beside it.
   */
  summary: {
    derived: true; asOf: IsoTime; progressPct?: number; finishAt?: IsoTime; finishAtLeast?: true; costSoFar?: IskString; costTotal?: IskString; costLacks?: CostLacks;
    stages?: StageCount[]; qty?: number; targetCount?: number; jobsTotal?: number;
  };
};
/**
 * What a stored total misses; at least one count, each 1 or more. `books`: items and reaction formulas in the total whose order book was not
 * read. `formulas`: reaction formulas without a price, left out of the total. Absent says nothing: a total stored before schema 5 has none either way.
 */
export type CostLacks = { books?: number; formulas?: number };
export type StageCount = { kind: Stage; done: number; total: number };

/**
 * The engine's PlanInput keys (eve-cyno-data industry engine 2.2.0, commit f94e7f3). `frozen` is an engine input key, but a stored
 * input never holds it: a revision keeps it in `basis.frozen`, and the validators refuse it in an input.
 */
export const PLAN_INPUT_KEYS = [
  'targets', 'defaultPolicy', 'pi', 'decisions', 'me', 'te', 'split', 'manufacturing', 'reactions', 'skills', 'invention',
  'research', 'alpha', 'facilities', 'assign', 'blueprints', 'splits', 'stockPlaces', 'reserve', 'assignmentUnit', 'assistPins',
  'priceBasis', 'rigOverlap', 'frozen',
] as const;
/** The engine's PlanResult keys, plus the names a plan goes by: none of them is ever stored. */
export const PLAN_OUTPUT_KEYS = [
  'engineVersion', 'sdeBuild', 'packSha256', 'rules', 'targets', 'nodes', 'jobs', 'buyList', 'surplus', 'haulList', 'totals',
  'warnings', 'suggestions', 'makespan', 'criticalPath', 'slotLoad', 'slotPeak', 'coveredJobs', 'result', 'plan', 'tree',
  'stockTaken', 'carried',
] as const;

/** One stock claim of a plan (engine StockClaim): units of a type the plan takes from a place, bounded by its demand. */
export type StockClaim = { typeId: number; place: number; quantity: number };
/** The levels of an owned original the plan used (engine FrozenLevels). */
export type FrozenLevels = { me: number; te: number };
/** One owned copy the plan used: the runs it takes from it and its levels (engine FrozenCopy). */
export type FrozenCopy = { runs: number; me: number; te: number };
/** What the plan used of one owned blueprint: the original or the copies, never both (engine FrozenOwned). */
export type FrozenOwned = { original?: FrozenLevels; copies?: FrozenCopy[] };
/**
 * The decisions a plan took that live skills and blueprints would otherwise re-derive (engine PlanFrozen): invention attempts
 * per `<typeId>:8` node, run caps per `<typeId>:1|11` node, and the whole ownership the plan read, keyed by blueprint type id. Every
 * map is kept, empty ones included: an empty `blueprints` means the plan owned nothing.
 */
export type PlanFrozen = { attempts: Record<string, number>; runCaps: Record<string, number[]>; blueprints: Record<string, FrozenOwned> };
/**
 * The frozen basis of a revision, copied verbatim from the PlanResult of a plan made with `frozen: {}`:
 * `claims` from `stockTaken`, `carried` (job id -> units of WIP the plan counted) and `frozen`. All three are always stored. Track
 * rebuilds the revision's job list from it as Plan(input + frozen, stock = claims, WIP = carried).
 */
export type Basis = { claims: StockClaim[]; carried: Record<string, number>; frozen: PlanFrozen };

export type Revision = {
  id: Uuid;
  rev: number;
  baseRev: number | null;
  /** Unix ms: the revision's own clock, unlike the ISO times of the index entry and the facts. */
  createdAt: number;
  /** The frozen basis: null in an early revision, which a re-baseline replaces; set in every later revision. Part of `inputsHash`. */
  basis: Basis | null;
  sdeBuild: string;
  engineVersion: string;
  /** Hex digest of the canonical input. */
  inputsHash: string;
  input: Record<string, unknown>;
  /**
   * The replanBase.facts of the Track this revision was re-planned on: the facts whose done work its stock
   * already counts. Sent to Track as revision.takenFacts; absent in a revision that was not planned on a replanBase. Not in `inputsHash`.
   */
  takenFacts?: string[];
  /**
   * Job key -> Unix ms, the creation time of the revision that introduced the key: the job's floor of the
   * engine's match rule 4, sent as revision.jobFloors. Absent in an older revision, whose jobs keep the project's floor.
   * At most 5000 keys. Not in `inputsHash`.
   */
  jobFloors?: Record<string, number>;
  /** The project's assumptions (schema 3), carried to every later revision. Not in `inputsHash`. */
  assume?: Assume;
};

export const FACT_KINDS = ['job_linked', 'job_unlinked', 'step_done_manual', 'step_skipped', 'delivered_seen', 'correction', 'blocked_choice'] as const;
export type FactKind = (typeof FACT_KINDS)[number];
/**
 * The user's answer to a blocked step on the Build view: buy the item instead, or a copy is now owned. Stored as a
 * `blocked_choice` fact for the log; the plugin keeps it out of the engine's facts, since the engine knows no such kind.
 */
export const BLOCKED_CHOICES = ['buy_instead', 'have_copy'] as const;
export type BlockedChoice = (typeof BLOCKED_CHOICES)[number];
export type Fact = {
  id: Uuid;
  at: IsoTime;
  kind: FactKind;
  jobKey?: string;
  nodeKey?: string;
  quantity?: number;
  esiJobId?: number;
  /** The fact a correction corrects (required for `correction`). */
  ref?: Uuid;
  note?: string;
  /** The plan step the fact is about: `buy:<typeId>` or `haul:<typeId>:<fromPlaceId>:<toPlaceId>`. */
  step?: string;
  /** The answer of a `blocked_choice` fact (required for it, refused on any other kind). */
  choice?: BlockedChoice;
};

export type PlanInputKey = (typeof PLAN_INPUT_KEYS)[number];
/**
 * The wizard's PlanInput so far: engine input keys only, and never `skills` (live, sent with each call). It passes the same derived
 * output scan as a revision input, so no stock row, job row, price or Plan output is ever kept in it.
 */
export type DraftInput = { [K in Exclude<PlanInputKey, 'skills'>]?: unknown };
/** The wizard's own choices that are not plan input: ids only, no names, no stock and no skills. */
export type DraftPicks = {
  /** Location ids ticked in the Stock step. */
  placeIds: number[];
  /** Character ids ticked in the Who step. */
  characterIds: number[];
  /** Where-step selector (`activity:<id>` or `group:<groupId>`, like PlanInput.assign) -> facility profile id. */
  groupProfiles: Record<string, Uuid>;
  /** The pasted list of a several-item project, kept as typed so Back to step 1 still resolves it (at most 20000 characters). */
  paste?: string;
  /** The paste format. */
  fmt?: 'multibuy' | 'eft';
};
/** The one wizard draft in progress, kept under `wizard:draft` and resumed on the next open. */
export type WizardDraft = {
  v: 1;
  step: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  savedAt: IsoTime;
  /** The project name typed so far; may be empty. */
  name: string;
  input: DraftInput;
  picks: DraftPicks;
  /**
   * The step order that wrote it. Absent: the order before 0.3.0 (Build or buy 4, Stock 5, Who 6). 2: Stock before Build or buy (0.3.0 to 0.6.x: Stock 4, Build or buy 5, Who 6).
   * 3: Who before Build or buy (Industry 0.7.0: Stock 4, Who 5, Build or buy 6).
   */
  ord?: 2 | 3;
  /** The draft's assumptions (schema 3). A new draft starts from the defaults (`Settings.defaults`), and creating the project copies them into its first revision. */
  assume?: Assume;
};
/** The stored draft: null (or an absent key) when no wizard is in progress, as an earlier version wrote it. */
export type Draft = null | WizardDraft;
