// The shapes the Assets services `assets.stock` 1.1.0 and `assets.industry` 1.1.0 answer (1.1.0 added the optional
// `asOfByOwner` and `installerId`, which a 1.0.0 provider never sends;
// Industry reads both).
// Copied from plugins/assets/src/service/{stock,industry,corp-scope}.ts and logic/{flagclass,places}.ts, never imported: the
// plugin does not import Assets code, and the host checks every answer against the provider's contributed result schema.

export type Holder = 'char' | 'corp';
/** The coarse flag class of a stock row. `ship` rows are fitted or cargo items; the snapshot builder leaves them out. */
export type FlagClass = 'hangar' | 'container' | 'ship' | 'deliveries' | `corp-division-${number}`;
/** Whether corporation rows were answered: only on a call whose `holders` hold 'corp'. */
export type CorpMarker = 'shared' | 'sharing-off' | 'none';
export type PlaceKind = 'station' | 'system' | 'structure' | 'no_access' | 'named' | 'unknown';

/** One row of `stockAt`: the quantity of one type at one place, held by one owner, in one flag class. */
export interface StockRowResult {
  readonly typeId: number; readonly placeId: number; readonly holder: Holder; readonly ownerKey: string; readonly flagClass: FlagClass; readonly quantity: number;
}
/** `asOfByOwner` (1.1.0): each owner key's snapshot time, or null; absent from a 1.0.0 provider. */
export interface StockAtResult {
  readonly asOf: number | null; readonly asOfByOwner?: Readonly<Record<string, number | null>>; readonly rows: readonly StockRowResult[]; readonly corp?: CorpMarker;
}

export interface StockPlace {
  readonly placeId: number; readonly name: string; readonly systemId: number | null; readonly kind: PlaceKind; readonly holderKinds: readonly Holder[];
}
export interface PlacesResult { readonly asOf: number | null; readonly places: readonly StockPlace[]; readonly corp?: CorpMarker }

/** One blueprint item or packaged stack. ME, TE and runs are null without the blueprints scope (the fallback): "owned, ME/TE unknown". */
export interface BlueprintRow {
  readonly typeId: number; readonly kind: 'original' | 'copy'; readonly quantity: number;
  readonly me: number | null; readonly te: number | null; readonly runs: number | null;
  readonly placeId: number; readonly holder: Holder; readonly ownerKey: string; readonly itemKey: string;
}
export interface BlueprintsResult { readonly asOf: number | null; readonly rows: readonly BlueprintRow[]; readonly corp?: CorpMarker }

/** One industry job. Every field the ESI record may lack is nullable. */
export interface JobRow {
  readonly jobId: number; readonly activity: number; readonly blueprintTypeId: number | null; readonly productTypeId: number | null;
  readonly runs: number | null; readonly licensedRuns: number | null; readonly status: string;
  readonly startAt: number | null; readonly endAt: number | null; readonly completedAt?: number; readonly successfulRuns?: number | null;
  readonly facilityId: number | null; readonly placeId: number | null; readonly holder: Holder; readonly ownerKey: string;
  readonly installedByCountedCharacter: boolean;
  /** 1.1.0: on a corporation row whose installer is a counted character, that character's id; absent otherwise and from a 1.0.0 provider. */
  readonly installerId?: number;
}
export interface JobsResult { readonly asOf: number | null; readonly rows: readonly JobRow[]; readonly corp?: CorpMarker }

/** Why an Assets answer is missing. Each is a state the wizard shows, never an error thrown into the UI. */
export type UnavailableState = 'sharing-off' | 'not-official' | 'no-data' | 'failed';
export type Avail<T> = { ok: true; value: T } | { ok: false; state: UnavailableState; message: string };

/** The refusal texts of the Assets services (plugins/assets/src/service/common.ts SERVICE_MESSAGES) that select a state, and the size refusal of `assets.industry` (service/industry.ts). */
export const ASSETS_MESSAGES = {
  sharingOff: 'sharing is off in Assets',
  builtInOnly: 'Assets answers built-in plugins only',
  noData: 'Assets cannot open its data',
  industryTooLarge: 'answer too large; ask for fewer types, characters or a later sinceMs',
} as const;

/** The services' own params limits (stock.ts and industry.ts MAX_TYPE_IDS, MAX_PLACES). */
export const MAX_TYPE_IDS = 1000;
export const MAX_PLACES = 100;
