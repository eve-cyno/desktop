// Optional permission items: the items of a manifest that a plugin can run without, as sets and as keys. Pure (no
// Electron). It imports no value from grants.ts (grants.ts imports this module); the helpers that read a `Granted` live there.
// Kinds in v1: ESI scopes, network origins, clipboard read, notifications and, since API 1.36.0, localNetwork. Keys: 'esi:<scope>', 'network:<origin>', 'clipboard:read', 'notifications', 'localNetwork'.
import esiScopes from './schemas/esi-scopes.json';
import { networkOrigin } from './manifest';
import type { ManifestV1, PermissionsV1 } from './manifest';

/**
 * The optional ESI scopes the host asks per character: the registry's `perCharacter` list (esi-scopes.json, kept in
 * cynod/tools/genroutes), today the corporation scopes, the character's blueprints, structure_markets (a portal read scope outside allRead)
 * and write_fittings, the one write scope a character grants on its own. The mark is the host's, never a
 * manifest's. A plugin that holds one as a granted scope, optional or required
 * gets it asked only of the characters the user turns it on for (vaultservice.ts). Every other optional ESI scope is asked of
 * every covered character once allowed.
 */
export const PER_CHARACTER_SCOPES: ReadonlySet<string> = new Set(esiScopes.perCharacter);
const GROUPS: Readonly<Record<string, string>> = esiScopes.perCharacterGroups;
/**
 * The host's name for the group of a per-character scope (the registry's `perCharacterGroups`: "corporation data" for the six, "saving fittings" for
 * write_fittings): the Characters line, the turn-on button and the prompt note. A plugin gets one Characters line per group it holds. undefined for a
 * scope the registry does not mark.
 */
export const perCharacterGroupOf = (scope: string): string | undefined => (PER_CHARACTER_SCOPES.has(scope) && Object.hasOwn(GROUPS, scope) ? GROUPS[scope] : undefined);

export type OptionalSet = { esi?: string[]; network?: string[]; clipboard?: 'read'[]; notifications?: true; localNetwork?: true };

// The bounds and the item rule of the required lists (schemas/manifest.v1.json `permissions.esi` and `permissions.network`).
const ESI_MAX = 64;
const NETWORK_MAX = 32;
const SCOPE = /^esi[-.][A-Za-z0-9_.:-]+$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const isScope = (s: unknown): s is string => typeof s === 'string' && s.length <= 100 && SCOPE.test(s);
// An origin only in its canonical form: an item is never rewritten, so no two spellings of one origin can stand side by side.
const isOrigin = (s: unknown): s is string => {
  if (typeof s !== 'string' || s.length > 255) return false;
  try { return networkOrigin(s, { local: true }) === s; } catch { return false; }
};
const list = (v: unknown, ok: (x: unknown) => x is string, max: number): string[] => (Array.isArray(v) ? [...new Set(v.filter(x => ok(x)))].slice(0, max) : []);

/**
 * The set as stored or declared: own keys only, unknown kinds and bad items dropped, duplicates once (first place kept), at most 64 scopes and 32
 * origins, `notifications` and `localNetwork` only when exactly true, an empty kind left out. `{}` for anything that is not a plain object.
 */
export function cleanOptional(v: unknown): OptionalSet {
  if (!isObj(v)) return {};
  const esi = list(own(v, 'esi'), isScope, ESI_MAX);
  const network = list(own(v, 'network'), isOrigin, NETWORK_MAX);
  const clip = own(v, 'clipboard');
  return {
    ...(esi.length > 0 ? { esi } : {}), ...(network.length > 0 ? { network } : {}),
    ...(Array.isArray(clip) && clip.includes('read') ? { clipboard: ['read'] as 'read'[] } : {}), ...(own(v, 'notifications') === true ? { notifications: true as const } : {}),
    ...(own(v, 'localNetwork') === true ? { localNetwork: true as const } : {}),
  };
}

/**
 * The set when `v` is written exactly as the host keeps one (what a caller names, and the `declined` of a prompt's answer): a plain object whose own keys
 * are known kinds only, each list an array, `notifications` and `localNetwork` only as true, and every raw item one that cleanOptional keeps (no bad or non-canonical item,
 * no duplicate, within the bounds). null for anything else, so a reader fails closed instead of reading the part of it that cleans up.
 * A list longer than its kind's bound is null before any item is looked at: a caller's list costs at most the bound in item checks.
 */
