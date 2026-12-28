// The engine contract as the plugin sees it: the types of the host's `fit` namespace, re-exported, plus the plugin's own. The EngineClient seam is the only way the rest of the plugin talks to an engine.
import type {
  EngineFit, FitCanUse, FitEngineMeta, FitEsiFitting, FitEvaluateOptions, FitEvaluation, FitImplantBonusItem, FitImplantSet, FitImplantSetFactor, FitImplantTarget, FitImplantTotal, FitItemInfo, FitItemRow, FitJobResult, FitJobSpec, FitJobStatus, FitModuleState, FitParsed,
  FitSkillReq, FitSlotGroup, FitSolveOptions, FitSolvePolicy, FitSolveResult, FitStatBlock, FitStats, FitUse, FitViolation, SkillInput, SkillLevel,
} from '@eve-cyno/plugin-api';

// The engine contract is the host's `fit` namespace (plugin-api 1.16): its types are re-exported here under the names the plugin uses.
export type { FitImplantSet, FitImplantSetMember, FitImplantBonus, FitImplantBonusItem, FitImplantTotal, FitImplantTarget, FitImplantSetFactor } from '@eve-cyno/plugin-api';
/** The answer of `implantBonuses` (1.21.0) without the engine meta. */
export interface ImplantBonusesResult { items: FitImplantBonusItem[]; totals: FitImplantTotal[]; sets: FitImplantSetFactor[]; unknown: number[]; ignored: number[] }
export type { EngineFit, SkillInput, SkillLevel, FitStats, FitEvaluateOptions, FitSkillReq, FitCanUse, FitSolvePolicy, FitSolveOptions, FitSolveResult, FitJobSpec, FitJobStatus, FitJobResult };
export type { FitSolveWarning, FitSolveChange, FitSolveNumbers, FitJobState, FitDamagePatternId, FitDamageWeights } from '@eve-cyno/plugin-api';
/** The parameters of one solve (the namespace's `solve`). */
export interface SolveParams { kind: 'refit' | 'downgrade' | 'convert'; fit: EngineFit; skills: SkillInput; policy: FitSolvePolicy; target?: { hullTypeId: number }; options?: FitSolveOptions }
export type SlotGroup = FitSlotGroup;
export type ModuleState = FitModuleState;
export type StatBlock = FitStatBlock;
export type Use = FitUse;
export type Violation = FitViolation;
export type Evaluation = FitEvaluation;
export type ParsedFit = FitParsed;
/** A searchItems row. `race` is the SDE race name of a ship (Amarr, Caldari, Gallente, Minmatar); the engine leaves it out for other items and for hulls flown on no racial skill. */
/** `hullSlots` (a ship's high, mid, low and rig slots together) is the engine's own extra on a hull row, like `race`; absent on other items and on an engine that does not send it. */
export type ItemRow = FitItemRow & { race?: string; hullSlots?: number };
export type ItemInfo = FitItemInfo;
export type EsiFitting = FitEsiFitting & { fitting_id: number };   // the plugin always knows the ESI fitting id (0 when it asks for a hash)

export type EngineState = 'absent' | 'starting' | 'ready' | 'stopped';   // no engine | starting | ready | stopped
export interface EngineMeta { version: string; sdeVersion: string; hashVersion: number; demo: boolean }   // demo: the fake (dev builds only)
export interface EngineError { code: 'absent' | 'bad_params' | 'unavailable' | 'timeout' | 'rate_limited' | 'too_large' | 'not_found'; message: string }
export type Priority = 'now' | 'idle';

