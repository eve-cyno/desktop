// Persisted plugin permission grants and escalation. Pure (no Electron). A plugin runs with what the user granted, never
// with what its manifest asks for; an update that asks for more is an escalation and needs a new consent.
import { TEST_BUILD } from './buildinfo';
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';
import { DEFAULT_STORAGE_MB, INTERFACE_ID } from './manifest';
import type { ManifestV1 } from './manifest';
import { couldSeeNames, needsReset } from './reset';
import { canSendOut } from './windowsview';
import { coded } from './errors';
import { STARTS_OFF, cleanOptional, exactOptional, intersectSet, isEmptySet, minusSet, optionalOf, unionSet } from './optional';
import type { OptionalSet } from './optional';
import type { RevokeKind, UpdateIdentity } from '../shared/hostui';
import type { PluginSource } from './market/names';
import type { GameEventFamily } from '@eve-cyno/plugin-api';
import { FIRST_PARTY_ALLOWLIST } from './firstpartyallow';

type Level = 'none' | 'selected' | 'all';
const RANK: Record<Level, number> = { none: 0, selected: 1, all: 2 };
export type Flags = { overlays: boolean; hotkeys: boolean; windowThumbnails: boolean; windows: boolean; notifications: boolean; ai: boolean; account: boolean; files: boolean; fit: boolean; localNetwork: boolean };
const FLAG_KEYS = ['overlays', 'hotkeys', 'windowThumbnails', 'windows', 'notifications', 'ai', 'account', 'files', 'fit', 'localNetwork'] as const;
// Flags added after a record could already be on disk (API 1.1.0: `files`; API 1.7.0: `windows`; API 1.14.0: `fit`; API 1.36.0: `localNetwork`): a record without the key was written before it and granted none.
const LATER_FLAGS: ReadonlySet<(typeof FLAG_KEYS)[number]> = new Set(['files', 'windows', 'fit', 'localNetwork']);
export type Granted = {
  characters: Level; selected: number[]; esi: string[]; logs: string[]; clipboard: string[]; network: string[];
  /** API 1.2.0: the game-event families (input for every character; a record written before 1.2.0 has none). */
  gameEvents: string[];
  flags: Flags; storageMB: number;
  /** API 1.12.0: the granted quota (MB) of the plugin's own database (`db`); 0 = none. Only a built-in plugin is ever asked (`requested`). A record written before 1.12.0 has none. */
  databaseMB: number;
  services: Record<string, { range: string; provider: string | null }>;
};
/** The game-event families of API 1.2.0, in the order the consent text and the Privacy row list them. */
export const GAME_EVENT_FAMILIES: readonly GameEventFamily[] = ['combat', 'ewar', 'mining', 'notice'];
export type Providers = Record<string, { pluginId: string; hosts: string[] }>;
/** The kinds a bundled plugin may get without a question, named as their permtext lines are (`database` is `databaseMB`). */
export type PreKind = 'files' | 'fit' | 'windows' | 'notifications' | 'database';
/** `g` without the pre-grant kinds `kinds` (a copy; nothing else changes). */
export function withoutKinds(g: Granted, kinds: readonly PreKind[]): Granted {
  const o = copyGranted(g);
  for (const k of kinds) { if (k === 'database') o.databaseMB = 0; else o.flags[k] = false; }
  return o;
}
const holdsPre = (g: Granted, k: PreKind): boolean => k === 'database' ? g.databaseMB > 0 : g.flags[k];

/** The parts of a grant the user can take back one at a time. Clipboard has its own switch; the other flags are not revocable. */
export type { RevokeKind };
export const REVOKE_KINDS: readonly RevokeKind[] = ['characters', 'esi', 'network', 'ai', 'gamelogs', 'chatlogs', 'gameEvents', 'background', 'services'];
export const isRevokeKind = (v: unknown): v is RevokeKind => typeof v === 'string' && (REVOKE_KINDS as readonly string[]).includes(v);

/**
 * The revocable kinds the manifest declares (a row of the Privacy page exists only for these). `chatlogs` is declared only when
 * `requested(m, builtIn, firstPartyExempt)` asks for it, so a plugin that can send data out and is neither built-in nor first-party exempt has no Chat logs row (it never gets `chat`).
 */
export function declaredKinds(m: ManifestV1, builtIn = false, firstPartyExempt = false): RevokeKind[] {
  const p = m.permissions;
  const out: RevokeKind[] = [];
  if (p.characters !== undefined && p.characters !== 'none') out.push('characters');
  if ((p.esi?.length ?? 0) > 0) out.push('esi');
  if ((p.network?.length ?? 0) > 0) out.push('network');
  if (p.ai) out.push('ai');
  if (p.logs?.includes('gamelogs')) out.push('gamelogs');
  if (requested(m, builtIn, firstPartyExempt).logs.includes('chatlogs')) out.push('chatlogs');
  if ((p.gameEvents?.length ?? 0) > 0) out.push('gameEvents');
  if (m.background === true) out.push('background');
  if (Object.keys(p.services ?? {}).length > 0) out.push('services'); // a consumed service; Privacy draws its row while the grant holds one with a provider (Revoke) or while the kind is revoked (Allow; privacy.ts)
  return out;
}

const copyGranted = (g: Granted): Granted => ({
  ...g, selected: [...g.selected], esi: [...g.esi], logs: [...g.logs], clipboard: [...g.clipboard], network: [...g.network], gameEvents: [...g.gameEvents], flags: { ...g.flags },
  services: Object.fromEntries(Object.entries(g.services).map(([k, v]) => [k, { ...v }])),
});

/**
 * `g` without the part `kind` names (`background` is not a field of a grant). Optional permissions: a kind is its
 * required items only, so the items of `optional` (the manifest's optional set) stay; they have their own switches.
 */
export function stripKind(g: Granted, kind: RevokeKind, optional: OptionalSet = {}): Granted {
  const o = copyGranted(g);
  switch (kind) {
    case 'characters': o.characters = 'none'; o.selected = []; break;
    case 'esi': o.esi = o.esi.filter(x => optional.esi?.includes(x) === true); break;
    case 'network': o.network = o.network.filter(x => optional.network?.includes(x) === true); break;
    case 'ai': o.flags.ai = false; break;
    case 'gamelogs': o.logs = o.logs.filter(l => l !== 'gamelogs'); break;
    case 'chatlogs': o.logs = o.logs.filter(l => l !== 'chatlogs'); break;
    case 'gameEvents': o.gameEvents = []; break;
    case 'background': break;
    case 'services': o.services = {}; break;
  }
  return o;
}

/** `base` with the parts `kinds` name taken from `from`. R-K: the items of `optional` are neither taken from `from` nor dropped from `base`. */
function takeKinds(base: Granted, from: Granted, kinds: RevokeKind[], optional: OptionalSet = {}): Granted {
  const o = copyGranted(base);
  const opt = (list: string[] | undefined, x: string): boolean => list?.includes(x) === true;
  for (const k of kinds) {
    switch (k) {
      case 'characters': o.characters = from.characters; o.selected = [...from.selected]; break;
      case 'esi': o.esi = [...from.esi.filter(x => !opt(optional.esi, x)), ...o.esi.filter(x => opt(optional.esi, x))]; break;
      case 'network': o.network = [...from.network.filter(x => !opt(optional.network, x)), ...o.network.filter(x => opt(optional.network, x))]; break;
      case 'ai': o.flags.ai = from.flags.ai; break;
      case 'gamelogs': o.logs = [...o.logs.filter(l => l !== 'gamelogs'), ...from.logs.filter(l => l === 'gamelogs')]; break;
      case 'chatlogs': o.logs = [...o.logs.filter(l => l !== 'chatlogs'), ...from.logs.filter(l => l === 'chatlogs')]; break;
      case 'gameEvents': o.gameEvents = [...from.gameEvents]; break;
      case 'background': break;
      case 'services': o.services = Object.fromEntries(Object.entries(from.services).map(([k, v]) => [k, { ...v }])); break;
    }
  }
  return o;
}
const stripKinds = (g: Granted, kinds: readonly RevokeKind[], optional: OptionalSet = {}): Granted => kinds.reduce((acc, k) => stripKind(acc, k, optional), g);
/**
 * Whether `g` holds anything of `kind`, an optional item included (`background` is no field of a grant: never). `services`: an entry with a provider only:
 * one granted while no provider was installed (provider null) gives the plugin nothing (the broker offers it no interface), so a grant of only such
 * entries holds no service and its provider appearing is a new kind for option e.
 */
function holdsKind(g: Granted, kind: RevokeKind): boolean {
  switch (kind) {
    case 'characters': return g.characters !== 'none';
    case 'esi': return g.esi.length > 0;
    case 'network': return g.network.length > 0;
    case 'ai': return g.flags.ai;
    case 'gamelogs': return g.logs.includes('gamelogs');
    case 'chatlogs': return g.logs.includes('chatlogs');
    case 'gameEvents': return g.gameEvents.length > 0;
    case 'background': return false;
    case 'services': return Object.values(g.services).some(s => s.provider !== null);
  }
}
/** Whether the delta `d` asks for anything of `kind`: holdsKind, except that every services entry counts, one with no provider too (a new interface whose provider is absent). */
const asksKind = (d: Granted, kind: RevokeKind): boolean => kind === 'services' ? Object.keys(d.services).length > 0 : holdsKind(d, kind);
/**
 * The kinds a Deny in a bundled plugin's update can leave revoked (option e). Not `gameEvents` and `chatlogs`: a revoked entry of either counts as "could see names" for
 * the reset (reset.ts `couldSeeNames`), which a kind the plugin never held must not do; not `background`, which is pre-granted for a bundled plugin. `services`
 * (a plugin that gains a consumed service keeps running without it, so the Fit manager and AI Chat stay on their AI-off path;
 * also when the provider of a service granted with none appears (holdsKind: that grant holds no service), so the Fit manager that first ran without AI Chat
 * is not turned off by a Deny once AI Chat is installed.
 */