const EXACT_MAX: Record<'esi' | 'network' | 'clipboard', number> = { esi: ESI_MAX, network: NETWORK_MAX, clipboard: 1 };
export function exactOptional(v: unknown): OptionalSet | null {
  if (!isObj(v)) return null;
  let n = 0;
  for (const [k, x] of Object.entries(v)) {
    if (k === 'notifications' || k === 'localNetwork') { if (x !== true) return null; n++; }
    else if (k === 'esi' || k === 'network' || k === 'clipboard') { if (!Array.isArray(x) || x.length > EXACT_MAX[k]) return null; n += x.length; }
    else return null;
  }
  const set = cleanOptional(v);
  return n === optionalKeys(set).length ? set : null;
}

/** One key per item, in the fixed kind order esi, network, clipboard, notifications, localNetwork and the set's order inside a kind. */
export function optionalKeys(s: OptionalSet): string[] {
  const c = cleanOptional(s);
  return [...(c.esi ?? []).map(x => `esi:${x}`), ...(c.network ?? []).map(x => `network:${x}`), ...(c.clipboard ? ['clipboard:read'] : []), ...(c.notifications ? ['notifications'] : []), ...(c.localNetwork ? ['localNetwork'] : [])];
}

/** The set the keys name; an unknown or malformed key is dropped. */
export function fromKeys(keys: readonly string[]): OptionalSet {
  const esi: string[] = [], network: string[] = [];
  let clipboard = false, notifications = false, localNetwork = false;
  for (const k of keys) {
    if (typeof k !== 'string') continue;
    if (k === 'clipboard:read') clipboard = true;
    else if (k === 'notifications') notifications = true;
    else if (k === 'localNetwork') localNetwork = true;
    else if (k.startsWith('esi:')) esi.push(k.slice('esi:'.length));
    else if (k.startsWith('network:')) network.push(k.slice('network:'.length));
  }
  return cleanOptional({ esi, network, clipboard: clipboard ? ['read'] : [], notifications, localNetwork });
}

export const unionSet = (a: OptionalSet, b: OptionalSet): OptionalSet => fromKeys([...optionalKeys(a), ...optionalKeys(b)]);
export function minusSet(a: OptionalSet, b: OptionalSet): OptionalSet {
  const drop = new Set(optionalKeys(b));
  return fromKeys(optionalKeys(a).filter(k => !drop.has(k)));
}
export function intersectSet(a: OptionalSet, b: OptionalSet): OptionalSet {
  const keep = new Set(optionalKeys(b));
  return fromKeys(optionalKeys(a).filter(k => keep.has(k)));
}
/**
 * The optional items whose switch starts off: an Allow grants one only when it names it in `turnedOn`; every other optional item is granted
 * unless the Allow names it in `declined`.
 */
export const STARTS_OFF: OptionalSet = { localNetwork: true };
export const isEmptySet = (s: OptionalSet): boolean => optionalKeys(s).length === 0;

/**
 * The manifest's optional items (`permissions.optional`, API 1.17.0), minus any item its required part already holds (an item is in one list only).
 * parseManifest refuses such an item already; the field is read through cleanOptional all the same, so a manifest built by hand (a test, a listing
 * that never went through the parser) adds only well-formed items of a known kind. That is no check of the origins: cleanOptional keeps a local one (http, an
 * IP address, localhost) also when the manifest does not ask for `localNetwork`; only parseManifest refuses that. `localNetwork` (API 1.36.0) is optional from either place: written in the required part it is an item all the same.
 */
export function optionalOf(m: Pick<ManifestV1, 'permissions'>): OptionalSet {
  const p: PermissionsV1 = m.permissions;
  const required = cleanOptional({ esi: p.esi, network: p.network, clipboard: p.clipboard, notifications: p.notifications === true });
  // Always optional, wherever the manifest names it: a plugin that asks for the local network still starts when the user says no.
  return unionSet(minusSet(cleanOptional(p.optional), required), p.localNetwork === true ? { localNetwork: true } : {});
}