export interface EngineClient {
  state(): EngineState;  onState(fn: (s: EngineState) => void): () => void;  meta(): EngineMeta | null;
  onMetaChange(fn: (meta: EngineMeta, previous: EngineMeta) => void): () => void;   // a new sdeVersion or hashVersion: cached badges drop, stored hashes are redone
  info(): Promise<{ version: string; sdeVersion: string; hashVersion: number; state: 'ready' | 'starting'; engine: FitEngineMeta;
    /** 1.16.0 solver figures; all four are absent when the engine does not report them. */
    evalMs?: number; workers?: number; evaluationsPerSolve?: { refit: number; downgrade: number; convert: number }; maxJobMs?: number }>;
  parse(text: string): Promise<{ fits: ParsedFit[] }>;                                  // <= 1 MiB, one or many fits
  render(fit: EngineFit, name: string): Promise<string>;                                // format 'eft'
  hash(fit: EngineFit, p?: Priority): Promise<{ hash: string; hashVersion: number; designKey: string }>;   // designKey (1.15.0): toEsi -> fromEsi -> hash (HashESI), in this one call
  // `p` ('idle') marks bulk work (rehash, ESI swap-in, import): the pacing in limitEngine leaves the token headroom to interactive calls and queues it behind them
  /** `options.train` (1.16.0, kind `levels`): adds `train` lines to the resource violations a higher skill level lifts. */
  validate(fit: EngineFit, skills: SkillInput, p?: Priority, options?: { train?: boolean }): Promise<{ resources: Evaluation['resources']; violations: Violation[]; skillsIgnored: number; engine: Evaluation['engine'] }>;
  evaluate(fit: EngineFit, skills: SkillInput, options?: FitEvaluateOptions, p?: Priority): Promise<Evaluation>;
  // 1.16.0. Skills and implants are the caller's page memory: they go to the engine in the call and are never kept by the client.
  /** At most 512 ids a call at the host; the client splits and merges. */
  requiredSkills(typeIds: number[], p?: Priority): Promise<{ items: FitSkillReq[]; unknown: number[] }>;
  canUse(skills: SkillInput, typeIds: number[], p?: Priority): Promise<{ items: FitCanUse[]; unknown: number[]; skillsIgnored: number }>;
  /** Under 30 s. Every result carries `warnings` (empty when there is none). */
  solve(p: SolveParams, pr?: Priority): Promise<FitSolveResult>;
  /** One job per plugin at a time: a second is `rate_limited` (never retried by the limiter); more than 5,000 pairs or an estimate over `maxJobMs` is `too_large`. */
  jobStart(spec: FitJobSpec): Promise<{ jobId: string; pairs: number; estimateMs: number }>;
  jobStatus(jobId: string): Promise<FitJobStatus>;
  /** `limit` 0 to 50; `cursor` always comes back. A page leaves the engine only when the next call names its cursor (`limit: 0` with the last cursor acknowledges the last page). */
  jobPage(jobId: string, limit: number, cursor?: string): Promise<{ results: FitJobResult[]; cursor: string }>;
  jobCancel(jobId: string): Promise<FitJobStatus>;
  searchItems(q: { query?: string; category?: string; slot?: SlotGroup; metaGroups?: number[]; fitsHull?: number; implantSlot?: number; subsystemSlot?: 'core' | 'defensive' | 'offensive' | 'propulsion'; limit: number; cursor?: string }): Promise<{ items: ItemRow[]; cursor?: string }>;   // implantSlot (1.20.0): 1 to 10; subsystemSlot (1.20.0): attribute 1366, implies slot 'subsystem'
  itemInfo(typeIds: number[]): Promise<Map<number, ItemInfo>>;                          // split into calls of at most 512 ids
  /** 1.20.0: the SDE's implant sets (56 set-grade entries), sorted by family, then grade high, mid, low. Rejects with `unavailable` on a host older than 1.20.0 (the namespace has no such method). */
  implantSets(p?: Priority): Promise<{ sets: FitImplantSet[] }>;
  /**
   * 1.21.0: what 1 to 10 implants give, resolved together (set bonuses applied). A list of 0 or more than 10 ids, or an id that is no positive int32, rejects with `bad_params`.
   * `items`: one row per implant the engine knows, in request order. `unknown`: ids the SDE does not know or that are no implant. `ignored`: a second implant of an already used slot,
   * or a repeated id of an implant the engine cannot model. Rejects with `unavailable` on a host older than 1.21.0 (the namespace has no such method).
   */
  implantBonuses(implants: number[], p?: Priority): Promise<ImplantBonusesResult>;
  fromEsi(fitting: EsiFitting, p?: Priority): Promise<{ fit: EngineFit; name: string; description: string; unmapped: Array<{ typeId: number; flag: string }>;
    hash: string; hashVersion: number; designKey: string }>;   // the hashes of the returned fit (1.15.0)
  toEsi(fit: EngineFit, name: string, description: string): Promise<{ body: unknown; dropped: Array<{ typeId: number; reason: string }>; truncated: { name: boolean; description: boolean } }>;
}
