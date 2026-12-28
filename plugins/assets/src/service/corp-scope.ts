// The corporation scope of an `assets.stock` or `assets.industry` call. Which
// corporations a call may answer for, which reader's rows hold their data, and the `corp` marker of the answer.
//
// A corporation is in scope when a counted character is its member (`corp_link`), it is no NPC corporation (isNpcCorporation), and Assets holds a
// sound snapshot of the method's corporation kind: a sync_state row of that kind whose `subject_id` is the corporation and whose `last_ok_at` is set. A
// pair counts only when all of these hold, and the pairs are filtered BEFORE the reader is chosen, so a stored reader that fails them
// never hides another member's sound pair:
//   - the plugin holds the corporation roles scope and the kind's scope (KIND_SCOPE) as granted (`permissions.get()`, read once per call: CorpGate);
//   - neither the pair's own row nor the reader's `roles` row is in `no_role`, `scope_missing` or `reauth` (a dead token or a withdrawn scope shows on
//     `roles` first, since the corporation kinds then never run again), and the reader has a `roles` row that is not `never` (the sync writes one for
//     every character and needs it ok before a character reads for a corporation, so a missing or never-run one is no real reader's: fail closed);
//   - the snapshot is at most CORP_MAX_AGE_MS old and at most CORP_MAX_SKEW_MS in the future: `gate.now - last_ok_at` (both epoch milliseconds: the
//     sync writes `last_ok_at` from `clock.now()`; a snapshot from the future means the clock stepped back, and its age cannot be known).
// The roles a kind needs (Director for assets and blueprints; Factory_Manager or Director for jobs) are checked by the sync before any read
// (sync/corp-run.ts): a reader that loses the role turns its row `no_role`, which stops its snapshot from serving although its rows stay stored.
// The `shareCorp` switch is the caller's (cf. corpMarker).
//
// The reader is the character whose sync_state row it is; its id selects rows and never reaches an answer. Only the rows of that reader count: a former
// reader's leftover rows (a reader change) are never read. When a corporation has more than one sound row (it should not), the stored reader wins,
// else the newest snapshot.
import type { Store } from '../store/store.js';
import type { PermissionsPort } from '../ports.js';
import { corpDataQuery, linkFromRow, linksQuery, rolesStatesQuery } from '../store/queries-corp.js';
import { CORP_ROLES_SCOPE, isNpcCorporation } from '../logic/corp.js';

/** The `corp` key of an answer whose `holders` include 'corp': an answer, never an error. */
export type CorpMarker = 'shared' | 'sharing-off' | 'none';

/** The corporation sync kinds the services read. */
export type CorpServiceKind = 'corp_assets' | 'corp_blueprints' | 'corp_jobs';

/** The oldest corporation snapshot that still answers: 24 hours, in milliseconds (the unit of `clock.now()` and `last_ok_at`). */
export const CORP_MAX_AGE_MS = 86_400_000;

/** The furthest a snapshot's `last_ok_at` may lie ahead of the call's time and still answer: 5 minutes, in milliseconds (clock jitter; beyond it the clock stepped back). */
export const CORP_MAX_SKEW_MS = 300_000;

/** The scope the plugin must hold as granted, besides CORP_ROLES_SCOPE, for a pair of each kind to answer. */
export const KIND_SCOPE: Readonly<Record<CorpServiceKind, string>> = {
  corp_assets: 'esi-assets.read_corporation_assets.v1',
  corp_blueprints: 'esi-corporations.read_blueprints.v1',
  corp_jobs: 'esi-industry.read_corporation_jobs.v1',
};

/** What a call checks its pairs against: the time of the call and the ESI scopes the plugin holds as granted. */
export interface CorpGate { readonly now: number; readonly granted: ReadonlySet<string> }

/**
 * The sync states that stop a pair from answering, on its own row or on its reader's `roles` row. On the `roles` row `never`, or no row at
 * all, stops it too (corpScopeFor); `error` does not: a transient failure, which CORP_MAX_AGE_MS still bounds.
 */
const UNSOUND: ReadonlySet<string> = new Set(['no_role', 'scope_missing', 'reauth']);

/**
 * The gate of one call. `permissions.get()` is read once, and only when `holders` include 'corp' and `shareCorp` is the boolean true (else nothing is
 * granted and nothing is read: the corporation part is then not read either). No namespace, a get that throws or rejects, an answer whose `granted`
 * throws on access, or an answer whose granted ESI list is not an array counts as none granted.
 */
export async function corpGateFor(permissions: Pick<PermissionsPort, 'get'> | undefined, settings: Readonly<Record<string, unknown>>, holders: readonly string[],
  now: number): Promise<CorpGate> {
  const none: CorpGate = { now, granted: new Set() };
  if (!holders.includes('corp') || settings.shareCorp !== true || permissions === undefined) return none;
  const esi = await Promise.resolve().then(() => permissions.get()).then((p) => p?.granted?.esi).catch(() => undefined);
  return Array.isArray(esi) ? { now, granted: new Set(esi.filter((x): x is string => typeof x === 'string')) } : none;
}

/** One corporation in scope, the reader whose rows answer for it, and the `last_ok_at` of that reader's snapshot. */
export interface CorpPair { readonly corp: number; readonly reader: number; readonly at: number }

