// A fake Assets provider behind the host's `services.call`. It answers `assets.stock` (stockAt, places) and
// `assets.industry` (blueprints, jobs) with the check order and the refusal texts of plugins/assets/src/service/common.ts:
//   1. the caller is not the official install                               -> unavailable `Assets answers built-in plugins only`
//   2. the service's sharing switch (`shareStock`, `shareIndustry`) is off -> unavailable `sharing is off in Assets`
//   3. the store is not open                                                -> unavailable `Assets cannot open its data`
//   4. params the schema refuses (more than 1000 type ids, 100 places)      -> bad_params  `params do not match the method`
//   5. a failing read                                                       -> internal    `query failed`
//   6. an answer longer than `maxChars` UTF-8 bytes                                    -> unavailable with the method's own too-large text
// Corporation rows answer only when `holders` holds 'corp' and `shareCorp` is true; such a call carries the `corp` marker.
// The host's own failures (no consent, no provider) are `hostError`. Nothing here is imported from Assets.
import type { BlueprintRow, Holder, JobRow, StockPlace, StockRowResult } from '../../src/assets/types.js';

/** The size guard of Assets (common.ts ANSWER_MAX_BYTES, counted in UTF-8 bytes). */
export const ANSWER_MAX_CHARS = 245_760;
export const STOCK_TOO_LARGE = 'answer too large; ask for fewer types or places';
export const INDUSTRY_TOO_LARGE = 'answer too large; ask for fewer types, characters or a later sinceMs';

type Coded = Error & { code: string };
const coded = (code: string, message: string): Coded => Object.assign(new Error(message), { code });

export interface ServiceCall { interface: string; method: string; params?: unknown }

export class FakeAssets {
  shareStock = true;
  shareIndustry = true;
  shareCorp = false;
  /** Whether a corporation of the counted characters has the snapshots (else the marker is 'none'). */
  corpInScope = true;
  official = true;
  storeOpen = true;
  /** A failing read (step 5). */
  readFails = false;
  /** The host's own refusal, before Assets sees the call (for example `not_permitted`). */
  hostError: Coded | null = null;
  maxChars = ANSWER_MAX_CHARS;
  asOf: number | null = 1_764_849_600_000;
  /** A snapshot time per method, over `asOf` (the stock and the jobs are read at different times). */
  asOfBy: Partial<Record<'stockAt' | 'places' | 'blueprints' | 'jobs', number | null>> = {};
  /** `asOfByOwner` of a stockAt answer (Assets 1.1.0); undefined: left out, as a 1.0.0 provider answers. */
  asOfByOwner: Record<string, number | null> | undefined = undefined;
  /** Replaces the answer of every call (an answer of a shape the plugin does not know). */
  rawAnswer: unknown = undefined;

  stock: StockRowResult[] = [];
  places: StockPlace[] = [];
  blueprints: BlueprintRow[] = [];
  jobs: JobRow[] = [];

  readonly calls: ServiceCall[] = [];

  call = (p: ServiceCall): Promise<unknown> => {
    this.calls.push(structuredClone(p));
    return Promise.resolve().then(() => this.answer(p));
  };

  private answer(p: ServiceCall): unknown {
    if (this.hostError) throw this.hostError;
    const stock = p.interface === 'assets.stock';
    if (!stock && p.interface !== 'assets.industry') throw coded('not_permitted', 'no consent for this interface');
    if (!this.official) throw coded('unavailable', 'Assets answers built-in plugins only');
    if (!(stock ? this.shareStock : this.shareIndustry)) throw coded('unavailable', 'sharing is off in Assets');
    if (!this.storeOpen) throw coded('unavailable', 'Assets cannot open its data');
    const params = (p.params ?? {}) as Record<string, unknown>;
    const typeIds = params.typeIds as number[] | undefined;
    const places = params.places as { kind: string; id: number }[] | undefined;
    const bad = (): never => { throw coded('bad_params', 'params do not match the method'); };
    if (typeIds !== undefined && (typeIds.length < 1 || typeIds.length > 1000 || new Set(typeIds).size !== typeIds.length)) bad();
    if (places !== undefined && places.length > 100) bad();
    if (this.readFails) throw coded('internal', 'query failed');
    if (this.rawAnswer !== undefined) return this.rawAnswer;
    const holders = (params.holders as Holder[] | undefined) ?? ['char'];
    const corpAsked = holders.includes('corp');
    const corpRows = corpAsked && this.shareCorp && this.corpInScope;
    const marker = !corpAsked ? {} : { corp: !this.shareCorp ? 'sharing-off' : this.corpInScope ? 'shared' : 'none' };
    const held = <R extends { holder: Holder }>(r: R): boolean => (r.holder === 'char' && holders.includes('char')) || (r.holder === 'corp' && corpRows);
    const types = typeIds === undefined ? null : new Set(typeIds);
    const asOf = this.asOfBy[p.method as keyof FakeAssets['asOfBy']] ?? this.asOf;
    let out: unknown;
    if (p.method === 'stockAt') {
      const at = places === undefined ? null : new Set(places.map((x) => x.id));
      out = {
        asOf, ...(this.asOfByOwner === undefined ? {} : { asOfByOwner: this.asOfByOwner }),
        rows: this.stock.filter((r) => held(r) && types!.has(r.typeId) && (at === null || at.has(r.placeId))), ...marker,
      };
    } else if (p.method === 'places') {
      out = { asOf, places: this.places, ...marker };
    } else if (p.method === 'blueprints') {
      out = { asOf, rows: this.blueprints.filter((r) => held(r) && (types === null || types.has(r.typeId))), ...marker };
    } else if (p.method === 'jobs') {
      const active = params.activeOnly === true;
      out = { asOf, rows: this.jobs.filter((r) => held(r) && (!active || r.status === 'active' || r.status === 'paused')), ...marker };
    } else throw coded('not_found', 'unknown method');
    if (Buffer.byteLength(JSON.stringify(out), 'utf8') > this.maxChars) throw coded('unavailable', stock ? STOCK_TOO_LARGE : INDUSTRY_TOO_LARGE);
    return out;
  }
}

/** A character stock row in a hangar. */
export function stockRow(typeId: number, placeId: number, quantity: number, over: Partial<StockRowResult> = {}): StockRowResult {
  return { typeId, placeId, holder: 'char', ownerKey: '90000001', flagClass: 'hangar', quantity, ...over };
}

/** A character blueprint original with ME 10, TE 20. */
export function blueprintRow(typeId: number, placeId: number, over: Partial<BlueprintRow> = {}): BlueprintRow {
  return { typeId, kind: 'original', quantity: 1, me: 10, te: 20, runs: null, placeId, holder: 'char', ownerKey: '90000001', itemKey: 'b1', ...over };
}

/** An active manufacturing job with every field the ESI record may lack set to null. */
export function bareJob(jobId: number, over: Partial<JobRow> = {}): JobRow {
  return {
    jobId, activity: 1, blueprintTypeId: null, productTypeId: null, runs: null, licensedRuns: null, status: 'active',
    startAt: null, endAt: null, facilityId: null, placeId: null, holder: 'char', ownerKey: '90000001', installedByCountedCharacter: true, ...over,
  };
}
