// Corporation reader rules. Pure: no store, no host, no clock.
//
// A corporation is read through ONE of its characters, the reader. "Enabled" for a character means its `roles` kind has answered: the token holds
// the corporation scopes and the plugin holds them as granted. The reader is the stored one while it is enabled, else the first enabled character in the
// host's list order; a character with no role for any kind is passed over while another enabled character holds one (a reader that
// can read nothing helps nobody, and the roles say so before any call). A 403 of a kind the roles allowed corrects them: the next standby that
// holds the role becomes the reader (`failover`), else the kind is `no_role`.
import type { JobState } from './backoff.js';

/** The scope whose grant turns the corporation jobs on: `roles` is the first thing a character is asked, and the other five go with it. */
export const CORP_ROLES_SCOPE = 'esi-characters.read_corporation_roles.v1';

/**
 * The six corporation scopes (plugin.json `permissions.optional.esi`): the action `Allow corporation data` asks for exactly these. The
 * corporation blueprints scope `esi-corporations.read_blueprints.v1` (kind `corp_blueprints`) is optional in plugin.json too and sits in the same host
 * group, "corporation data" (host/src/schemas/esi-scopes.json `perCharacterGroups`), so the host's per-character turn-on of that group asks it with these;
 * this list does not hold it.
 */
export const CORP_SCOPES: readonly string[] = [
  'esi-assets.read_corporation_assets.v1', CORP_ROLES_SCOPE, 'esi-corporations.read_divisions.v1',
  'esi-industry.read_corporation_jobs.v1', 'esi-markets.read_corporation_orders.v1', 'esi-wallet.read_corporation_wallets.v1',
];

/** The corporation reads, by the name after `corp_` in the job kind (`corp_assets` is `assets`). */
export type CorpKind = 'assets' | 'divisions' | 'orders' | 'jobs' | 'wallets' | 'blueprints';
export const CORP_KINDS: readonly CorpKind[] = ['assets', 'divisions', 'orders', 'jobs', 'wallets', 'blueprints'];

/** Any one of the listed roles lets a character read the kind (several roles in one cell mean "any one"). Director counts for every kind. */
export const CORP_ROLES: Readonly<Record<CorpKind, readonly string[]>> = {
  assets: ['Director'], divisions: ['Director'], orders: ['Accountant', 'Trader'], jobs: ['Factory_Manager'], wallets: ['Accountant', 'Junior_Accountant'], blueprints: ['Director'],
};

/** NPC corporations (ids 1,000,000 to 1,999,999) have no readable corporation data and are never listed. */
export const isNpcCorporation = (id: number): boolean => id >= 1_000_000 && id <= 1_999_999;

/** One character as the rules see it: its corporation (`char_public`), its roles (`roles`), the state of its `roles` job, and whether it is the stored reader. */
export interface CorpMember {
  charId: number;
  corporationId: number | null;
  /** The `roles` array as ESI sent it (not `roles_at_*`); null while `roles` has not answered. */
  roles: readonly string[] | null;
  /** The state of the `roles` sync job of this character (`never` when it has no row). */
  rolesState: JobState;
  isReader: boolean;
}

/** True when the character may be used for the corporation: the corporation is known and a player corporation, and `roles` answered. */
export function isEnabled(m: CorpMember): boolean {
  return m.rolesState === 'ok' && m.roles !== null && m.corporationId !== null && !isNpcCorporation(m.corporationId);
}

/** True when `roles` let a character read `kind`: the kind's roles, or Director. */
export function canRead(roles: readonly string[] | null | undefined, kind: CorpKind): boolean {
  if (!roles) return false;
  return roles.includes('Director') || CORP_ROLES[kind].some((r) => roles.includes(r));
}

/** The kinds `roles` allow, in `CORP_KINDS` order. */
export function readableKinds(roles: readonly string[] | null | undefined): CorpKind[] {
  return CORP_KINDS.filter((k) => canRead(roles, k));
}

const position = (order: readonly number[], id: number): number => {
  const i = order.indexOf(id);
  return i < 0 ? order.length : i;
};

/** The enabled members of one corporation in host order (unknown ids last, by id). */
export function enabledMembers(members: readonly CorpMember[], order: readonly number[]): CorpMember[] {
  return members.filter(isEnabled).sort((a, b) => position(order, a.charId) - position(order, b.charId) || a.charId - b.charId);
}