const DENY_KEEPS: readonly RevokeKind[] = ['characters', 'esi', 'network', 'ai', 'gamelogs', 'services'];
const ordered = (kinds: Iterable<RevokeKind>): RevokeKind[] => { const s = new Set(kinds); return REVOKE_KINDS.filter(k => s.has(k)); };

export const emptyGranted = (): Granted => ({
  characters: 'none', selected: [], esi: [], logs: [], clipboard: [], network: [], gameEvents: [],
  flags: { overlays: false, hotkeys: false, windowThumbnails: false, windows: false, notifications: false, ai: false, account: false, files: false, fit: false, localNetwork: false },
  storageMB: 0, databaseMB: 0, services: {},
});

// What the manifest asks for. Service providers are resolved by ensureGrant; here they are unknown.
// `builtIn`: `permissions.database` counts only for a built-in plugin, because the database process is not sandboxed. For any other plugin the
// field is ignored here, so it gets no consent line and no grant for it (namespaces.ts keeps `db` from it too). Default false.
// `chatlogs` is not requested by a non-built-in plugin that can send data out (`canSendOut`, the rule namespaces.ts reads): it never gets `chat`,
// so the prompt must not ask for it and the grant must not store it. "Can send data out" reads the required part plus every optional item, declined or not:
// an optional origin the user switched off must never make a plugin look sealed.
// `firstPartyExempt`: the caller's verdict (firstpartyallow.ts isFirstPartyExempt) that the plugin is the official first-party
// install of a listed id; it keeps `chatlogs` as `builtIn` does, and nothing else: `permissions.database` stays built-in only. Default false.
// The result is the required part only (the first-run sign-in scopes, onboarding and the Marketplace lines read it); `optionalRequested` holds the rest.
export function requested(m: ManifestV1, builtIn = false, firstPartyExempt = false): Granted {
  const p = m.permissions;
  const services: Granted['services'] = {};
  for (const [iface, range] of Object.entries(p.services ?? {})) services[iface] = { range, provider: null };
  const g: Granted = {
    characters: p.characters ?? 'none', selected: [], esi: [...(p.esi ?? [])], logs: [...(p.logs ?? [])],
    clipboard: [...(p.clipboard ?? [])], network: [...(p.network ?? [])], gameEvents: [...(p.gameEvents ?? [])],
    flags: {
      overlays: !!p.overlays, hotkeys: !!p.hotkeys, windowThumbnails: !!p.windowThumbnails, windows: !!p.windows,
      notifications: !!p.notifications, ai: !!p.ai, account: !!p.account, files: !!p.files, fit: !!p.fit,
      localNetwork: false, // never required, wherever the manifest names it: an optional item (optionalOf)
    },
    storageMB: p.storage?.quotaMB ?? 0, databaseMB: builtIn ? p.database?.quotaMB ?? 0 : 0, services,
  };
  const out = !builtIn && firstPartyExempt !== true && g.logs.includes('chatlogs') && canSendOut(withItems(g, optionalOf(m)), (m.contributes?.services?.length ?? 0) > 0);
  return out ? { ...g, logs: g.logs.filter(l => l !== 'chatlogs') } : g;
}

/**
 * What the first-run wizard's sign-in plans for (main.ts `planned`, read through vaultservice `plannedScopes`): the required part (`requested`) of each plugin in `ids`
 * that `eligible` keeps (registered, not switched off, not revoked, no grant yet). Never an optional item (optional permissions): one the user allows later reaches
 * Re-authorise through the grant. A plugin whose manifest is gone adds nothing. The first-party verdict (firstpartyallow.ts) is not passed on purpose: it changes
 * `logs` only (`chatlogs`), never the ESI scopes plannedScopes reads from this.
 */
export function firstRunGrants(ids: readonly string[], o: { eligible(id: string): boolean; manifestOf(id: string): ManifestV1 | undefined; builtIn(id: string): boolean }): Granted[] {
  return ids.filter(id => o.eligible(id)).flatMap(id => { const m = o.manifestOf(id); return m ? [requested(m, o.builtIn(id))] : []; });
}

// The default quota (DEFAULT_STORAGE_MB, what a manifest without `storage` gets) needs no consent; only a quota above it does.
const minus = <T>(req: T[], cur: T[]): T[] => req.filter(x => !cur.includes(x));

// Optional permissions: the optional items of a manifest as a grant, and the items of a set a grant holds, gets or loses.
/** A grant with only the optional items of `m` (`optionalOf`: none of its required ones). `requested` stays the required part. */
export const optionalRequested = (m: ManifestV1): Granted => withItems(emptyGranted(), optionalOf(m));
/** The items of `s` that `g` holds. */
export function itemsIn(g: Granted, s: OptionalSet): OptionalSet {
  const c = cleanOptional(s);
  return cleanOptional({
    esi: (c.esi ?? []).filter(x => g.esi.includes(x)), network: (c.network ?? []).filter(x => g.network.includes(x)),
    clipboard: (c.clipboard ?? []).filter(x => g.clipboard.includes(x)), notifications: c.notifications === true && g.flags.notifications,
    localNetwork: c.localNetwork === true && g.flags.localNetwork,
  });
}
/** `g` plus the items of `s` (a copy; nothing else changes). */
export function withItems(g: Granted, s: OptionalSet): Granted {
  const c = cleanOptional(s), o = copyGranted(g);
  o.esi.push(...minus(c.esi ?? [], o.esi)); o.network.push(...minus(c.network ?? [], o.network)); o.clipboard.push(...minus(c.clipboard ?? [], o.clipboard));
  if (c.notifications) o.flags.notifications = true;
  if (c.localNetwork) o.flags.localNetwork = true;
  return o;
}
/** `g` without the items of `s` (a copy; nothing else changes). */
export function withoutItems(g: Granted, s: OptionalSet): Granted {
  const c = cleanOptional(s), o = copyGranted(g);
  o.esi = minus(o.esi, c.esi ?? []); o.network = minus(o.network, c.network ?? []); o.clipboard = minus(o.clipboard, c.clipboard ?? []);
  if (c.notifications) o.flags.notifications = false;
  if (c.localNetwork) o.flags.localNetwork = false;
  return o;
}

// Only what req asks for beyond current. An empty result means req is covered.
export function delta(current: Granted | undefined, req: Granted): Granted {
  const cur = current ?? emptyGranted();
  const d = emptyGranted();
  if (RANK[req.characters] > RANK[cur.characters]) d.characters = req.characters;
  d.esi = minus(req.esi, cur.esi); d.logs = minus(req.logs, cur.logs);
  d.clipboard = minus(req.clipboard, cur.clipboard); d.network = minus(req.network, cur.network); d.gameEvents = minus(req.gameEvents, cur.gameEvents);
  for (const k of FLAG_KEYS) d.flags[k] = req.flags[k] && !cur.flags[k];
  d.storageMB = req.storageMB > Math.max(cur.storageMB, DEFAULT_STORAGE_MB) ? req.storageMB : 0;
  d.databaseMB = req.databaseMB > cur.databaseMB ? req.databaseMB : 0; // the first request and every raise ask; a lower one does not
  for (const [iface, s] of Object.entries(req.services)) {
    const c = Object.hasOwn(cur.services, iface) ? cur.services[iface] : undefined;
    // New interface, another range (ranges are ^N: a different one is a major change) or another non-null provider.
    // A provider that disappeared (null) asks for nothing.
    if (!c || c.range !== s.range || (s.provider !== null && c.provider !== s.provider)) d.services[iface] = { ...s };
  }
  return d;
}

export function isEmpty(d: Granted): boolean {
  return d.characters === 'none' && d.esi.length === 0 && d.logs.length === 0 && d.clipboard.length === 0 &&
    d.network.length === 0 && d.gameEvents.length === 0 && FLAG_KEYS.every(k => !d.flags[k]) && d.storageMB === 0 && d.databaseMB === 0 && Object.keys(d.services).length === 0;
}

// `provides`: the manifest declared `contributes.services` when the record was made (the reset needs to know whether the plugin could send
// out then). `narrowed`: the manifest asks for all characters and the user chose a few; the same manifest is not asked again.
// `revoked`: parts the user took back. They are not in `granted`, and a later start never asks for them again by itself; only Allow does.
// A record without it (written before revocation existed) revoked nothing.
// `chatChannels`: the channels the user picked (API 1.5.0). Only the user sets them and they are never logged. They are read only while the grant holds
// `chatlogs` (getChatChannels). A grant without it keeps none, except for an id on FIRST_PARTY_ALLOWLIST whose manifest still declares `chatlogs`: it keeps
// them, unread, until the user revokes `chatlogs` (ensureGrantNow picks).
export type GrantRecord = { pluginId: string; version: string; granted: Granted; deniedVersion?: string; decidedAt: string; provides?: boolean; background?: boolean; narrowed?: boolean; sawNames?: boolean; revoked?: RevokeKind[]; chatChannels?: string[]; declined?: OptionalSet };

