// The `assets.industry` service 1.1.0 (an additive minor version): the blueprints and the industry jobs of the counted
// characters. Industry reads it to plan and track builds; nothing else does (service/accept.ts).
//
// Every method runs the shared check order of service/common.ts; the sharing setting is `shareIndustry` (only the boolean true is on; absent, which the
// host answers for a stored value it could not check, or any other value is off). The sync_state kind is the method's own: `blueprints` for blueprints, `jobs` for jobs. Beyond the shared refusals:
//   - params the schema should have refused (the handler never trusts the broker) -> bad_params  `params do not match the method`
//   - an answer above ANSWER_MAX_BYTES                                             -> unavailable `answer too large; ask for fewer types, characters or a later sinceMs`
// No message holds a digit. The log gets exactly one line per call: `assets.industry.<method> ok` or `assets.industry.<method> <code>`.
//
// Characters counted: C of service/common.ts countedCharacters over the method's kind, then ∩ params.characterIds. `asOf` is the oldest `last_ok_at`
// over C of that kind, null when none has one; for blueprints, a character answered from the asset fallback adds the last_ok_at of its `assets` rows (the
// snapshot those rows come from). Corporation rows, when answered, add their snapshots: `corp_jobs` for jobs; `corp_blueprints` and the `corp_assets`
// snapshot that places them for blueprints.
//
// Corporation rows: only when `holders` holds 'corp', `shareCorp` is the boolean true, and the corporation is in the
// scope of service/corp-scope.ts over C (kind `corp_blueprints` or `corp_jobs`). Such a row has `holder: 'corp'` and `ownerKey: 'corp-<id>'`. A corporation
// blueprint's place is the root of the corporation asset row it is or sits in (`corp_assets`); without one it is dropped. For blueprints a corporation is in
// scope only with both snapshots (`corp_blueprints` and `corp_assets`): without any such corporation the marker is 'none'. An answer whose `holders` hold
// 'corp' carries the `corp` marker ('shared', 'sharing-off', 'none'); one without carries none. Character rows come first.
//
// blueprints: one row per stored blueprint item. `kind` is copy iff ESI's quantity is -2; `quantity` is 1 for a singleton, n for a packaged stack;
// `runs` is null for an original. A character whose blueprints scope is missing and who has no blueprint row gets the fallback from its asset
// rows of blueprint types, with ME, TE and runs null; without the blueprint type list (no item data, or it fails) there is no fallback and no error.
// `itemKey` is `b<n>`, the row's ordinal in the answer's order (holder, owner, type, place, then the stored item id, which never leaves the service).
// jobs: ordered by holder, owner and job id. `installedByCountedCharacter` is whether the installer is in C. `installerId` (1.1.0) is that installer's
// character id, on a corporation row only and only when the installer is in C: an id outside the counted characters never leaves the service. `placeId` is station_id ?? facility_id. `successfulRuns` only for invention (activity 8),
// `completedAt` only when stored. Never cost or probability. `sinceMs` serves stored history: active jobs always, the others when they ended at or after it.
//
// Never in an answer: an item id, a character name, a cost, a probability.
// Never answered either: a row whose owner gives no ownerKey (corp-scope.ts ownerKeyOf) or a job whose status is not 1-20 of [a-z_]: the host refuses
// `pattern` in a contributed schema, so the service keeps those shapes itself.
import type { ServicesPort, SqlValue } from '../ports.js';
import {
  industryBlueprintFallbackQuery, industryBlueprintsQuery, industryCorpBlueprintsQuery, industryCorpJobsQuery, industryJobsQuery,
} from '../store/queries-industry.js';
import { corpGateFor, corpPart, corpScopeFor, olderOf, ownerKeyOf, pairsJson, type CorpMarker } from './corp-scope.js';
import { SERVICE_MESSAGES, countedCharacters, readSynced, refusal, serviceKernel, type Checked, type Handler, type ServiceDeps, type Synced } from './common.js';