export interface CorpScope {
  /** The player corporations of the counted characters, ascending. */
  readonly corps: readonly number[];
  /** Those with a snapshot of the kind, ascending, each with its reader. */
  readonly pairs: readonly CorpPair[];
  /** The oldest `last_ok_at` of those snapshots; null when there is none. */
  readonly asOf: number | null;
}

/**
 * The corporation scope of `counted` for `kind` under `gate`. At most three store reads; no row of any holder table. A pair whose reader has no `roles`
 * row, or one in `never` or UNSOUND, is left out; so is one whose snapshot is older than CORP_MAX_AGE_MS or more than CORP_MAX_SKEW_MS in the future.
 */
export async function corpScopeFor(store: Pick<Store, 'all'>, counted: readonly number[], kind: CorpServiceKind, gate: CorpGate): Promise<CorpScope> {
  const members = new Set(counted);
  const granted = gate.granted.has(CORP_ROLES_SCOPE) && gate.granted.has(KIND_SCOPE[kind]);
  const links = (await store.all(linksQuery())).rows.map(linkFromRow);
  const corps = [...new Set(links.filter((l) => members.has(l.ownerCharId) && !isNpcCorporation(l.corporationId)).map((l) => l.corporationId))].sort((a, b) => a - b);
  if (corps.length === 0 || !granted) return { corps, pairs: [], asOf: null };
  const rolesState = new Map((await store.all(rolesStatesQuery())).rows.map((r) => [Number(r[0]), String(r[1])] as const));
  const isReader = new Set(links.filter((l) => l.isReader).map((l) => `${l.corporationId}:${l.ownerCharId}`));
  const wanted = new Set(corps);
  const best = new Map<number, { reader: number; at: number; stored: boolean }>();
  for (const r of (await store.all(corpDataQuery())).rows) {
    // A pair that is unsound or too old stops serving before any reader is chosen: its old snapshot is never answered (another reader's pair may still).
    if (String(r[2]) !== kind || UNSOUND.has(String(r[4]))) continue;
    const corp = Number(r[0]), reader = Number(r[1]), at = Number(r[3]);
    if (!wanted.has(corp) || !Number.isFinite(at) || gate.now - at > CORP_MAX_AGE_MS || at - gate.now > CORP_MAX_SKEW_MS) continue;
    const roles = rolesState.get(reader);
    if (roles === undefined || roles === 'never' || UNSOUND.has(roles)) continue;
    const stored = isReader.has(`${corp}:${reader}`);
    const had = best.get(corp);
    if (had === undefined || (stored && !had.stored) || (stored === had.stored && at > had.at)) best.set(corp, { reader, at, stored });
  }
  const pairs = [...best.entries()].sort((a, b) => a[0] - b[0]).map(([corp, b]) => ({ corp, reader: b.reader, at: b.at }));
  let asOf: number | null = null;
  for (const b of best.values()) if (asOf === null || b.at < asOf) asOf = b.at;
  return { corps, pairs, asOf };
}

/** The marker: 'sharing-off' unless `shareCorp` is the boolean true, else 'none' without a corporation in scope, else 'shared'. */
export function corpMarker(settings: Readonly<Record<string, unknown>>, scope: Pick<CorpScope, 'pairs'> | null): CorpMarker {
  if (settings.shareCorp !== true) return 'sharing-off';
  return scope === null || scope.pairs.length === 0 ? 'none' : 'shared';
}

/**
 * The corporation part of a call: null when `holders` lack 'corp' (no marker); else the marker, and the scope of `kind` over `counted` under `gate` when
 * it is 'shared' (null otherwise). With `shareCorp` off the store is not read.
 */
export async function corpPart(store: Pick<Store, 'all'>, settings: Readonly<Record<string, unknown>>, holders: readonly string[], counted: readonly number[],
  kind: CorpServiceKind, gate: CorpGate): Promise<{ marker: CorpMarker; scope: CorpScope | null } | null> {
  if (!holders.includes('corp')) return null;
  if (settings.shareCorp !== true) return { marker: 'sharing-off', scope: null };
  const scope = await corpScopeFor(store, counted, kind, gate);
  const marker = corpMarker(settings, scope);
  return { marker, scope: marker === 'shared' ? scope : null };
}

/** `pairs` as the JSON the corporation queries take: `[[corp, reader], ...]`. */
export const pairsJson = (pairs: readonly CorpPair[]): string => JSON.stringify(pairs.map((p) => [p.corp, p.reader]));

/** The owner key of a corporation row: `corp-<id>`. */
export const corpKey = (corp: number): string => `corp-${corp}`;

/** The shape of every `ownerKey` the stock and industry services answer: a character's id in digits, or `corp-<id>`; at most 25 characters. */
const OWNER_KEY = /^([0-9]+|corp-[0-9]+)$/;
export const isOwnerKey = (s: string): boolean => s.length <= 25 && OWNER_KEY.test(s);

/**
 * The `ownerKey` of a row, or null when the owner is not a positive safe integer: the row is then left out, never answered with a key
 * of another shape. The host refuses `pattern` in a contributed schema, so the result schema holds only the length; the service keeps the shape.
 */
export function ownerKeyOf(holder: 'char' | 'corp', owner: number): string | null {
  if (!Number.isSafeInteger(owner) || owner < 1) return null;
  const key = holder === 'corp' ? corpKey(owner) : String(owner);
  return isOwnerKey(key) ? key : null;
}

/** The older of two times; null only when both are. */
export const olderOf = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));