const isStrs = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const CHAT_PICKS_MAX = 32;
const CHAT_NAME_MAX = 100;
/** The list as stored, or null when it breaks the bound: at most 32, each 1 to 100 characters, no duplicates. */
export function cleanPicks(v: unknown): string[] | null {
  if (!isStrs(v) || v.length > CHAT_PICKS_MAX || new Set(v).size !== v.length) return null;
  return v.every(s => s !== '' && [...s].length <= CHAT_NAME_MAX) ? [...v] : null;
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string => (e as { code?: unknown })?.code as string ?? 'error';

// The refusal of a grant change that must reach the disk and could not (a read-only store or a failed write): nothing was changed.
const unsaved = new WeakSet<object>();
/** True for the `unavailable` refusal of a change the permissions file could not keep (the registry tells the user). */
export const isNotSaved = (e: unknown): boolean => typeof e === 'object' && e !== null && unsaved.has(e);
function notSaved(): Error {
  const e = coded('unavailable', 'the permissions file could not be saved');
  unsaved.add(e);
  return e;
}

// Rebuilds a Granted from picked, type-checked fields only (unknown keys at every level are dropped); null if any field is invalid.
function cleanGranted(g: unknown): Granted | null {
  if (!isObj(g)) return null;
  if (g.characters !== 'none' && g.characters !== 'selected' && g.characters !== 'all') return null;
  if (!Array.isArray(g.selected) || !g.selected.every(n => Number.isSafeInteger(n))) return null;
  if (!isStrs(g.esi) || !isStrs(g.logs) || !isStrs(g.clipboard) || !isStrs(g.network)) return null;
  // A record without the key was written before API 1.2.0: it granted none and is kept. Present, it must be a list of strings.
  if (Object.hasOwn(g, 'gameEvents') && !isStrs(g.gameEvents)) return null;
  if (!isObj(g.flags)) return null;
  const flags = emptyGranted().flags;
  for (const k of FLAG_KEYS) {
    const v = LATER_FLAGS.has(k) && !Object.hasOwn(g.flags, k) ? false : g.flags[k];
    if (typeof v !== 'boolean') return null;
    flags[k] = v;
  }
  if (typeof g.storageMB !== 'number' || !Number.isFinite(g.storageMB) || g.storageMB < 0) return null;
  // databaseMB came with 1.12.0: a record without the key granted none; present, it must be a number of at least 0.
  if (Object.hasOwn(g, 'databaseMB') && (typeof g.databaseMB !== 'number' || !Number.isFinite(g.databaseMB) || g.databaseMB < 0)) return null;
  if (!isObj(g.services)) return null;
  const services: Granted['services'] = {};
  for (const [iface, s] of Object.entries(g.services)) {
    if (!INTERFACE_ID.test(iface) || iface.length > 64) continue; // also skips __proto__
    if (!isObj(s) || typeof s.range !== 'string' || (s.provider !== null && typeof s.provider !== 'string')) return null;
    services[iface] = { range: s.range, provider: s.provider };
  }
  return {
    characters: g.characters, selected: [...g.selected] as number[], esi: [...g.esi], logs: [...g.logs],
    clipboard: [...g.clipboard], network: [...g.network], gameEvents: isStrs(g.gameEvents) ? [...new Set(g.gameEvents.filter(f => (GAME_EVENT_FAMILIES as readonly string[]).includes(f)))] : [], flags, storageMB: g.storageMB, databaseMB: typeof g.databaseMB === 'number' ? g.databaseMB : 0, services,
  };
}
function cleanRecord(id: string, r: unknown): GrantRecord | null {
  if (!isObj(r) || r.pluginId !== id || typeof r.version !== 'string' || typeof r.decidedAt !== 'string') return null;
  if (r.deniedVersion !== undefined && typeof r.deniedVersion !== 'string') return null;
  if ((r.provides !== undefined && typeof r.provides !== 'boolean') || (r.narrowed !== undefined && typeof r.narrowed !== 'boolean') || (r.background !== undefined && typeof r.background !== 'boolean')) return null;
  const granted = cleanGranted(r.granted);
  if (!granted) return null;
  if (r.revoked !== undefined && !Array.isArray(r.revoked)) return null;
  const revoked = ordered((Array.isArray(r.revoked) ? r.revoked : []).filter(isRevokeKind)); // an unknown kind (a newer file) is dropped
  const chatChannels = cleanPicks(r.chatChannels); // a list out of bounds is dropped, the record stays
  return withDeclined({
    pluginId: id, version: r.version, granted, ...(r.deniedVersion !== undefined ? { deniedVersion: r.deniedVersion } : {}), decidedAt: r.decidedAt,
    ...(typeof r.provides === 'boolean' ? { provides: r.provides } : {}), ...(typeof r.background === 'boolean' ? { background: r.background } : {}), ...(r.narrowed === true ? { narrowed: true } : {}),
    ...(revoked.length > 0 ? { revoked } : {}), ...(chatChannels !== null && chatChannels.length > 0 ? { chatChannels } : {}), ...(r.sawNames === true ? { sawNames: true } : {}),
  }, r.declined);
}
/**
 * Optional permissions: `rec` with `declined` set from `given`, cleaned (a malformed field or item is dropped and the record stays:
 * it declined nothing then, so the next decision asks again, never wider) and only when not empty. Invariant: `granted` never holds a declined item; an item
 * found in both lists leaves `granted` (fail closed).
 */
function withDeclined(rec: GrantRecord, given: unknown): GrantRecord {
  const { declined: _old, ...rest } = rec;
  const declined = cleanOptional(given);
  return isEmptySet(declined) ? rest : { ...rest, granted: withoutItems(rest.granted, declined), declined };
}

// Deep equality of two records, whatever the key order of their objects.
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
  : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
const sameRecord = (a: GrantRecord | undefined, b: GrantRecord): boolean => a !== undefined && JSON.stringify(canon(a)) === JSON.stringify(canon(b));

// A missing, corrupt or half-written file is an empty store: nothing granted, never "allow all".
export class GrantStore {
  private recs = new Map<string, GrantRecord>();
  // Set when the file was busy (Windows) for the whole retry: it is left alone and never overwritten this session.
  readOnly = false;
  private fns: ((pluginId: string, kind: 'set' | 'revoke', prev: GrantRecord | undefined) => void)[] = [];
  /**
   * Fires with the plugin id, the kind and the record as it was before (undefined for a new one) after a record changed in memory or an existing
   * record was revoked, saved or not (a decision stands in memory for the run); never for an equal record or an absent revoke, and never for a
   * `setSaved` that was refused.
   */
  onChange(fn: (pluginId: string, kind: 'set' | 'revoke', prev: GrantRecord | undefined) => void): void { this.fns.push(fn); }
  private changed(id: string, kind: 'set' | 'revoke', prev: GrantRecord | undefined): void { for (const f of this.fns) try { f(id, kind, prev); } catch { /* a listener must not stop the store */ } }
  // Changes made while read-only (or not yet written), replayed on top of the file once it can be read.
  private pendingSets = new Map<string, GrantRecord>();
  private pendingRevokes = new Set<string>();
  private readonly write: (file: string, data: string) => void;
  constructor(private readonly file: string, private readonly io?: ReadIO & { write?(file: string, data: string): void }) {
    this.write = io?.write ?? writeFileAtomic; // the seam lets a test count the writes
  }

  load(): void {
    this.recs = new Map();
    this.readOnly = false;
    this.pendingSets.clear(); this.pendingRevokes.clear();
    const res = readJsonDetailed(this.file, v => isObj(v) && v.version === 1 && isObj(v.plugins), this.io);
    if (res.status === 'busy') { this.readOnly = true; console.warn('grants: file busy, decisions stay in memory this session'); return; }
    const raw = res.status === 'ok' ? res.value : undefined;
    if (!isObj(raw) || !isObj(raw.plugins)) return;
    for (const [id, r] of Object.entries(raw.plugins)) {
      const rec = cleanRecord(id, r);
      if (rec) this.recs.set(id, rec);
    }
  }
  get(id: string): GrantRecord | undefined { return this.recs.get(id); }
  all(): GrantRecord[] { return [...this.recs.values()]; }
  // `sawNames`: the plugin could see names, and no way out has opened since. It is stored only where the grant no longer says so: after an update that
  // dropped the kind. A grant that still reads names writes nothing new, so a record from an older version starts with no write. A record with a way out does
  // not carry it: needsReset fired for that change, and the wipe ran before this write.
  // Every write holds the `declined` invariant too (withDeclined), so memory never keeps what the next load would drop.
  private marked(given: GrantRecord): GrantRecord {
    const rec = withDeclined(given, given.declined);
    const { sawNames: _given, ...rest } = rec;
    const provides = rec.provides ?? false;
    const prev = this.recs.get(rec.pluginId);
    const sawBefore = prev !== undefined && (prev.sawNames === true || couldSeeNames(prev.granted, prev.provides ?? false, prev.revoked));
    return sawBefore && !couldSeeNames(rec.granted, provides, rec.revoked) && !canSendOut(rec.granted, provides) ? { ...rest, sawNames: true } : rest;
  }
  // A failed save (disk full, locked file) is logged and not fatal: the decision stands in memory for this run.
  // A record equal to the stored one writes nothing (every activation records its grant; fsync only for a real change), unless an
  // earlier change is still waiting for the disk.
  set(given: GrantRecord): void {
    const rec = this.marked(given);
    const prev = this.recs.get(rec.pluginId);
    const equal = sameRecord(prev, rec);
    const same = !this.readOnly && this.pendingSets.size === 0 && this.pendingRevokes.size === 0 && equal;
    this.recs.set(rec.pluginId, rec);
    if (same) return;
    this.pendingRevokes.delete(rec.pluginId);
    this.pendingSets.set(rec.pluginId, rec);
    this.save();
    if (!equal) this.changed(rec.pluginId, 'set', prev);
  }
  /**
   * `set` for a change that must not stand in memory only (a revoke kept in memory would come back at the next start with no question). The
   * record is written at once; when it cannot be (the store is read-only and its file still busy, or the write failed), the call throws
   * `unavailable` and the store is exactly as it was: the records, the read-only flag and what waits for the disk. No listener hears of a refusal.
   */
  setSaved(given: GrantRecord): void {
    const rec = this.marked(given);
    const id = rec.pluginId;
    const before = { recs: this.recs, readOnly: this.readOnly, sets: new Map(this.pendingSets), revokes: new Set(this.pendingRevokes) };
    const prev = this.recs.get(id);
    this.recs = new Map(this.recs); // the rollback puts the earlier map back as it was
    this.recs.set(id, rec);
    this.pendingRevokes.delete(id);
    this.pendingSets.set(id, rec);
    if (!this.save()) {
      this.recs = before.recs; this.readOnly = before.readOnly; this.pendingSets = before.sets; this.pendingRevokes = before.revokes;
      throw notSaved();
    }
    if (!sameRecord(prev, rec)) this.changed(id, 'set', prev);
  }
  /**
   * True when a change can reach the disk now: a read-only store reads its file again and, if it can, the store is written (with what waits for
   * the disk). Asked before an irreversible step that a change must follow (the wipe of a Characters revoke).
   */
  writable(): boolean { return this.save(); }
  // The user asked to be asked again about a denied version: the record stays (what was granted before), the denial goes.
  clearDenied(id: string): void {
    const rec = this.recs.get(id);
    if (!rec || rec.deniedVersion === undefined) return;
    const { deniedVersion: _d, ...rest } = rec;
    this.set(rest);
  }
  // saved: false when the revocation is only in memory (read-only store or failed write); the UI warns then.
  revoke(id: string): { saved: boolean } {
    const prev = this.recs.get(id);
    const had = this.recs.delete(id);
    this.pendingSets.delete(id);
    if (!had && !this.readOnly) return { saved: true };
    this.pendingRevokes.add(id);
    const saved = this.save();
    if (had) this.changed(id, 'revoke', prev);
    return { saved };
  }
  // Writes the store. On a read-only store the file is read again: if it is readable now, this session's sets and revokes
  // are applied on top of its records, the store leaves read-only mode and the result is written. true when persisted.
  save(): boolean {
    if (this.readOnly) {
      const res = readJsonDetailed(this.file, v => isObj(v) && v.version === 1 && isObj(v.plugins), this.io);
      if (res.status === 'busy') return false;
      const merged = new Map<string, GrantRecord>();
      const raw = res.status === 'ok' ? res.value : undefined;
      if (isObj(raw) && isObj(raw.plugins)) {
        for (const [id, r] of Object.entries(raw.plugins)) {
          const rec = cleanRecord(id, r);
          if (rec) merged.set(id, rec);
        }
      }
      for (const id of this.pendingRevokes) merged.delete(id);
      for (const [id, rec] of this.pendingSets) merged.set(id, rec);
      this.recs = merged;
      this.readOnly = false;
    }
    try {
      this.write(this.file, JSON.stringify({ version: 1, plugins: Object.fromEntries(this.recs) }));
      this.pendingSets.clear(); this.pendingRevokes.clear();
      return true;
    } catch (e) { console.warn(`grants: saving failed (${codeOf(e)})`); return false; }
  }
}

/**
 * `channels`: the picks of the channel picker's Save, the one prompt that carries them. `declined` (optional permissions): the new optional items the user
 * switched off before Allow. Only the new optional items of the ask count; any other item it names is ignored, and an unreadable value declines every one.
 * `turnedOn`: the new optional items that start off (STARTS_OFF: `localNetwork`) the user switched on before Allow. An Allow that does not name such an item
 * declines it, whether or not the prompt showed a line for it; `declined` wins over `turnedOn`.
 */
export type Answer = { decision: 'allow' | 'deny'; selected?: number[]; channels?: string[]; declined?: OptionalSet; turnedOn?: OptionalSet };
/**
 * The index the install and update prompts name above "Asks for", as the host resolved it: the official index, or a private
 * source by the name the user gave it (a source no longer in the list by a fixed text, hostui/sourceview.ts). The host decides; a request without one names no
 * index, and the page never falls back to the official index.
 */
export type SourceIndex = { kind: 'official' } | { kind: 'private'; name: string };
/**
 * How one ask is made. `source`, `keep`, `identity` and `sourceIndex` reach the prompter as they are (the "signed" marker, the "Keep <version>"
 * button, what a reviewed update changes about who the plugin is; the Source row: SourceIndex).
 * `recordDeny: false` is an ask that confirms an action the user started (an install, a reviewed update): it is shown even when nothing
 * new is asked, a recorded denial does not answer it, and a Deny (or a prompt that could not be shown) writes nothing.
 * `fresh` (with `recordDeny: false`): nothing of the id is installed (an install: the registry holds no manifest of it), so a grant record
 * there is stale, left by an earlier copy. The ask is an install's (no `previous`, the whole request as the delta, nothing of the record's
 * revocations, narrowing or selection carried over); the stale record decides only the reset.
 * `current`: whether the call still applies. Asked when the queued call begins and again before the wipe and before any write: false
 * answers null with nothing asked, wiped or written (a start of a version an update replaced while it waited in the queue; an update whose
 * preconditions failed while its prompt was open).
 * `builtIn` and `firstPartyExempt` are the caller's verdicts that `requested` reads (the second keeps `chatlogs` only: firstpartyallow.ts).
 * `wasmGain`: the caller's verdict (wasmGainReviewed) that this reviewed update makes outside code possible (`wasm` with a way out). Like a new
 * background, it is never an optional-only ask: a refusal keeps the installed version ("Keep <version>"), where "Not now" would apply the update. No record field.
 * `batch` (permissions window): the ask comes from the start-up run (loader.ts `startAll`) and may join the permissions window; it is forwarded to the
 * prompter as is and nothing here reads it. No record field.
 * `preGrantable`: the loader's guard (pregrant.ts `preGrantable` with the plugin's providers): which pre-grant kinds the prompt's whole grant
 * may leave unasked. Read for a bundled plugin with no stored Deny only; absent: nothing is pre-granted. No record field.
 */
export type GrantAsk = { recordDeny?: boolean; builtIn?: boolean; firstPartyExempt?: boolean; source?: PluginSource; keep?: string; identity?: UpdateIdentity; fresh?: boolean; current?: () => boolean; sourceIndex?: SourceIndex; wasmGain?: boolean; batch?: true; preGrantable?: (whole: Granted) => PreKind[] };
export interface PermissionPrompter {
  /**
   * `delta` is what the request asks beyond the current grant; `requested` the whole manifest request; `previous` the grant (and its version)
   * the plugin had before, absent on an install; `background` the manifest keeps the plugin running with no view; `reset` the rule
   * fires when this is allowed (the plugin could see character names and can now send data out). `source` where the plugin came from (the
   * prompt's "signed" marker), `keep` the installed version a staged update would keep and `identity` what such an update
   * changes about who the plugin is (another author or name, a lookalike one, a copy that is not the marketplace's), when the caller names them.
   * `staged`: the manifest the ask is about, on an ask that confirms an action the user started (`recordDeny: false`: an install, a staged
   * update), whose plugin the registry does not hold yet or holds at another version; the prompt's view is built from it.
   * Optional permissions, each present only when it applies: `optional` the request's optional items (`requested`
   * holds them; those in `delta` get a switch, on by default except the STARTS_OFF ones); `optionalOnly` nothing required is new, so a refusal ("Not now") keeps the plugin running;
   * `resetWhen` the optional origins of `delta` that alone fire `reset`: the reset happens only when one of them stays switched on; `by` who started an ask
   * about optional items of an installed plugin (`allowOptional`): the plugin (permissions.request), or the user (a Privacy switch).
   * `denyRevokes`: the update of a bundled plugin asks for these kinds only, none of which the old grant held; a Deny keeps the
   * plugin running and leaves them revoked (the prompt's lead says so). Absent: a Deny turns the plugin off as before.
   * `batch`: the caller's GrantAsk.batch, forwarded (the prompter may show the ask in the permissions window); absent on every other ask.
   * `preGranted`: the kinds of a bundled plugin that `delta` leaves out although `requested` holds them; the prompt draws no line for them. Absent: none.
   */
  ask(req: {
    plugin: { id: string; name: string; author?: string; version: string }; delta: Granted; providers: Providers;
    requested: Granted; previous?: { version: string; granted: Granted; background?: boolean }; background: boolean; reset: boolean;
    source?: PluginSource; keep?: string; identity?: UpdateIdentity; staged?: ManifestV1;
    /** The index the plugin is installed from or updates from (the prompt's "Source: <name>", and for a private source the not-reviewed line); absent: none is named. */
    sourceIndex?: SourceIndex;
    optional?: OptionalSet; optionalOnly?: true; resetWhen?: string[]; by?: 'user' | 'plugin';
    denyRevokes?: RevokeKind[];
    batch?: true;
    preGranted?: PreKind[];
  }): Promise<Answer>;
}

// A host with no consent UI wired (the default of PluginHost; the product uses UiPrompter, prompts.ts): nothing new is ever granted.
// Nobody sees the prompt, so it is not an answer: ask() fails, which ensureGrant treats as a failed prompt (the plugin stays off, no
// deniedVersion is saved, and a real prompter is asked later).
export class DenyPrompter implements PermissionPrompter {
  async ask(): Promise<{ decision: 'allow' | 'deny'; selected?: number[] }> { throw Object.assign(new Error('no consent UI yet'), { code: 'unavailable' }); }
}

// Test builds only: answers come from a script, and every call is counted.
export class ScriptedPrompter implements PermissionPrompter {
  calls = 0;
  constructor(private readonly answers: Answer[]) {
    if (!TEST_BUILD) throw new Error('ScriptedPrompter exists only in test builds');
  }
  async ask(): Promise<Answer> {
    this.calls++;
    return this.answers[Math.min(this.calls - 1, this.answers.length - 1)] ?? { decision: 'deny' };
  }
}

export function withProviders(req: Granted, providers: Providers): Granted {
  const services: Granted['services'] = {};
  for (const [iface, s] of Object.entries(req.services)) {
    services[iface] = { range: s.range, provider: Object.hasOwn(providers, iface) ? providers[iface].pluginId : null };
  }
  return { ...req, services };
}

// What the plugin gets once req is consented: exactly req (never more), with the selected characters kept from the
// earlier grant when the level did not change, or taken from the user's choice when the level was raised.
function grantFor(current: Granted | undefined, req: Granted, chosen: number[] | undefined): Granted {
  let selected: number[] = [];
  if (req.characters === 'selected') {
    // The user's picker choice wins; without one the earlier selection stays.
    selected = chosen !== undefined
      ? chosen.filter(n => Number.isSafeInteger(n))
      : current && current.characters === 'selected' ? current.selected : [];
  }
  // A provider that is gone right now keeps its earlier grant, so it is not asked again when it comes back.
  const services: Granted['services'] = {};
  for (const [iface, sv] of Object.entries(req.services)) {
    const c = current && Object.hasOwn(current.services, iface) ? current.services[iface] : undefined;
    services[iface] = sv.provider === null && c && c.range === sv.range ? { ...c } : { ...sv };
  }
  return { ...req, services, selected: [...new Set(selected)] };
}

/**
 * The owners whose rows must go when `next` replaces `old`: the ids the plugin may keep seeing (`keep`), 'none' when it sees no character any more, undefined when
 * the plugin loses nothing. A plugin that saw `all` characters and now sees a selection lost every character outside it, not only the ones the user just unticked, so the
 * delete is "every owner not in keep".
 */
export function narrowedKeep(old: Granted | undefined, next: Granted): number[] | 'none' | undefined {
  if (!old || old.characters === 'none' || next.characters === 'all') return undefined;
  if (next.characters === 'none') return 'none';
  const keep = [...new Set(next.selected)];
  if (old.characters === 'selected' && old.selected.every(n => keep.includes(n))) return undefined;
  return keep.length > 0 ? keep : 'none';
}

export type GrantHooks = {
  /** Runs once the grant is decided and before it is stored (the reset's wipe). `prompted`: the user was asked. A throw leaves the plugin off and undecided. */
  wipe?: (prompted: boolean) => void | Promise<void>;
  /**
   * Runs right before `wipe` of a revoke or an Allow: the registry stops the page and the returned promise settles once the page
   * is destroyed, so nothing it writes (an unload handler included) can outlive the wipe. A throw means the wipe does not run.
   */
  beforeWipe?: () => void | Promise<void>;
  /** The selection of a plugin shrinks (prompt, Allow, an update): delete the owned rows of every character not in `keep` ('none': all owned rows) before the record changes; a throw keeps the old record. */
  narrow?: (keep: number[] | 'none') => void | Promise<void>;
  /** A Characters revoke: `rows` (owned rows only, the default) or `file` (the box "Also delete my own data" is ticked), before the record changes. */
  ownerDelete?: (mode: 'rows' | 'file') => void | Promise<void>;
};
/** Options of a Characters revoke; `deleteOwn` is the checkbox (omitted: off). `builtIn` and `firstPartyExempt`: the verdicts `declaredKinds` reads. */
export type RevokeOpts = { deleteOwn?: boolean; builtIn?: boolean; firstPartyExempt?: boolean };

// The items of `offered` (the new optional items an ask showed) that an Allow switched off. No `declined`: none. One written exactly as the host keeps a
// set (exactOptional): those of its items that were offered, so a required, foreign or already granted item it names is ignored. Anything else (not an object,
// a kind that is not a list, a non-canonical or duplicate item, an unknown kind): every offered item, so nothing optional is granted without a readable Allow.
// An offered item that starts off (STARTS_OFF) is also off unless `turnedOn`, read just as strictly, names it: a prompt that shows no line for it, or a page
// that knows nothing of it, cannot grant it.
function switchedOff(answer: { declined?: unknown; turnedOn?: unknown }, offered: OptionalSet): OptionalSet {
  const s = answer.declined === undefined ? {} : exactOptional(answer.declined);
  if (s === null) return offered;
  const on = (answer.turnedOn === undefined ? null : exactOptional(answer.turnedOn)) ?? {};
  return unionSet(intersectSet(s, offered), minusSet(intersectSet(STARTS_OFF, offered), on));
}

// What a grant decision of `m` starts from (ensureGrant and reviewNeeded read it the same way): the record it builds on, the request cut by
// what the user took back and kept narrowed, its delta over the record, whether the reset fires, and whether the plugin would newly keep
// running with no view (`bgNew`: `background` is no field of a grant, so the delta cannot show it).
// Optional permissions: the request adds every optional item the record has not declined (`declined`, read cut to the manifest's
// optional items), so a declined item is never asked for by itself; `optDelta` is the optional part of the delta. `reset` is the reset rule over the whole request
// (what the ask shows and reviewNeeded reads); a decision reads the rule again on the grant it stores, which the switches can make smaller.
function basisOf(store: GrantStore, m: ManifestV1, providers: Providers, fresh: boolean, bundled = false, builtIn = false, firstPartyExempt = false, guard?: (whole: Granted) => PreKind[]) {
  const stored = store.get(m.id);
  // A fresh install over a stale record: asked as an install, the stale record kept only for the reset decision below.
  const rec = fresh ? undefined : stored;
  const provides = (m.contributes.services?.length ?? 0) > 0;
  const revoked = rec?.revoked ?? [];
  // What the user took back is not asked for again by itself: the request is cut by it before the delta.
  const full = stripKinds(withProviders(requested(m, builtIn, firstPartyExempt), providers), revoked);
  const bgKept = m.background === true && !revoked.includes('background');
  // What the record ran in the background (a record written before the field: the same version ran what this manifest asks).
  const prevBackground = rec ? rec.background ?? (rec.version === m.version ? bgKept : false) : false;
  // Characters the user narrowed from `all` stay narrowed for the same manifest: it is not asked again at every start.
  const kept: Granted = rec?.narrowed === true && rec.granted.characters === 'selected' && full.characters === 'all' ? { ...full, characters: 'selected' } : full;
  const optional = optionalOf(m);
  const declined = intersectSet(rec?.declined ?? {}, optional);
  const req = withItems(kept, minusSet(optional, declined));
  const dFull = delta(rec?.granted, req);
  // A bundled plugin is not asked for the pre-grant kinds whose line, drawn from the prompt's whole grant (the request with the new
  // optional items off), says nothing about names. Only the delta loses them: `req` stays whole, so the stored grant holds them. A stored Deny is kept: with one,
  // nothing is stripped, else an update that adds only these kinds would settle silently and drop the Deny with no question.
  const preGranted: PreKind[] = bundled && guard && rec?.deniedVersion === undefined
    ? guard(withoutItems(req, itemsIn(dFull, optional))).filter((k, i, a) => a.indexOf(k) === i && holdsPre(req, k)) : [];
  const d = withoutKinds(dFull, preGranted);
  // The reset rule reads the stored record, a stale one included: what an earlier copy could see decides whether its data is wiped.
  const prev = stored ? { g: stored.granted, provides: stored.provides ?? false, revoked: stored.revoked, sawNames: stored.sawNames } : undefined;
  const reset = needsReset(prev, { g: req, provides });
  // A bundled plugin ships with the app, so running in the background is pre-granted for it (docs/platform-notes.md): no question, whatever an older record stored
  // (a recorded Deny of the same version included). The Privacy toggle still works: a revoked `background` makes bgKept false and the host parks the plugin again.
  return { stored, rec, provides, revoked, bgKept, prevBackground,
    bgNew: bgKept && !prevBackground && !bundled, req, narrowed: kept !== full, d, reset, prev, optional, declined, optDelta: itemsIn(d, optional), preGranted };
}

// null: the plugin must stay disabled (denied escalation). A version that was denied is not asked again; a new version is.
async function ensureGrantNow(store: GrantStore, prompter: PermissionPrompter, m: ManifestV1, providers: Providers, hooks?: GrantHooks, o?: GrantAsk): Promise<Granted | null> {
  const confirm = o?.recordDeny === false; // an install or a reviewed update: always asked, a Deny records nothing
  const gone = (): boolean => { try { return o?.current !== undefined && o.current() !== true; } catch { return true; } };
  if (gone()) return null;
  const { stored, rec, provides, revoked, bgKept, prevBackground, bgNew, req, narrowed, d, reset, prev, optional, declined, optDelta, preGranted } =
    basisOf(store, m, providers, confirm && o?.fresh === true, o?.source === 'bundled', o?.builtIn === true, o?.firstPartyExempt === true, o?.preGrantable);
  // A record from an old version may have no `provides`. The rule: it counts as "did not provide", whatever the current manifest says (a directory edited in
  // place must not hide a provider that was added after the grant). The cost is one wipe, with the host notice, for a legacy record of a plugin that
  // sees names and now provides; the record is rewritten with `provides` at once, so it happens once. Records that carry `provides` are exact.
  const prevProvides = rec ? rec.provides ?? false : false;
  const now = () => new Date().toISOString();
  const flags = (narrow: boolean): Pick<GrantRecord, 'provides' | 'background' | 'narrowed' | 'revoked'> => ({ provides, background: bgKept, ...(narrow ? { narrowed: true } : {}), ...(revoked.length > 0 ? { revoked: [...revoked] } : {}) });
  // The picks stay as long as the grant holds `chatlogs`. For an id on FIRST_PARTY_ALLOWLIST they also stay while the manifest declares `chatlogs` and the grant
  // lacks it: one start where the first-party verdict fails (installed.json busy, a folder that differs) asks nothing and drops `chatlogs`, and the picks must
  // come back with the next Allow. Any other plugin whose request loses `chatlogs` (it gained a way out) loses its picks. getChatChannels reads them only
  // while the grant holds `chatlogs`; revoking `chatlogs` deletes them (revokeNow). A fresh install has no record to take them from.
  const firstPartyId = FIRST_PARTY_ALLOWLIST.has(m.id);
  const declaresChat = firstPartyId && (m.permissions.logs ?? []).includes('chatlogs');
  const picks = (g: Granted): Pick<GrantRecord, 'chatChannels'> =>
    rec?.chatChannels !== undefined && (g.logs.includes('chatlogs') || declaresChat) ? { chatChannels: [...rec.chatChannels] } : {};
  // Optional permissions: what the record keeps declined, the earlier items and `more`, cut to the manifest's optional items, minus what `g` holds.
  const declinedFor = (g: Granted, more: OptionalSet): Pick<GrantRecord, 'declined'> => {
    const s = minusSet(intersectSet(unionSet(declined, more), optional), itemsIn(g, optional));
    return isEmptySet(s) ? {} : { declined: s };
  };
  // The reset follows the grant that is stored, not the request: a switched-off origin does not fire it. Without optional items the grant equals
  // the request up to the character narrowing, which canSendOut does not read, so this is the reset the ask showed.
  const fires = (g: Granted): boolean => needsReset(prev, { g, provides });
  // The wipe comes after the decision and before the new grant is stored: a failed wipe leaves the old record, so the next start tries again.
  const wipe = async (prompted: boolean, reset: boolean): Promise<boolean> => {
    if (gone()) return false;
    if (!reset || !hooks?.wipe) return !gone();
    try { await hooks.wipe(prompted); } catch { console.error('PLUGIN_RESET', 'failed'); return false; }
    return !gone();
  };
  // A decided grant that takes characters away deletes their rows first, in the plugin's database; the old record stays when that fails. The reset deletes
  // the whole file, so it covers this. Compared with the stored record (a fresh install over a stale record included).
  const narrowRows = async (g: Granted, reset: boolean): Promise<boolean> => {
    if (gone()) return false;
    const keep = narrowedKeep(stored?.granted, g);
    if (keep === undefined || !hooks?.narrow || (reset && hooks.wipe)) return !gone();
    try { await hooks.narrow(keep); } catch { console.error('PLUGIN_NARROW', 'failed'); return false; }
    return !gone();
  };
  // After a reset the record is written for good: a state kept in memory only would run the file delete again at the next start.
  const save = (r: GrantRecord, reset: boolean): boolean => {
    if (!reset || !hooks?.wipe) { store.set(r); return true; }
    try { store.setSaved(r); return true; } catch { console.error('PLUGIN_RESET', 'not saved'); return false; }
  };
  // A decided grant: the wipe when the reset fires on it, the row delete, then the record. null when a step failed or the call no longer applies.
  const settle = async (granted: Granted, prompted: boolean, r: GrantRecord): Promise<Granted | null> => {
    const reset = fires(granted);
    if (!(await wipe(prompted, reset)) || !(await narrowRows(granted, reset)) || gone()) return null; // checked again right before the write
    return save(r, reset) ? granted : null;
  };
  if (isEmpty(d) && !bgNew && !confirm) { // nothing new: no question (running in the background with no view is asked like a permission)
    const granted = grantFor(rec?.granted, req, undefined);
    return settle(granted, false, { pluginId: m.id, version: m.version, granted, decidedAt: rec && rec.version === m.version && !rec.deniedVersion ? rec.decidedAt : now(), ...flags(narrowed), ...picks(granted), ...declinedFor(granted, {}) });
  }
  // No previous grant: an install, also a denied install asked again (empty grant) and a re-asked same-version denial.
  const previous = rec && !(isEmpty(rec.granted) && (rec.deniedVersion !== undefined || rec.version === m.version)) ? { version: rec.version, granted: rec.granted, background: prevBackground } : undefined;
  // Only optional items are new (nothing required, no new background), so a refusal is "Not now" and the plugin runs. A reviewed (staged) update
  // is one too, with no "Keep <version>": the new version runs either way, and an installed version that is revoked is not turned off by refusing optional items.
  // An install is not (it is asked as Allow and Deny: a Deny installs nothing). Nor is a staged update reviewed for more than its optional items: one that
  // changes who the plugin is (`identity`), or whose required part fires the reset, keeps "Keep <version>" with the switches, so a refusal never
  // moves the plugin to the new author's version or wipes its data.
  const optionalOnly = isEmpty(withoutItems(d, optDelta)) && !bgNew && o?.wasmGain !== true && !isEmptySet(optDelta)
    && (!confirm || (previous !== undefined && o?.identity === undefined && !fires(withoutItems(req, optDelta))));
  // See docs/platform-notes.md "A Deny of a new kind keeps a bundled plugin running": in the update
  // prompt of a bundled plugin, the revocable kinds the old grant did not hold at all (`DENY_KEEPS`), when they are everything required that is new, are what a Deny
  // leaves revoked: the plugin keeps running with the rest (a consumed service too: the services grant stays unset; a services grant whose entries all have no
  // provider holds none, so its provider appearing is new too). Anything else new (a widened held kind, among them a services grant that holds an entry with a provider
  // and gets another interface, range or provider, Game events or Chat logs, a flag, a quota), an install,
  // a confirming ask, and a Deny that would fire the reset (a Deny never wipes) or delete owned rows (a narrowed Characters grant: a Deny never narrows) keep today's
  // Deny. A record whose denied version is this version never reaches the prompt (it short-circuits below); a newer version is asked, and with a denied version still stored the rule is off, so it gets today's Deny; once Reconsider or Edit permissions clears that denial, the
  // ask is an ordinary update and this rule applies to it like to any other.
  const denyRevokes = ((): RevokeKind[] => {
    if (o?.source !== 'bundled' || confirm || optionalOnly || bgNew || previous === undefined || rec === undefined || rec.deniedVersion !== undefined) return [];
    const required = withoutItems(d, optDelta);
    const kinds = DENY_KEEPS.filter(k => asksKind(required, k) && !holdsKind(rec.granted, k));
    if (kinds.length === 0) return [];
    // The pre-granted kinds are no question either, so the rest drops them before its delta (the stored grant still holds them).
    const rest = withoutKinds(withoutItems(stripKinds(req, kinds, optional), optDelta), preGranted);
    if (!isEmpty(withoutItems(delta(rec.granted, rest), optDelta)) || fires(rest)) return [];
    return narrowedKeep(stored?.granted, grantFor(rec.granted, rest, undefined)) === undefined ? kinds : [];
  })();
  const deny = async (): Promise<Granted | null> => {
    if ((confirm && !optionalOnly) || gone()) return null; // No record for a denied install
    if (optionalOnly) { // no deniedVersion: the plugin keeps what it had, and the new optional items join `declined`
      const granted = grantFor(rec?.granted, withoutItems(req, optDelta), undefined);
      return settle(granted, true, { pluginId: m.id, version: m.version, granted, decidedAt: now(), ...flags(narrowed), ...picks(granted), ...declinedFor(granted, optDelta) });
    }
    if (denyRevokes.length > 0) { // no deniedVersion: the new kinds join `revoked` (Privacy offers them with Allow), the new optional items join `declined`
      const granted = grantFor(rec?.granted, withoutItems(stripKinds(req, denyRevokes, optional), optDelta), undefined);
      return settle(granted, true, {
        pluginId: m.id, version: m.version, granted, decidedAt: now(), provides, background: bgKept, ...(narrowed ? { narrowed: true } : {}),
        revoked: ordered([...revoked, ...denyRevokes]), ...picks(granted), ...declinedFor(granted, optDelta),
      });
    }
    // A Deny keeps the old grant, so its picks are judged on the kept record, not on the denied manifest (whose declaration may differ): kept while the kept grant
    // holds `chatlogs`, or for a first-party id (a Deny of the chat-logs question after a start without the verdict keeps them, unread, as that start did).
    const keptPicks: Pick<GrantRecord, 'chatChannels'> = rec?.chatChannels !== undefined && (rec.granted.logs.includes('chatlogs') || firstPartyId) ? { chatChannels: [...rec.chatChannels] } : {};
    store.set({
      pluginId: m.id, version: rec?.version ?? m.version, granted: rec?.granted ?? emptyGranted(), deniedVersion: m.version, decidedAt: now(),
      provides: prevProvides, background: prevBackground, ...(rec?.narrowed ? { narrowed: true } : {}), // what the kept grant had, not what the denied manifest has
      ...(revoked.length > 0 ? { revoked: [...revoked] } : {}), ...keptPicks, ...(rec?.declined !== undefined ? { declined: rec.declined } : {}), // `declined` as it was
    });
    return null;
  };
  // A refusal of this version short-circuits, unless the required part has nothing new any more: the user refused an older, larger required ask and now only optional items are
  // new (a plugin that moved items from required to optional keeps its version). That gets the optional-only prompt, which keeps what the plugin has.
  const onlyOptionalNew = isEmpty(withoutItems(d, optDelta)) && !bgNew && !isEmptySet(optDelta);
  if (rec?.deniedVersion === m.version && !confirm && !onlyOptionalNew) return null;
  let answer: Answer;
  const offered = itemsIn(req, optional);
  // The reset that only new optional origins fire (the required part alone does not): the prompt shows it while one of them stays switched on.
  const resetWhen = reset && !fires(withoutItems(req, optDelta)) ? optDelta.network ?? [] : [];
  try {
    answer = await prompter.ask({
      plugin: { id: m.id, name: m.name, ...(m.author !== undefined ? { author: m.author } : {}), version: m.version }, delta: d, providers,
      requested: req, ...(previous ? { previous } : {}), background: bgKept, reset,
      ...(o?.source !== undefined ? { source: o.source } : {}), ...(o?.keep !== undefined && !optionalOnly ? { keep: o.keep } : {}), // "Keep <version>" is not the only way out of an optional-only ask
      ...(o?.identity !== undefined ? { identity: o.identity } : {}), ...(confirm ? { staged: m } : {}), ...(o?.sourceIndex !== undefined ? { sourceIndex: o.sourceIndex } : {}),
      ...(isEmptySet(offered) ? {} : { optional: offered }), ...(optionalOnly ? { optionalOnly: true as const } : {}), ...(resetWhen.length > 0 ? { resetWhen } : {}),
      ...(denyRevokes.length > 0 ? { denyRevokes: [...denyRevokes] } : {}), ...(o?.batch === true ? { batch: true as const } : {}),
      ...(preGranted.length > 0 ? { preGranted: [...preGranted] } : {}),
    });
  } catch (e) {
    // The prompt itself failed: that is not the user's answer. No deniedVersion, so the next start asks again.
    console.warn(`grants: prompter failed (${codeOf(e)})`);
    return null;
  }
  if (answer.decision !== 'allow') return deny();
  const off = switchedOff(answer, optDelta);
  const asked = withoutItems(req, off);
  // "Allow for selected characters only" on a request for all characters: the plugin gets the chosen ones.
  const narrow = answer.selected !== undefined && req.characters === 'all';
  const granted = grantFor(rec?.granted, narrow ? { ...asked, characters: 'selected' } : asked, answer.selected);
  return settle(granted, true, { pluginId: m.id, version: m.version, granted, decidedAt: now(), ...flags(narrowed || narrow), ...picks(granted), ...declinedFor(granted, off) });
}

/**
 * API 1.30.0: whether a plugin of manifest `m` has a way out (`canSendOut`) with every optional item on, declined or not: the WebAssembly line's
 * "could run code it did not ship with" and the review of a gain (wasmGainReviewed) read it. It may overstate what the grant holds and never understates it.
 */
export const wasmReach = (m: ManifestV1): boolean => canSendOut(declaredReach(m), (m.contributes.services?.length ?? 0) > 0);

/**
 * Everything `m` declares, its required part (`requested`) with every optional item on: what it could hold at this version whatever the user switches.
 * wasmReach reads it, and so does the API 1.33.0 egress attestation (egress-attest.ts).
 */
export const declaredReach = (m: ManifestV1): Granted => withItems(requested(m), optionalOf(m));

/**
 * An update from `installed` to `next` makes outside code possible: `next` has `wasm` and a way out
 * (wasmReach), and `installed` did not have both. That covers turning `wasm` on with a way out, and a way out added to a version that had `wasm` without one (a
 * provided service, a server back after a version without it), so two silent steps never add up to it. Both versions with `wasm` and a way out: false. Read from
 * the two manifests only (the staged and the registered one), never from the grant record: no record field. No installed manifest: false (an install is asked anyway).
 * Not reviewed (no record field marks it; the copy is the user's own act): a manual or Developer-folder copy that gains it, as there is no staged
 * manifest; when a loader ask of such a copy opens for another reason, its WebAssembly line is not marked new (prompts.ts productPromptView reads `staged`).
 */
export const wasmGainReviewed = (next: ManifestV1, installed: ManifestV1 | undefined): boolean =>
  next.wasm === true && wasmReach(next) && installed !== undefined && !(installed.wasm === true && wasmReach(installed));

/**
 * Whether an update to `m` needs the user's review before its files are used: its request (cut by what the user took back, kept narrowed)
 * asks for more than the plugin's current grant, allowing it would fire the reset, or it would newly keep running in the background with no
 * view. Read exactly as the next ensureGrant reads it. With `installed` (the registered manifest) also when it makes outside code
 * possible (`wasm` with a way out, which `installed` did not have: wasmGainReviewed).
 */
export function reviewNeeded(store: GrantStore, m: ManifestV1, providers: Providers, builtIn = false, firstPartyExempt = false, installed?: ManifestV1): boolean {
  const b = basisOf(store, m, providers, false, false, builtIn, firstPartyExempt);
  return !isEmpty(b.d) || b.reset || b.bgNew || wasmGainReviewed(m, installed);
}

// Calls are queued per (store, plugin id): each runs with its own manifest and providers against the record the earlier
// call saved. Identical requests still prompt once (the later run sees an empty delta or deniedVersion).
const queues = new WeakMap<object, Map<string, Promise<unknown>>>();
function queued<T>(store: object, id: string, work: () => Promise<T>): Promise<T> {
  let byId = queues.get(store);
  if (!byId) queues.set(store, byId = new Map());
  const map = byId;
  const prev = map.get(id) ?? Promise.resolve();
  const run = prev.then(work, work);
  map.set(id, run);
  const clear = () => { if (map.get(id) === run) map.delete(id); };
  run.then(clear, clear);
  return run;
}
export function ensureGrant(store: GrantStore, prompter: PermissionPrompter, m: ManifestV1, providers: Providers, hooks?: GrantHooks, o?: GrantAsk): Promise<Granted | null> {
  return queued(store, m.id, () => ensureGrantNow(store, prompter, m, providers, hooks, o));
}

/** Whether a grant change of the plugin is queued or running (a prompt may be open): a plain update is not applied under it. */
export function grantPending(store: object, id: string): boolean {
  return queues.get(store)?.has(id) === true;
}

// The user takes one part of a grant back. The record keeps the rest, lists the kind in `revoked`, and a later start asks nothing about
// it. Only Characters wipes (the reset's filter; `hooks.wipe` runs once, before the record changes, and a throw leaves the record as it was; the page was
// stopped for the wipe, so the registry starts the plugin again).
// The change must reach the disk: one kept in memory only would come back at the next start with no question. A store that cannot
// be written (read-only since a busy read at start, or a failing write) refuses it `unavailable` (`isNotSaved`) before the teardown and the wipe;
// a write that fails after the wipe refuses it too, and the record stays as it was.
async function revokeNow(store: GrantStore, m: ManifestV1, kind: RevokeKind, hooks?: GrantHooks, opts?: RevokeOpts): Promise<void> {
  if (!declaredKinds(m, opts?.builtIn === true, opts?.firstPartyExempt === true).includes(kind)) throw coded('bad_params', 'kind');
  const rec = store.get(m.id);
  if (!rec) throw coded('not_found', 'no grant');
  if (rec.revoked?.includes(kind)) return; // already revoked: nothing to change, nothing to wipe again
  if (kind === 'characters' && (hooks?.wipe || hooks?.ownerDelete)) {
    if (!store.writable()) throw notSaved();
    await hooks.beforeWipe?.();
    // The owned rows go (box off), or the whole database file (box on), before the reset's filter of storage.json and the partition; a throw leaves the record as it was.
    if (hooks.ownerDelete) await hooks.ownerDelete(opts?.deleteOwn === true ? 'file' : 'rows');
    await hooks.wipe?.(true);
  }
  const revoked = ordered([...(rec.revoked ?? []), kind]);
  const { chatChannels: _picks, ...noPicks } = rec; // revoking `chatlogs` ends the picks: Allow starts with none
  // R-K: the optional items of the kind and `declined` stay as they are.
  store.setSaved({ ...(kind === 'chatlogs' ? noPicks : rec), granted: stripKind(rec.granted, kind, optionalOf(m)), revoked, ...(kind === 'background' ? { background: false } : {}) });
}
export function revokeGrant(store: GrantStore, m: ManifestV1, kind: RevokeKind, hooks?: GrantHooks, opts?: RevokeOpts): Promise<void> {
  return queued(store, m.id, () => revokeNow(store, m, kind, hooks, opts));
}

/**
 * The plugin's record is deleted in the plugin's queue, so after every grant change of it that is queued or running
 * has ended. A Characters revoke still waiting on its wipe would otherwise write the record back for an uninstalled id, and a reinstall of the
 * same id would start with it and no question. `saved` as `GrantStore.revoke` answers it.
 */
export function forgetGrant(store: Pick<GrantStore, 'revoke'>, id: string): Promise<{ saved: boolean }> {
  return queued(store, id, async () => store.revoke(id));
}

/** The channels the user picked for the plugin; none once the grant no longer holds `chatlogs`. */
export function getChatChannels(store: Pick<GrantStore, 'get'>, id: string): string[] {
  const rec = store.get(id);
  return rec?.granted.logs.includes('chatlogs') === true ? [...(rec.chatChannels ?? [])] : [];
}

/** The user's picks replace the old ones. They must reach the disk: a failed write refuses them `unavailable` and changes nothing. */
export function setChatChannels(store: GrantStore, id: string, list: readonly string[]): Promise<void> {
  return queued(store, id, async () => {
    const picks = cleanPicks(list);
    if (picks === null) throw coded('bad_params', 'channels');
    const rec = store.get(id);
    if (rec?.granted.logs.includes('chatlogs') !== true) throw coded('not_found', 'no grant');
    const { chatChannels: _old, ...rest } = rec;
    store.setSaved({ ...rest, ...(picks.length > 0 ? { chatChannels: picks } : {}) });
  });
}

/** `fn` runs after a change of the picks a plugin reads, whatever made it: the picker, a revoke, an update that drops `chatlogs`, an uninstall. */
export function watchChatChannels(store: GrantStore, fn: (pluginId: string) => void): void {
  store.onChange((id, _kind, prev) => {
    const before = prev !== undefined && prev.granted.logs.includes('chatlogs') ? prev.chatChannels ?? [] : [];
    const now = getChatChannels(store, id);
    if (before.length !== now.length || before.some((c, i) => c !== now[i])) fn(id);
  });
}

// Asks again, through the prompter, for exactly the revoked kinds named. Allowed: they are granted. Denied (or no longer revoked): the record
// is not touched, so the part stays revoked and the plugin keeps running as before; a user-started re-ask never takes the turn-off path of a denied
// escalation (no deniedVersion). A reset that fails also leaves the record alone and answers 'kept'; the page was stopped for it, so the registry
// starts the plugin again and the wipe tells the user. A prompter that fails to ask throws `unavailable`.
async function allowNow(store: GrantStore, prompter: PermissionPrompter, m: ManifestV1, providers: Providers, kinds: RevokeKind[], hooks?: GrantHooks, builtIn = false, firstPartyExempt = false): Promise<'granted' | 'kept'> {
  const rec = store.get(m.id);
  if (!rec) throw coded('not_found', 'no grant');
  const declared = declaredKinds(m, builtIn, firstPartyExempt);
  const want = ordered(kinds.filter(k => (rec.revoked ?? []).includes(k) && declared.includes(k)));
  if (want.length === 0) return 'granted'; // nothing of it is revoked
  const left = (rec.revoked ?? []).filter(k => !want.includes(k));
  // The grant as it stands plus exactly the parts asked: nothing else (a denied escalation stays denied). R-K: only the required items of those kinds; the
  // optional ones and `declined` stay as they are, `declined` cut to the manifest's optional items (an entry for an item it now requires would drop it again).
  const optional = optionalOf(m);
  const req = takeKinds(rec.granted, withProviders(requested(m, builtIn, firstPartyExempt), providers), want, optional);
  const d = delta(rec.granted, req);
  const bg = want.includes('background');
  const provides = (m.contributes.services?.length ?? 0) > 0;
  const prevProvides = rec.provides ?? false;
  const reset = needsReset({ g: rec.granted, provides: prevProvides, revoked: rec.revoked, sawNames: rec.sawNames }, { g: req, provides });
  let answer: Answer;
  try {
    answer = await prompter.ask({
      plugin: { id: m.id, name: m.name, ...(m.author !== undefined ? { author: m.author } : {}), version: m.version }, delta: d, providers, requested: req,
      previous: { version: rec.version, granted: rec.granted, background: rec.background === true }, background: bg || (m.background === true && !left.includes('background')), reset,
    });
  } catch (e) {
    console.warn(`grants: prompter failed (${codeOf(e)})`);
    throw coded('unavailable', 'the permission question could not be asked');
  }
  if (answer.decision !== 'allow') return 'kept';
  const narrow = answer.selected !== undefined && req.characters === 'all' && want.includes('characters');
  const granted = grantFor(rec.granted, narrow ? { ...req, characters: 'selected' } : req, want.includes('characters') ? answer.selected : undefined);
  if (reset && hooks?.wipe) {
    try { await hooks.beforeWipe?.(); await hooks.wipe(true); } catch { console.error('PLUGIN_RESET', 'failed'); return 'kept'; }
  } else if (want.includes('characters') && hooks?.narrow) {
    // The pick can be smaller than what the plugin saw before; the hook stops the page itself. A failed delete keeps the old record.
    const keep = narrowedKeep(rec.granted, granted);
    if (keep !== undefined) { try { await hooks.narrow(keep); } catch { console.error('PLUGIN_NARROW', 'failed'); return 'kept'; } }
  }
  const { revoked: _r, declined: wasDeclined, ...rest } = rec;
  const declined = intersectSet(wasDeclined ?? {}, optional);
  const next: GrantRecord = {
    ...rest, granted, decidedAt: new Date().toISOString(), ...(reset ? { provides } : {}), ...(bg ? { background: true } : {}), ...(narrow ? { narrowed: true } : {}),
    ...(left.length > 0 ? { revoked: left } : {}), ...(isEmptySet(declined) ? {} : { declined }),
  };
  if (reset && hooks?.wipe) { try { store.setSaved(next); } catch { console.error('PLUGIN_RESET', 'not saved'); return 'kept'; } } // the reset is not repeated at the next start
  else store.set(next);
  return 'granted';
}
export function allowGrant(store: GrantStore, prompter: PermissionPrompter, m: ManifestV1, providers: Providers, kinds: RevokeKind[], hooks?: GrantHooks, builtIn = false, firstPartyExempt = false): Promise<'granted' | 'kept'> {
  return queued(store, m.id, () => allowNow(store, prompter, m, providers, kinds, hooks, builtIn, firstPartyExempt));
}

// Optional permissions: the items a call names. Each must be one of the manifest's optional items, written as the host keeps it
// (canonical, no duplicate, no other kind, `notifications` only as true), and at least one must be named; anything else is bad_params, before any prompt or write.
function namedItems(m: ManifestV1, items: unknown): OptionalSet {
  const set = exactOptional(items);
  if (set === null || isEmptySet(set) || !isEmptySet(minusSet(set, optionalOf(m)))) throw coded('bad_params', 'items');
  return set;
}

// The record an optional-item call acts on, read inside the plugin's queue: the record of `m`'s very version, of a plugin that runs. A record with a deniedVersion
// is a plugin a refused escalation turned off (or kept at an older grant while it stays off): not_permitted, so no item is added beside what the refused version
// would have changed. Another version is not_found: the call was made for a manifest an update replaced while it waited, and its items may be required,
// gone or new in the record's version. A running plugin's record never holds a deniedVersion: every grant decision that runs it writes none.
function liveRecord(store: GrantStore, m: ManifestV1): GrantRecord {
  const rec = store.get(m.id);
  if (!rec) throw coded('not_found', 'no grant');
  if (rec.deniedVersion !== undefined) throw coded('not_permitted', 'the plugin is off');
  if (rec.version !== m.version) throw coded('not_found', 'no grant for this version');
  return rec;
}

// Allow optional items later (a Privacy switch, or permissions.request after a gesture): one optional-only prompt for the items not granted yet; when every
// one is granted already, 'granted' with no question. Allow grants the items left switched on and takes them out of `declined` ('kept' when none is left on);
// "Not now" answers 'kept' and the items join `declined`; the plugin keeps running either way, and nothing else of the grant changes. A refusal (Not now, or
// Allow with every switch off) changes `declined` only: no wipe, whatever the record says (a legacy record without `provides` would fire the reset on the unchanged
// grant). The reset is read on the final grant: when it fires, the page is stopped and wiped before the record is saved for good, and a failed wipe or
// save answers 'kept' with the record as it was (the registry starts the plugin again). A prompter that fails to ask throws `unavailable` and changes
// nothing. The call acts on a live record only (liveRecord), and a record that changed while the prompt was open (a write outside the queue) is not written
// over: 'kept', checked after the answer and again after the wipe.
async function allowOptionalNow(store: GrantStore, prompter: PermissionPrompter, m: ManifestV1, providers: Providers, items: OptionalSet, hooks: GrantHooks | undefined, by: 'user' | 'plugin'): Promise<'granted' | 'kept'> {
  const asked = namedItems(m, items);
  const rec = liveRecord(store, m);
  const moved = (): boolean => store.get(m.id) !== rec;
  const optional = optionalOf(m);
  const want = minusSet(asked, itemsIn(rec.granted, optional));
  if (isEmptySet(want)) return 'granted';
  const req = withItems(rec.granted, want);
  const provides = (m.contributes.services?.length ?? 0) > 0;
  const prev = { g: rec.granted, provides: rec.provides ?? false, revoked: rec.revoked, sawNames: rec.sawNames };
  const fires = (g: Granted): boolean => needsReset(prev, { g, provides });
  const reset = fires(req);
  const resetWhen = reset && !fires(rec.granted) ? want.network ?? [] : [];
  let answer: Answer;
  try {
    answer = await prompter.ask({
      plugin: { id: m.id, name: m.name, ...(m.author !== undefined ? { author: m.author } : {}), version: m.version }, delta: delta(rec.granted, req), providers, requested: req,
      previous: { version: rec.version, granted: rec.granted, background: rec.background === true }, background: m.background === true && !(rec.revoked ?? []).includes('background'), reset,
      optional: itemsIn(req, optional), optionalOnly: true, by, ...(resetWhen.length > 0 ? { resetWhen } : {}),
    });
  } catch (e) {
    console.warn(`grants: prompter failed (${codeOf(e)})`);
    throw coded('unavailable', 'the permission question could not be asked');
  }
  if (moved()) return 'kept';
  const off = answer.decision !== 'allow' ? want : switchedOff(answer, want);
  const on = minusSet(want, off);
  const granted = withItems(rec.granted, on);
  const declined = minusSet(unionSet(intersectSet(rec.declined ?? {}, optional), off), itemsIn(granted, optional));
  const { declined: _was, ...rest } = rec;
  const andDeclined = (r: GrantRecord): GrantRecord => isEmptySet(declined) ? r : { ...r, declined };
  if (isEmptySet(on)) { store.set(andDeclined(rest)); return 'kept'; } // a refusal: the grant, `provides` and decidedAt stay as they were
  const resetNow = fires(granted);
  if (resetNow && hooks?.wipe) {
    try { await hooks.beforeWipe?.(); await hooks.wipe(true); } catch { console.error('PLUGIN_RESET', 'failed'); return 'kept'; }
    if (moved()) return 'kept';
  }
  const next = andDeclined({ ...rest, granted, decidedAt: new Date().toISOString(), ...(resetNow ? { provides } : {}) });
  if (resetNow && hooks?.wipe) { try { store.setSaved(next); } catch { console.error('PLUGIN_RESET', 'not saved'); return 'kept'; } } // the reset is not repeated at the next start
  else store.set(next);
  return 'granted';
}
export function allowOptional(store: GrantStore, prompter: PermissionPrompter, m: ManifestV1, providers: Providers, items: OptionalSet, hooks?: GrantHooks, by: 'user' | 'plugin' = 'plugin'): Promise<'granted' | 'kept'> {
  return queued(store, m.id, () => allowOptionalNow(store, prompter, m, providers, items, hooks, by));
}

// Switch optional items off (Privacy): they leave the grant and join `declined`, with no question and no wipe (taking a way out away never triggers the reset wipe). The change
// must reach the disk (as a revoke): a store that cannot be written refuses it `unavailable` (`isNotSaved`) and nothing changes. A live record only
// (liveRecord): a stale call never strips an item the record's version requires.
async function declineOptionalNow(store: GrantStore, m: ManifestV1, items: OptionalSet): Promise<void> {
  const asked = namedItems(m, items);
  const rec = liveRecord(store, m);
  const declined = unionSet(intersectSet(rec.declined ?? {}, optionalOf(m)), asked);
  store.setSaved({ ...rec, granted: withoutItems(rec.granted, asked), declined, decidedAt: new Date().toISOString() });
}
export function declineOptional(store: GrantStore, m: ManifestV1, items: OptionalSet): Promise<void> {
  return queued(store, m.id, () => declineOptionalNow(store, m, items));
}