/** The interface id in plugin.json `contributes.services`. */
export const INDUSTRY_IFACE = 'assets.industry';
/** The methods of INDUSTRY_IFACE, in the order `register` hands them to the host. */
export const INDUSTRY_METHODS = ['blueprints', 'jobs'] as const;
export type IndustryMethod = typeof INDUSTRY_METHODS[number];

/** The fixed texts of every refusal. None holds a digit. */
export const INDUSTRY_MESSAGES = {
  ...SERVICE_MESSAGES,
  badParams: 'params do not match the method',
  tooLarge: 'answer too large; ask for fewer types, characters or a later sinceMs',
} as const;

export type Holder = 'char' | 'corp';

/** One blueprint item (or packaged stack of originals). */
export interface BlueprintRow {
  readonly typeId: number; readonly kind: 'original' | 'copy'; readonly quantity: number;
  readonly me: number | null; readonly te: number | null; readonly runs: number | null;
  readonly placeId: number; readonly holder: Holder; readonly ownerKey: string; readonly itemKey: string;
}
/** `corp` only when the call's `holders` hold 'corp'. */
export interface BlueprintsResult { readonly asOf: number | null; readonly rows: readonly BlueprintRow[]; readonly corp?: CorpMarker }
/** One industry job. */
export interface JobRow {
  readonly jobId: number; readonly activity: number; readonly blueprintTypeId: number | null; readonly productTypeId: number | null;
  readonly runs: number | null; readonly licensedRuns: number | null; readonly status: string;
  readonly startAt: number | null; readonly endAt: number | null; readonly completedAt?: number; readonly successfulRuns?: number | null;
  readonly facilityId: number | null; readonly placeId: number | null; readonly holder: Holder; readonly ownerKey: string;
  readonly installedByCountedCharacter: boolean;
  /** 1.1.0: on a corporation row whose installer is a counted character, that character's id; absent otherwise. */
  readonly installerId?: number;
}
/** `corp` only when the call's `holders` hold 'corp'. */
export interface JobsResult { readonly asOf: number | null; readonly rows: readonly JobRow[]; readonly corp?: CorpMarker }

/** The shared deps, and the blueprint type ids (SDE category 9) the asset fallback needs. Null or a failure: no fallback rows. */
export type IndustryDeps = ServiceDeps & { blueprintTypes(): Promise<readonly number[] | null> };

export interface IndustryService {
  /** `{ characterIds?, holders?, typeIds? }` -> BlueprintsResult. */
  blueprints: Handler<BlueprintsResult>;
  /** `{ activeOnly?, characterIds?, holders?, sinceMs? }` -> JobsResult. */
  jobs: Handler<JobsResult>;
  /** Hands the handlers to `services.handle` for INDUSTRY_IFACE. The page calls it in `startPage`, before any await. */
  register(services: ServicesPort): void;
}