const canReadAny = (m: CorpMember): boolean => readableKinds(m.roles).length > 0;

/**
 * The reader of one corporation's members: the stored reader while it is enabled, can read something and has not been refused (`refused`: character ids whose
 * read answered 403 within the 6 h window); else the first enabled, not refused character in host order that can read something; else (nobody qualifies) the stored
 * reader, else the first enabled character able to read, else the first enabled one. null when no member is enabled. A refused character stays reader only when nobody
 * else can take over, so an hourly choice never hands a corporation back to a character that was just refused.
 */
export function chooseReader(members: readonly CorpMember[], order: readonly number[], refused: ReadonlySet<number> = new Set()): number | null {
  const on = enabledMembers(members, order);
  if (on.length === 0) return null;
  const stored = on.find((m) => m.isReader);
  if (stored && canReadAny(stored) && !refused.has(stored.charId)) return stored.charId;
  const able = on.find((m) => canReadAny(m) && !refused.has(m.charId));
  if (able) return able.charId;
  if (stored && canReadAny(stored)) return stored.charId;
  const any = on.find(canReadAny);
  if (any) return any.charId;
  return (stored ?? on[0]!).charId;
}

/**
 * The next reader after a 403 of `kind` for `current`: the first enabled standby in host order whose roles allow the kind and that has not itself been
 * refused it (`refused`: character ids whose read of the kind answered 403 within the 6 h window). null: nobody left, the kind is `no_role`.
 */
export function failover(
  members: readonly CorpMember[], order: readonly number[], current: number, kind: CorpKind, refused: ReadonlySet<number> = new Set(),
): number | null {
  const next = enabledMembers(members, order).find((m) => m.charId !== current && !refused.has(m.charId) && canRead(m.roles, kind));
  return next ? next.charId : null;
}

/**
 * Whether `reader` may make a call of `kind` at all: its roles are known and allow it. False means `no_role` with no ESI call. An unknown reader or
 * unknown roles never make a call either: the `roles` kind has not answered, so nothing is known.
 */
export function mayRead(members: readonly CorpMember[], reader: number, kind: CorpKind): boolean {
  const m = members.find((x) => x.charId === reader);
  return m !== undefined && isEnabled(m) && canRead(m.roles, kind);
}

/** The state of one corporation. `standby`: the other enabled characters, in host order. */
export type CorpState =
  | { kind: 'read'; reader: number; standby: number[] }
  /** Enabled characters exist, but none holds a role of 6.1. */
  | { kind: 'needs_director'; standby: number[] }
  /** No character of it is enabled. */
  | { kind: 'off'; standby: [] };

export function corpState(members: readonly CorpMember[], order: readonly number[]): CorpState {
  const on = enabledMembers(members, order);
  if (on.length === 0) return { kind: 'off', standby: [] };
  const reader = chooseReader(members, order)!;
  const standby = on.map((m) => m.charId).filter((id) => id !== reader);
  if (!on.some(canReadAny)) return { kind: 'needs_director', standby: on.map((m) => m.charId) };
  return { kind: 'read', reader, standby };
}

/** The corporations to offer: player corporations of the members, in the order their first member appears in host order. */
export function corporationsOf(members: readonly CorpMember[], order: readonly number[]): number[] {
  const out: number[] = [];
  for (const m of [...members].sort((a, b) => position(order, a.charId) - position(order, b.charId) || a.charId - b.charId)) {
    if (m.corporationId === null || isNpcCorporation(m.corporationId) || out.includes(m.corporationId)) continue;
    out.push(m.corporationId);
  }
  return out;
}

/** The label of a division: its name, else `Division <n>`. */
export function divisionLabel(name: string | null | undefined, n: number): string {
  const t = typeof name === 'string' ? name.trim() : '';
  return t !== '' ? t : `Division ${n}`;
}

/** The hangar chain (not verified by CCP): `OfficeFolder` is the office, `CorpSAG1` to `CorpSAG7` are its division folders, anything else keeps its raw flag. */
export type HangarFlag = { kind: 'office' } | { kind: 'division'; division: number } | { kind: 'other'; flag: string };
export function hangarFlag(flag: string): HangarFlag {
  if (flag === 'OfficeFolder') return { kind: 'office' };
  const m = /^CorpSAG([1-7])$/.exec(flag);
  return m ? { kind: 'division', division: Number(m[1]) } : { kind: 'other', flag };
}