// ---- params: the schema's rules again, by hand.
interface Params {
  typeIds: readonly number[] | null; holders: readonly Holder[]; characterIds: readonly number[] | null; activeOnly: boolean; sinceMs: number | null;
}
const PARAM_KEYS: Record<IndustryMethod, readonly string[]> = {
  blueprints: ['characterIds', 'holders', 'typeIds'], jobs: ['activeOnly', 'characterIds', 'holders', 'sinceMs'],
};
const MAX_TYPE_IDS = 1000;
const MAX_CHARACTER_IDS = 100;
const HOLDERS: readonly string[] = ['char', 'corp'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1;
const unique = (a: readonly unknown[]): boolean => new Set(a).size === a.length;

function parseParams(method: IndustryMethod, params: unknown): Params {
  const bad = (): never => { throw refusal('bad_params', INDUSTRY_MESSAGES.badParams); };
  if (!isObject(params)) return bad();
  if (Object.keys(params).some((k) => !PARAM_KEYS[method].includes(k))) return bad();
  const ids = (v: unknown, max: number): number[] => (Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(isId) && unique(v) ? v as number[] : bad());
  const typeIds = 'typeIds' in params ? ids(params.typeIds, MAX_TYPE_IDS) : null;
  const characterIds = 'characterIds' in params ? ids(params.characterIds, MAX_CHARACTER_IDS) : null;
  let holders: Holder[] = ['char'];
  if ('holders' in params) {
    const v = params.holders;
    if (!Array.isArray(v) || v.length < 1 || !v.every((h) => HOLDERS.includes(h as string)) || !unique(v)) return bad();
    holders = v as Holder[];
  }
  let activeOnly = false;
  if ('activeOnly' in params) activeOnly = typeof params.activeOnly === 'boolean' ? params.activeOnly : bad();
  let sinceMs: number | null = null;
  if ('sinceMs' in params) {
    const v = params.sinceMs;
    sinceMs = typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : bad();
  }
  return { typeIds, holders, characterIds, activeOnly, sinceMs };
}

// ---- reads

const num = (v: SqlValue | undefined): number => Number(v);
const numOrNull = (v: SqlValue | undefined): number | null => (v === null || v === undefined ? null : Number(v));

/** The oldest `last_ok_at` over `members`; null when none has one. */
function asOfOf(members: readonly number[], synced: ReadonlyMap<number, Synced>): number | null {
  let out: number | null = null;
  for (const id of members) {
    const t = synced.get(id)?.lastOkAt ?? null;
    if (t !== null && (out === null || t < out)) out = t;
  }
  return out;
}

const HOLDER_RANK: Record<Holder, number> = { char: 0, corp: 1 };

/** A stored blueprint before its itemKey: ESI's quantity (-2 copy, -1 original, n a stack), ME/TE/runs null in the fallback. `owner` is the character or the corporation. */
interface Stored { holder: Holder; owner: number; item: number; typeId: number; quantity: number; me: number | null; te: number | null; runs: number | null; placeId: number }

/**
 * The shape of every job `status` answered: ESI's status names (active, paused, ready, delivered, cancelled, reverted) are 1-20 of [a-z_]. The host
 * refuses `pattern` in a contributed schema, so the result schema holds only the length; a stored job of another status is left out.
 */
const JOB_STATUS = /^[a-z_]{1,20}$/;
export const isJobStatus = (s: string): boolean => JOB_STATUS.test(s);

/** The ESI blueprint quantity as kind and count; runs only for a copy. `ownerKey` is the checked key of the row's owner. */
function toRow(s: Stored, ownerKey: string, ordinal: number): BlueprintRow {
  const copy = s.quantity === -2;
  return {
    typeId: s.typeId, kind: copy ? 'copy' : 'original', quantity: s.quantity < 0 ? 1 : s.quantity, me: s.me, te: s.te,
    runs: copy && s.runs !== null && s.runs >= 0 ? s.runs : null, placeId: s.placeId, holder: s.holder,
    ownerKey, itemKey: `b${ordinal}`,
  };
}

/** Builds the handlers over `deps`. Nothing runs until a call arrives. */
export function createIndustryService(deps: IndustryDeps): IndustryService {
  const kernel = serviceKernel(INDUSTRY_IFACE, deps);

  /** The blueprint type ids, or null: a missing or failing list (a throw included) means no fallback rows, never an error. */
  function blueprintTypes(): Promise<readonly number[] | null> {
    return Promise.resolve().then(() => deps.blueprintTypes()).then((t) => t ?? null).catch(() => null);
  }

  async function blueprints(c: Checked<Params>): Promise<BlueprintsResult> {
    const members = await countedCharacters(c.synced, deps.characters, c.ctx, c.p.characterIds);
    const gate = await corpGateFor(deps.permissions, c.settings, c.p.holders, deps.clock.now());
    const corp = await corpPart(c.store, c.settings, c.p.holders, members, 'corp_blueprints', gate);
    let marker: CorpMarker | null = corp?.marker ?? null;
    const marked = (r: { asOf: number | null; rows: BlueprintRow[] }): BlueprintsResult => (marker === null ? r : { ...r, corp: marker });
    if (members.length === 0) return marked({ asOf: null, rows: [] });
    let asOf = asOfOf(members, c.synced);
    const stored: Stored[] = [];
    if (corp?.scope) {
      // The place of a corporation blueprint comes only from the corporation's asset snapshot, so a corporation counts only with both snapshots, and
      // both ages count. Without a corporation that has both the answer is 'none', never 'shared' with no corporation row that could be placed. The
      // corp_assets pair passes the same gate (granted scope, sound reader, at most a day old) as the blueprints pair.
      const assets = await corpScopeFor(c.store, members, 'corp_assets', gate);
      const withAssets = new Set(assets.pairs.map((x) => x.corp));
      const bpPairs = corp.scope.pairs.filter((x) => withAssets.has(x.corp));
      const bpCorps = new Set(bpPairs.map((x) => x.corp));
      const assetPairs = assets.pairs.filter((x) => bpCorps.has(x.corp));
      if (bpPairs.length === 0) marker = 'none';
      else {
        for (const r of (await c.store.all(industryCorpBlueprintsQuery(pairsJson(bpPairs), pairsJson(assetPairs), c.p.typeIds))).rows) {
          stored.push({ holder: 'corp', owner: num(r[0]), item: num(r[1]), typeId: num(r[2]), quantity: num(r[3]), me: num(r[4]), te: num(r[5]), runs: num(r[6]), placeId: num(r[7]) });
        }
        for (const x of [...bpPairs, ...assetPairs]) asOf = olderOf(asOf, x.at);
      }
    }
    if (!c.p.holders.includes('char')) return marked({ asOf, rows: finish(stored) });
    for (const r of (await c.store.all(industryBlueprintsQuery(members, c.p.typeIds))).rows) {
      stored.push({ holder: 'char', owner: num(r[0]), item: num(r[1]), typeId: num(r[2]), quantity: num(r[3]), me: num(r[4]), te: num(r[5]), runs: num(r[6]), placeId: num(r[7]) });
    }
    const types = await blueprintTypes();
    if (types !== null && types.length > 0) {
      const asked = c.p.typeIds === null ? null : new Set(c.p.typeIds);
      const fallbackTypes = asked === null ? types : types.filter((t) => asked.has(t));
      const fallbackOwners = new Set<number>();
      for (const r of (await c.store.all(industryBlueprintFallbackQuery(members, fallbackTypes))).rows) {
        stored.push({ holder: 'char', owner: num(r[0]), item: num(r[1]), typeId: num(r[2]), quantity: num(r[3]), me: null, te: null, runs: null, placeId: num(r[4]) });
        fallbackOwners.add(num(r[0]));
      }
      // Fallback rows are as old as their owner's asset snapshot, which the blueprints sync_state does not know.
      if (fallbackOwners.size > 0) {
        const assetsAsOf = asOfOf([...fallbackOwners], await readSynced(c.store, 'assets'));
        if (assetsAsOf !== null && (asOf === null || assetsAsOf < asOf)) asOf = assetsAsOf;
      }
    }
    return marked({ asOf, rows: finish(stored) });
  }

  /** The answer order (holder, owner, type, place, item id) and the itemKey ordinals over the whole list; a row without an owner key is left out first. */
  function finish(stored: Stored[]): BlueprintRow[] {
    const keyed = stored.flatMap((s) => { const k = ownerKeyOf(s.holder, s.owner); return k === null ? [] : [{ s, k }]; });
    keyed.sort(({ s: a }, { s: b }) => HOLDER_RANK[a.holder] - HOLDER_RANK[b.holder] || a.owner - b.owner || a.typeId - b.typeId || a.placeId - b.placeId || a.item - b.item);
    return keyed.map(({ s, k }, i) => toRow(s, k, i + 1));
  }

  async function jobs(c: Checked<Params>): Promise<JobsResult> {
    const members = await countedCharacters(c.synced, deps.characters, c.ctx, c.p.characterIds);
    const gate = await corpGateFor(deps.permissions, c.settings, c.p.holders, deps.clock.now());
    const corp = await corpPart(c.store, c.settings, c.p.holders, members, 'corp_jobs', gate);
    const marked = (r: { asOf: number | null; rows: JobRow[] }): JobsResult => (corp === null ? r : { ...r, corp: corp.marker });
    if (members.length === 0) return marked({ asOf: null, rows: [] });
    let asOf = asOfOf(members, c.synced);
    const counted = new Set(members);
    const rows: (JobRow & { owner: number })[] = [];
    const filter = { activeOnly: c.p.activeOnly, sinceMs: c.p.sinceMs };
    const read: { holder: Holder; rows: readonly (readonly SqlValue[])[] }[] = [];
    if (c.p.holders.includes('char')) read.push({ holder: 'char', rows: (await c.store.all(industryJobsQuery(members, filter))).rows });
    if (corp?.scope) {
      read.push({ holder: 'corp', rows: (await c.store.all(industryCorpJobsQuery(pairsJson(corp.scope.pairs), filter))).rows });
      asOf = olderOf(asOf, corp.scope.asOf);
    }
    for (const { holder, rows: got } of read) for (const r of got) {
      const activity = num(r[2]);
      const completedAt = numOrNull(r[10]);
      const facilityId = numOrNull(r[12]);
      const installer = numOrNull(r[14]);
      const owner = num(r[0]);
      const ownerKey = ownerKeyOf(holder, owner);
      const status = String(r[3]);
      if (ownerKey === null || !isJobStatus(status)) continue; // never a key or a status of another shape (the result schema no longer holds it)
      rows.push({
        owner,
        jobId: num(r[1]), activity, blueprintTypeId: numOrNull(r[4]), productTypeId: numOrNull(r[5]), runs: numOrNull(r[6]), licensedRuns: numOrNull(r[7]),
        status, startAt: numOrNull(r[8]), endAt: numOrNull(r[9]),
        ...(completedAt === null ? {} : { completedAt }),
        ...(activity === 8 ? { successfulRuns: numOrNull(r[11]) } : {}),
        facilityId, placeId: numOrNull(r[13]) ?? facilityId, holder, ownerKey,
        installedByCountedCharacter: installer !== null && counted.has(installer),
        ...(holder === 'corp' && installer !== null && counted.has(installer) ? { installerId: installer } : {}),
      });
    }
    rows.sort((a, b) => HOLDER_RANK[a.holder] - HOLDER_RANK[b.holder] || a.owner - b.owner || a.jobId - b.jobId);
    return marked({ asOf, rows: rows.map(({ owner: _owner, ...row }) => row) });
  }

  function handler<R>(method: IndustryMethod, kind: string, body: (c: Checked<Params>) => Promise<R>): Handler<R> {
    return kernel.method(method, {
      gate: (s) => s.shareIndustry === true,
      kind,
      parse: (params) => parseParams(method, params),
      body,
      tooLarge: { code: 'unavailable', message: INDUSTRY_MESSAGES.tooLarge },
    });
  }

  const svc: IndustryService = {
    blueprints: handler('blueprints', 'blueprints', blueprints),
    jobs: handler('jobs', 'jobs', jobs),
    register(services: ServicesPort): void {
      for (const m of INDUSTRY_METHODS) services.handle(INDUSTRY_IFACE, m, (params, consumer, ctx) => svc[m](params, consumer, ctx));
    },
  };
  return svc;
}
