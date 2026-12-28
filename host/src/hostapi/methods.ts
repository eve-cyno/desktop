// The host methods of API 1.0. Each `pick` builds a fresh object from type-checked fields: plugin input is never spread.
import type { GamelogLine, NetworkDenialReason, ThemeInfo } from '@eve-cyno/plugin-api';
import { IMPLEMENTED, IMPLEMENTED_LOG_KINDS, capabilities } from '../namespaces';
import type { Dispatcher, CallCtx } from './registry';
import { fail } from './registry';
import { pickEsiQuery } from './esiquery';
import type { EsiQuery } from './esiquery';
import { forgetStorage, storageFor } from '../storage';
import type { Contributions } from '../contributions';
import { MAX_LINES } from '../tiles';
import { isDisplayText } from '../manifest';
import type { GestureAct, ServiceBroker } from '../services';
import { VaultCache } from '../vaultcache';
import { TailLease } from '../taillease';
import type { GroupsStore } from '../groups';
import { byOrder, idsByOrder } from '../characters/order';
import type { ClipboardService } from '../clipboard';
import { grantable } from '../gesture';
import type { GestureCredits, GrantTicket } from '../gesture';

const MAX_PATH = 1024;
const MAX_KIND = 64, LOOKUP_MAX_IDS = 1000;
const LOOKUP_FIELDS: ReadonlySet<string> = new Set(['kind', 'characterId', 'corporationId', 'ids']);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (raw: unknown): Record<string, unknown> => {
  if (!isObj(raw)) throw fail('bad_params', 'params must be an object');
  return raw;
};
const none = (): Record<string, never> => ({});

const WAYPOINT_FIELDS: ReadonlySet<string> = new Set(['characterId', 'destinationId', 'clearOtherWaypoints', 'addToBeginning']);
const WAYPOINT_SCOPE = 'esi-ui.write_waypoint.v1';   // cynod's own check, WaypointScope in broker.go, is the one that counts

const WAYPOINTS_FIELDS: ReadonlySet<string> = new Set(['characterIds', 'destinationIds', 'clearOtherWaypoints']);
const WAYPOINTS_MAX_CHARACTERS = 20, WAYPOINTS_MAX_DESTINATIONS = 50, WAYPOINTS_MAX_CALLS = 200;
type WaypointsEntry = { characterId: number; ok: true } | { characterId: number; ok: false; code: 'not_permitted' | 'rate_limited' | 'unavailable' | 'failed'; message: string; sent: number };
/** What a plugin sees of one failed ESI write: a fixed text per class, never the sidecar's own words (they can hold ids). */
function waypointFailure(raw: unknown): { code: 'not_permitted' | 'rate_limited' | 'unavailable' | 'failed'; message: string } {
  switch (raw) {
    case 'scope_missing': return { code: 'not_permitted', message: `character has not granted ${WAYPOINT_SCOPE}; re-authorise it` };
    case 'rate_limited': return { code: 'rate_limited', message: 'ESI is busy; send again' };
    case 'unknown_character': return { code: 'unavailable', message: 'character is no longer in the vault' };
    case 'sidecar_down': case 'keychain_unavailable': case 'sso_unavailable': case 'invalid_grant': case 'invalid_token': case 'timeout':
      return { code: 'unavailable', message: 'service unavailable' };
    default: return { code: 'failed', message: 'ESI did not take the waypoint' };
  }
}

const KILL_PAGE = /^https:\/\/zkillboard\.com\/kill\/\d{1,12}\/?$/;

// cynod gives each (plugin, character) 20 ESI tokens and refills one a second (broker budget); a long route spends them at once, so a rate_limited answer is waited out
// (one token is back after a second) and the same waypoint tried again, at most twice. A paused plugin (too many ESI errors) stays rate_limited and ends that character.
const WAYPOINT_RETRIES = 2, WAYPOINT_RETRY_MS = 1100;

export type CoreDeps = {
  /** Waits `ms` (default: a timer). The waypoint retries use it; selftests pass a no-op. */
  pause?: (ms: number) => Promise<void>;
  /** Registers `test.report` too (test builds only). */
  testBuild: boolean;
  /** Opens a URL in the user's browser. Without it `host.openLink` is `unavailable`. */
  openLink?: (url: string) => Promise<void>;
  /**
   * `characters.open` (API 1.17.0): shows the main window, then the Characters page focused on `focus` (none: the page alone) or the re-authorisation dialog of
   * `reauth`. The ids come from the picked params, after the grant and vault checks; `pluginId` is the caller (the dialog names the plugin that asked, and its round
   * is not pinned as the user's own). Without it the call is `unavailable`.
   */
  openCharacters?: (o: { focus?: number; reauth?: number }, pluginId: string) => void;
  /** The main pages' gesture credits, the store of OsServices. Without them `esi.setWaypoint` is `not_permitted`. */
  mainCredits?: () => GestureCredits;
  /** Whether the plugin comes from the built-in source (the `data` part of `host.capabilities`; same rule as the Dispatcher's). */
  builtIn?: (pluginId: string) => boolean;
  /** The registry's first-party verdict (the `chat` and `data` parts of `host.capabilities`; same rule as the Dispatcher's) and the `firstParty` mark of the `services.call` attestation. Nothing else reads it. */
  firstPartyExempt?: (pluginId: string) => boolean;
  onReport(pluginId: string, report: Record<string, string>): void;
  /** Sidecar events (`gamelog.line`). */
  cynodEvents: { on(event: string, fn: (data: unknown) => void): unknown };
  /** Electron's userData: plugin storage lives under <userData>/plugins/<id>/. */
  userData: string;
  /** commands, settings, status and tile (the plugin host feeds it manifests and the page's event channel). */
  contributions: Contributions;
  /** Inter-plugin services (`services.call`, `services.result`, and the `services` part of `host.capabilities`). */
  services: ServiceBroker;
  /** The vault cache shared with the other consumers of vault names (default: one of its own). */
  vault?: VaultCache;
  /** The tail count shared with the other streams (`logs`, later `gamelog`); default: one of its own that asks the sidecar of the last caller. */
  lease?: TailLease;
  /** The user's character groups (host data); without it `characters.groups` answers an empty list. */
  groups?: GroupsStore;
  /** The user's order of the characters: `characters.list` and the ids of `characters.groups` come in this order. Same ids, same shape; without it the vault's order. */
  characterOrder?: () => readonly number[];
  /** The portrait fetcher (`characters.portrait`, API 1.7.0); without it the call answers null. */
  portraits?: { get(characterId: number): Promise<string | null> };
  /** Clipboard watching; without it `clipboard.subscribe` answers `unavailable`. */
  clipboard?: ClipboardService;
  /** `notifications.show`: files a plugin's notification (the plugin id is the caller's own). `rate_limited` comes back as an error answer. */
  notify?: (pluginId: string, p: { title: string; body?: string; severity?: 'normal' | 'attention' | 'alert' }) => { id: string; muted: boolean } | { error: 'rate_limited' };
  /** `theme.get`: the host theme as this plugin sees it (the plugin id is the caller's own). Without it `theme.get` answers `unavailable`. */
  theme?: (pluginId: string) => ThemeInfo;
  /** `host.networkDenial`: why the plugin's proxy last refused this origin, or null (EgressHost.networkDenial). Without it the call answers `unavailable`. */
  networkDenial?: (pluginId: string, origin: string) => Promise<NetworkDenialReason | null>;
  /** `OsServices.begin`: lets a method that awaits before it registers see that its page went away meanwhile (default: never stale). */
  begin?: (pluginId: string, pageId: string) => { stale(): boolean };
};

// The characters this plugin may see: the vault, narrowed to the selected ones. `characters: 'none'` never gets here
// (the namespace is not granted), but fail closed anyway.
export function allows(ctx: CallCtx): (id: number) => boolean {
  const g = ctx.granted;
  if (g.characters === 'all') return () => true;
  if (g.characters === 'selected') { const s = new Set(g.selected); return id => s.has(id); }
  return () => false;
}

type VaultChar = { id: number; name: string };
async function allowedCharacters(ctx: CallCtx, order: readonly number[] = []): Promise<{ id: number; name: string }[]> {
  const ok = allows(ctx);
  const list = await ctx.cynod.call<VaultChar[]>('vault.list');
  // Only id and name: no owner hash, no scopes. In the user's order, the vault's for a character the order does not list.
  return byOrder(list.filter(c => ok(c.id)).map(c => ({ id: c.id, name: c.name })), c => c.id, order);
}

export type CoreHandle = {
  /** The plugin is stopped or unloaded: all its pages' subscriptions end and its storage is flushed. */
  forget(pluginId: string): void;
  /** One page of a plugin is gone (an overlay page): its subscriptions end, the plugin's other pages keep theirs. */
  forgetPage(pluginId: string, pageKey: string): void;
  /** Whether any page of the plugin holds a subscription (it is not idle). */
  holds(pluginId: string): boolean;
};

export function registerCoreMethods(d: Dispatcher, deps: CoreDeps): CoreHandle {
  d.register({
    name: 'host.capabilities', feature: 'host', pick: none,
    run: async ctx => capabilities(ctx.granted, IMPLEMENTED, deps.services.available(ctx.manifest, ctx.granted), ctx.manifest, deps.builtIn?.(ctx.manifest.id) === true,
      deps.firstPartyExempt?.(ctx.manifest.id) === true),
  });

  d.register({
    name: 'theme.get', feature: 'theme', pick: none,
    run: async ctx => {
      if (!deps.theme) throw fail('unavailable', 'theme is not available');
      return deps.theme(ctx.manifest.id);
    },
  });

  d.register({
    name: 'characters.list', feature: 'characters', pick: none,
    run: ctx => allowedCharacters(ctx, deps.characterOrder?.() ?? []),
  });

  // API 1.7.0: a portrait as a data: URL, for the characters this plugin may see (the same rule and the same `not_found` as esi.get and characters.list). Needs only the `characters` grant.
  d.register({
    name: 'characters.portrait', feature: 'characters',
    pick(raw) {
      const r = obj(raw);
      for (const k of Object.keys(r)) if (k !== 'characterId') throw fail('bad_params', `unknown field ${k}`);
      if (typeof r.characterId !== 'number' || !Number.isSafeInteger(r.characterId)) throw fail('bad_params', 'characterId must be an integer');
      return { characterId: r.characterId };
    },
    async run(ctx, p) {
      const notFound = fail('not_found', 'character');
      if (!allows(ctx)(p.characterId)) throw notFound;
      if (!(await allowedCharacters(ctx)).some(c => c.id === p.characterId)) throw notFound;
      return (await deps.portraits?.get(p.characterId)) ?? null;
    },
  });

  // API 1.17.0: the host's Characters page, focused on one character, or that character's re-authorisation dialog (to add the scopes granted later). The main page's,
  // one user gesture per call: every refusal comes before the credit goes (has first, consume last, as esi.setWaypoint). A character this plugin may not see and one
  // the vault does not hold are one answer (`not_found`, as esi.get). The host is told the picked id only; the reply is `true` and says nothing about the vault.
  // The host records the asking plugin (`ctx.manifest.id`, never a parameter) beside the dialog; that re-authorisation also adds the plugin's
  // granted per-character scopes (the registry's perCharacter) that the character lacks, unpinned. A plugin with none gets the round it got before.
  // Read scopes only: write_fittings is turned on by the user in Settings > Characters alone (hostui/characters.ts).
  d.register({
    name: 'characters.open', feature: 'characters',
    pick(raw) {
      if (raw === undefined || raw === null) return {};
      const r = obj(raw);
      for (const k of Object.keys(r)) if (k !== 'characterId' && k !== 'reauth') throw fail('bad_params', `unknown field ${k}`);
      const out: { characterId?: number; reauth?: boolean } = {};
      if (r.characterId !== undefined) {
        if (typeof r.characterId !== 'number' || !Number.isSafeInteger(r.characterId)) throw fail('bad_params', 'characterId must be an integer');
        out.characterId = r.characterId;
      }
      if (r.reauth !== undefined) {
        if (typeof r.reauth !== 'boolean') throw fail('bad_params', 'reauth must be a boolean');
        out.reauth = r.reauth;
      }
      if (out.reauth === true && out.characterId === undefined) throw fail('bad_params', 'reauth needs characterId');
      return out;
    },
    async run(ctx, p) {
      const notFound = fail('not_found', 'character');
      const noGesture = fail('not_permitted', 'no user gesture');
      if ((ctx.page?.key ?? 'main') !== 'main') throw fail('not_permitted', 'the Characters page belongs to the main page');
      if (deps.openCharacters === undefined) throw fail('unavailable', 'no Characters page here');
      const id = p.characterId;
      if (id !== undefined && !allows(ctx)(id)) throw notFound;
      const credits = deps.mainCredits?.();
      if (credits?.has(ctx.manifest.id) !== true) throw noGesture;
      if (id !== undefined && !(await allowedCharacters(ctx)).some(c => c.id === id)) throw notFound;
      if (!credits.consume(ctx.manifest.id)) throw noGesture;
      deps.openCharacters(id === undefined ? {} : p.reauth === true ? { reauth: id } : { focus: id }, ctx.manifest.id);
      return true as const;
    },
  });

  // Groups are host data; the plugin sees each one narrowed to the characters it may see (and the vault holds). Ids only, never names.
  // A group with no allowed member is omitted, so a plugin cannot tell that a group it may not see exists.
  d.register({
    name: 'characters.groups', feature: 'characters', pick: none,
    async run(ctx) {
      const groups = deps.groups?.list() ?? [];
      if (groups.length === 0) return [];
      const visible = new Set((await allowedCharacters(ctx)).map(c => c.id));
      const order = deps.characterOrder?.() ?? [];
      return groups.map(g => ({ id: g.id, name: g.name, characterIds: idsByOrder(g.characterIds.filter(n => visible.has(n)), order) })).filter(g => g.characterIds.length > 0);
    },
  });

  d.register({
    name: 'esi.get', feature: 'esi',
    pick(raw) {
      const r = obj(raw);
      if (typeof r.characterId !== 'number' || !Number.isSafeInteger(r.characterId)) throw fail('bad_params', 'characterId must be an integer');
      if (typeof r.path !== 'string' || r.path.length > MAX_PATH) throw fail('bad_params', 'path must be a string');
      const out: { characterId: number; path: string; query?: EsiQuery } = { characterId: r.characterId, path: r.path };
      // API 1.10.0: shape only, the broker owns the allow-list of keys and values and builds the query string. API 1.34.0:
      // strings only on the keys the broker declares strings for the route (esiquery.ts), with the broker's limits.
      const q = pickEsiQuery(r.path, r.query);
      if (q !== undefined) out.query = q;
      return out;
    },
    async run(ctx, p) {
      // Outside the allowed set and unknown to the vault are one answer: a plugin cannot tell which characters exist.
      const notFound = fail('not_found', 'character');
      if (!allows(ctx)(p.characterId)) throw notFound;
      if (!(await allowedCharacters(ctx)).some(c => c.id === p.characterId)) throw notFound;
      let res: { status: number; body: unknown; pages?: number | null; lastModified?: number | null; etag?: string | null; expiresAt?: number | null; fromCache?: boolean };
      try {
        // granted and the plugin identity always come from the grant and the manifest, never from the plugin.
        res = await ctx.cynod.call('esi.get', {
          characterId: p.characterId, path: p.path, ...(p.query === undefined ? {} : { query: p.query }), granted: [...ctx.granted.esi],
          pluginId: ctx.manifest.id, pluginVersion: ctx.manifest.version, compatDate: ctx.manifest.esiCompatibilityDate ?? '',
        });
      } catch (e) {
        if ((e as { code?: unknown })?.code === 'unknown_character') throw notFound;
        throw e;
      }
      // The cache metadata (API 1.10.0) is ESI's own content hash and dates; the rate-limit and error-limit data never leave cynod.
      return {
        status: res.status, body: res.body, pages: res.pages ?? null, lastModified: res.lastModified ?? null, etag: res.etag ?? null,
        expiresAt: res.expiresAt ?? null, fromCache: res.fromCache === true,
      };
    },
  });

  // API 1.10.0: a closed set of read-only POSTs (ESI takes the ids in a body). The plugin names a kind; cynod owns the route, the method and the scope.
  d.register({
    name: 'esi.lookup', feature: 'esi',
    pick(raw) {
      const r = obj(raw);
      for (const k of Object.keys(r)) if (!LOOKUP_FIELDS.has(k)) throw fail('bad_params', `unknown field ${k}`);
      if (typeof r.kind !== 'string' || r.kind.length === 0 || r.kind.length > MAX_KIND) throw fail('bad_params', 'kind must be a string');
      const id = (k: string, v: unknown): number => {
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw fail('bad_params', `${k} must be a positive integer`);
        return v;
      };
      if (typeof r.characterId !== 'number' || !Number.isSafeInteger(r.characterId)) throw fail('bad_params', 'characterId must be an integer');
      if (!Array.isArray(r.ids) || r.ids.length === 0 || r.ids.length > LOOKUP_MAX_IDS) throw fail('bad_params', `ids must be an array of 1 to ${LOOKUP_MAX_IDS} integers`);
      const out: { kind: string; characterId: number; corporationId?: number; ids: number[] } = { kind: r.kind, characterId: r.characterId, ids: r.ids.map(v => id('ids', v)) };
      if (r.corporationId !== undefined) out.corporationId = id('corporationId', r.corporationId);
      return out;
    },
    async run(ctx, p) {
      const notFound = fail('not_found', 'character');
      if (!allows(ctx)(p.characterId)) throw notFound;
      if (!(await allowedCharacters(ctx)).some(c => c.id === p.characterId)) throw notFound;
      let res: { status: number; body: unknown };
      try {
        res = await ctx.cynod.call('esi.lookup', {
          ...p, granted: [...ctx.granted.esi], pluginId: ctx.manifest.id, pluginVersion: ctx.manifest.version, compatDate: ctx.manifest.esiCompatibilityDate ?? '',
        });
      } catch (e) {
        if ((e as { code?: unknown })?.code === 'unknown_character') throw notFound;
        throw e;
      }
      return { status: res.status, body: res.body };
    },
  });

  // A link to the user's browser (API 1.6.0), deliberately no general opener: a plugin without `network` could put what it knows in a URL of its own choosing.
  // A zKillboard kill page carries one number to a site no plugin controls. The main page's, one user gesture per call: a credit goes only once the call can run.
  d.register({
    name: 'host.openLink', feature: 'host',
    pick(raw) {
      const r = obj(raw);
      for (const k of Object.keys(r)) if (k !== 'url') throw fail('bad_params', `unknown field ${k}`);
      if (typeof r.url !== 'string' || !KILL_PAGE.test(r.url)) throw fail('bad_params', 'url must be a zKillboard kill page');
      return { url: r.url };
    },
    async run(ctx, p) {
      if ((ctx.page?.key ?? 'main') !== 'main') throw fail('not_permitted', 'links belong to the main page');
      if (deps.openLink === undefined) throw fail('unavailable', 'no browser to open');
      if (deps.mainCredits?.().consume(ctx.manifest.id) !== true) throw fail('not_permitted', 'no user gesture');
      await deps.openLink(p.url);
      return true as const;
    },
  });

  // Why the egress proxy refused a request (API 1.36.0): a page sees only a failed fetch. Only for an origin the plugin's own manifest names, in the
  // canonical form the parser stored, so the answer tells it nothing about any other host. No grant is needed: `not_granted` is one of the answers.
  d.register({
    name: 'host.networkDenial', feature: 'host',
    pick(raw) {
      const r = obj(raw);
      for (const k of Object.keys(r)) if (k !== 'origin') throw fail('bad_params', `unknown field ${k}`);
      if (typeof r.origin !== 'string' || r.origin === '' || r.origin.length > 255) throw fail('bad_params', 'origin must be an origin of the manifest');
      return { origin: r.origin };
    },
    async run(ctx, p) {
      const declared = ctx.manifest.permissions;
      if (!declared?.network?.includes(p.origin) && !declared?.optional?.network?.includes(p.origin)) throw fail('bad_params', 'the manifest does not name this origin');
      if (deps.networkDenial === undefined) throw fail('unavailable', 'no network proxy to ask');
      const reason = await deps.networkDenial(ctx.manifest.id, p.origin);
      return reason === null ? null : { reason };
    },
  });

  // The one ESI write (API 1.6.0), deliberately no general POST. The main page's, one user gesture per call: a credit goes only once the call can run.
  d.register({
    name: 'esi.setWaypoint', feature: 'esi',
    pick(raw) {
      const r = obj(raw);
      for (const k of Object.keys(r)) if (!WAYPOINT_FIELDS.has(k)) throw fail('bad_params', `unknown field ${k}`);
      const id = (k: string): number => {
        const v = r[k];
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw fail('bad_params', `${k} must be a positive integer`);
        return v;
      };
      const flag = (k: string): boolean => {
        const v = r[k] ?? false;
        if (typeof v !== 'boolean') throw fail('bad_params', `${k} must be a boolean`);
        return v;
      };
      return { characterId: id('characterId'), destinationId: id('destinationId'), clearOtherWaypoints: flag('clearOtherWaypoints'), addToBeginning: flag('addToBeginning') };
    },
    async run(ctx, p) {
      const notFound = fail('not_found', 'character');
      const noGesture = fail('not_permitted', 'no user gesture');
      if ((ctx.page?.key ?? 'main') !== 'main') throw fail('not_permitted', 'waypoints belong to the main page');
      if (!allows(ctx)(p.characterId)) throw notFound;
      const credits = deps.mainCredits?.();
      if (credits?.has(ctx.manifest.id) !== true) throw noGesture;
      const row = (await ctx.cynod.call<(VaultChar & { scopes?: unknown })[]>('vault.list')).find(c => c.id === p.characterId);
      if (row === undefined) throw notFound;
      // cynod refuses these two as well: here they still keep the click.
      if (!ctx.granted.esi.includes(WAYPOINT_SCOPE)) throw fail('not_permitted', `the plugin's manifest does not list ${WAYPOINT_SCOPE}`);
      if (Array.isArray(row.scopes) && !row.scopes.includes(WAYPOINT_SCOPE)) throw fail('not_permitted', `character ${p.characterId} has not granted ${WAYPOINT_SCOPE}; re-authorise it`);
      if (!credits.consume(ctx.manifest.id)) throw noGesture;
      try {
        await ctx.cynod.call('esi.setWaypoint', {
          ...p, granted: [...ctx.granted.esi], pluginId: ctx.manifest.id, pluginVersion: ctx.manifest.version, compatDate: ctx.manifest.esiCompatibilityDate ?? '',
        });
      } catch (e) {
        if ((e as { code?: unknown })?.code === 'unknown_character') throw notFound;
        throw e;
      }
      return true as const;
    },
  });

  // API 1.8.0: several characters and destinations under ONE gesture. Whole-call failures (params, page, a character this plugin may not see, no scope in the
  // manifest, no gesture) are thrown before the credit is touched; the one credit goes once the loop can start. After that every character has its own answer,
  // so one failing character never hides the others. The loop is sequential: the host never has more than one ESI write in flight.
  d.register({
    name: 'esi.setWaypoints', feature: 'esi',
    pick(raw) {
      const r = obj(raw);
      for (const k of Object.keys(r)) if (!WAYPOINTS_FIELDS.has(k)) throw fail('bad_params', `unknown field ${k}`);
      const ids = (k: string, max: number): number[] => {
        const v = r[k];
        if (!Array.isArray(v) || v.length < 1 || v.length > max) throw fail('bad_params', `${k} must hold 1 to ${max} ids`);
        for (const x of v) if (typeof x !== 'number' || !Number.isSafeInteger(x) || x <= 0) throw fail('bad_params', `${k} must hold positive integers`);
        return [...v] as number[];
      };
      const characterIds = ids('characterIds', WAYPOINTS_MAX_CHARACTERS);
      if (new Set(characterIds).size !== characterIds.length) throw fail('bad_params', 'characterIds must be unique');
      const destinationIds = ids('destinationIds', WAYPOINTS_MAX_DESTINATIONS);
      if (characterIds.length * destinationIds.length > WAYPOINTS_MAX_CALLS) throw fail('bad_params', `at most ${WAYPOINTS_MAX_CALLS} waypoints in all`);
      const clear = r.clearOtherWaypoints ?? false;
      if (typeof clear !== 'boolean') throw fail('bad_params', 'clearOtherWaypoints must be a boolean');
      return { characterIds, destinationIds, clearOtherWaypoints: clear };
    },
    async run(ctx, p) {
      const notFound = fail('not_found', 'character');
      const noGesture = fail('not_permitted', 'no user gesture');
      if ((ctx.page?.key ?? 'main') !== 'main') throw fail('not_permitted', 'waypoints belong to the main page');
      const ok = allows(ctx);
      if (!p.characterIds.every(ok)) throw notFound;
      const credits = deps.mainCredits?.();
      if (credits?.has(ctx.manifest.id) !== true) throw noGesture;
      const rows = await ctx.cynod.call<(VaultChar & { scopes?: unknown })[]>('vault.list');
      const byId = new Map(rows.map(c => [c.id, c]));
      if (!p.characterIds.every(id => byId.has(id))) throw notFound;
      if (!ctx.granted.esi.includes(WAYPOINT_SCOPE)) throw fail('not_permitted', `the plugin's manifest does not list ${WAYPOINT_SCOPE}`);
      if (!credits.consume(ctx.manifest.id)) throw noGesture;
      const out: WaypointsEntry[] = [];
      for (const characterId of p.characterIds) {
        const scopes = byId.get(characterId)?.scopes;
        if (Array.isArray(scopes) && !scopes.includes(WAYPOINT_SCOPE)) {
          out.push({ characterId, ok: false, code: 'not_permitted', message: `character has not granted ${WAYPOINT_SCOPE}; re-authorise it`, sent: 0 });
          continue;
        }
        let sent = 0, failure: WaypointsEntry | null = null;
        for (const destinationId of p.destinationIds) {
          for (let attempt = 0; ; attempt++) {
            try {
              await ctx.cynod.call('esi.setWaypoint', {
                characterId, destinationId, clearOtherWaypoints: sent === 0 && p.clearOtherWaypoints, addToBeginning: false,
                granted: [...ctx.granted.esi], pluginId: ctx.manifest.id, pluginVersion: ctx.manifest.version, compatDate: ctx.manifest.esiCompatibilityDate ?? '',
              });
              sent++;
              break;
            } catch (e) {
              const c = (e as { code?: unknown })?.code;
              if (c === 'rate_limited' && attempt < WAYPOINT_RETRIES) { await (deps.pause ?? (ms => new Promise<void>(r => setTimeout(r, ms))))(WAYPOINT_RETRY_MS); continue; }
              failure = { characterId, ok: false, ...waypointFailure(c), sent };
              break;
            }
          }
          if (failure) break;
        }
        out.push(failure ?? { characterId, ok: true });
      }
      return out;
    },
  });

  // `characters: all` means the vault's characters, not every character that has local gamelogs: a line is delivered only
  // for a character the vault holds (and, under `selected`, that was selected). The vault cache (vaultcache.ts) is refreshed
  // on the first subscribe, a sidecar restart and `vault.changed`; a line is filtered synchronously against it. While the
  // set is unknown (first load, or the last refresh failed) lines are dropped.
  // One subscriber per page of a plugin (`<plugin id>#<page key>`): the main page and each overlay page get the lines on their own port.
  const subscribers = new Map<string, { plugin: string; ok: (id: number) => boolean; emit: CallCtx['emit']; cynod: CallCtx['cynod'] }>();
  const pageKeyOf = (pluginId: string, pageKey: string) => `${pluginId}#${pageKey}`;
  const anyCynod = (): CallCtx['cynod'] | undefined => subscribers.values().next().value?.cynod;
  const vault = deps.vault ?? new VaultCache(deps.cynodEvents, anyCynod);
  let lastCynod: CallCtx['cynod'] | undefined; // the default lease asks the sidecar the latest caller used
  const lease = deps.lease ?? new TailLease({ events: deps.cynodEvents, cynod: () => lastCynod, log: c => console.warn('TAIL_SEND_FAILED', c) });
  deps.cynodEvents.on('gamelog.line', data => {
    const l = data as { characterId?: unknown; text?: unknown } | null;
    if (typeof l?.characterId !== 'number' || typeof l.text !== 'string') return;
    const vaultIds = vault.ids();
    if (!vaultIds) { vault.ensure(); return; } // unknown: drop, and retry (at most every 2 s) so a failed refresh heals
    const id = l.characterId;
    if (!vaultIds.has(id)) return;
    const out: GamelogLine = { characterId: id, line: l.text }; // no character name
    for (const s of subscribers.values()) if (s.ok(id)) s.emit('logs.line', out);
  });
  d.register({
    name: 'logs.subscribe', feature: 'logs',
    pick(raw) {
      const kind = obj(raw).kind;
      if (kind !== 'gamelogs' && kind !== 'chatlogs') throw fail('bad_params', 'kind must be "gamelogs" or "chatlogs"');
      return { kind };
    },
    async run(ctx, p) {
      // A kind the grant does not list (or this host does not stream yet) is answered exactly like an unknown method.
      if (!ctx.granted.logs.includes(p.kind) || !IMPLEMENTED_LOG_KINDS.has(p.kind)) throw fail('not_permitted', 'logs.subscribe');
      const pageKey = ctx.page?.key ?? 'main';
      const key = pageKeyOf(ctx.manifest.id, pageKey);
      const live = deps.begin?.(ctx.manifest.id, key);
      lastCynod = ctx.cynod;
      // The 1.0 `logs.subscribe` kind is the lines stream: the lease holds the tail for every page that needs it and sends `logs.stream`
      // when the union changes. It resolves (never rejects) once cynod has the union or the send failed; a failed send is retried on the
      // next change or the sidecar's restart, so the subscription stands either way.
      await lease.want('logs:' + key, { lines: true, events: false });
      if (live?.stale()) { // the page that asked is gone: nothing is registered for it
        if (!subscribers.has(key)) lease.drop('logs:' + key);
        throw fail('unavailable', 'page was reloaded');
      }
      subscribers.set(key, { plugin: ctx.manifest.id, ok: allows(ctx), emit: ctx.emit, cynod: ctx.cynod });
      // A stale continuation of an earlier load (it woke first and found no subscriber yet) may have dropped this owner: want it again.
      // The union is unchanged in the normal case, so nothing is sent.
      void lease.want('logs:' + key, { lines: true, events: false });
      vault.ensure(); // the latest load of a page replaces the earlier one
      return true as const;
    },
  });

  // Clipboard. One subscription per page, ended with the page. The events (`clipboard.changed {text}`) go only to pages of a plugin
  // the user switched on; the plugin id is the caller's own, never a field of the params.
  d.register({
    name: 'clipboard.subscribe', feature: 'clipboard', pick: none,
    async run(ctx) {
      if (!deps.clipboard) throw fail('unavailable', 'clipboard is not available');
      if (!ctx.granted.clipboard.includes('read')) throw fail('not_permitted', 'clipboard.subscribe');
      return deps.clipboard.subscribe(pageKeyOf(ctx.manifest.id, ctx.page?.key ?? 'main'), ctx.manifest.id, ctx.emit);
    },
  });

  const KEY = (raw: unknown): { key: string } => {
    const r = obj(raw);
    if (typeof r.key !== 'string') throw fail('bad_params', 'key must be a string');
    return { key: r.key }; // the storage validates the characters and length
  };
  d.register({ name: 'storage.get', feature: 'storage', pick: KEY, run: async (ctx, p) => storageFor(deps.userData, ctx.manifest, ctx.granted).get(p.key) });
  d.register({
    name: 'storage.set', feature: 'storage',
    pick(raw) {
      const r = obj(raw);
      if (typeof r.key !== 'string') throw fail('bad_params', 'key must be a string');
      return { key: r.key, value: r.value };
    },
    run: async (ctx, p) => { storageFor(deps.userData, ctx.manifest, ctx.granted).set(p.key, p.value); return true as const; },
  });
  d.register({ name: 'storage.delete', feature: 'storage', pick: KEY, run: async (ctx, p) => storageFor(deps.userData, ctx.manifest, ctx.granted).delete(p.key) });
  d.register({ name: 'storage.keys', feature: 'storage', pick: none, run: async ctx => storageFor(deps.userData, ctx.manifest, ctx.granted).keys() });

  // Contributions. Every field is picked and type-checked here; the limits and the declared-id checks are Contributions'.
  const str = (r: Record<string, unknown>, k: string, max: number): string => {
    const v = r[k];
    if (typeof v !== 'string') throw fail('bad_params', `${k} must be a string`);
    if (v.length > max) throw fail('bad_params', `${k} is too long`);
    return v;
  };
  const optStr = (r: Record<string, unknown>, k: string, max: number): string | undefined => r[k] === undefined ? undefined : str(r, k, max);
  const TEXT_MAX = 1024; // generous: the exact limit (and the rejection of control characters) is the contribution's
  d.register({
    name: 'commands.execute', feature: 'commands',
    pick: raw => ({ id: str(obj(raw), 'id', 64) }),
    run: async (ctx, p) => { await deps.contributions.invoke(ctx.manifest.id, p.id); return true as const; },
  });
  d.register({ name: 'settings.get', feature: 'settings', pick: none, run: async ctx => { await deps.contributions.ready(ctx.manifest.id); return deps.contributions.getSettings(ctx.manifest.id); } });
  d.register({
    name: 'status.set', feature: 'status',
    pick(raw) {
      const r = obj(raw);
      const tooltip = optStr(r, 'tooltip', TEXT_MAX);
      const command = optStr(r, 'command', 64);
      return { id: str(r, 'id', 64), text: str(r, 'text', TEXT_MAX), ...(tooltip !== undefined ? { tooltip } : {}), ...(command !== undefined ? { command } : {}) };
    },
    run: async (ctx, p) => { deps.contributions.setStatus(ctx.manifest.id, p); return true as const; },
  });
  d.register({
    name: 'tile.setSummary', feature: 'tile',
    pick(raw) {
      const r = obj(raw);
      const title = optStr(r, 'title', TEXT_MAX);
      const severity = optStr(r, 'severity', 16);
      const badge = optStr(r, 'badge', TEXT_MAX);
      let lines: string[] | undefined;
      if (r.lines !== undefined) {
        const raws: unknown = r.lines;
        if (!Array.isArray(raws)) throw fail('bad_params', 'lines must be a list of strings');
        if (raws.length > MAX_LINES) throw fail('bad_params', `at most ${MAX_LINES} lines`); // checked before the items are read
        lines = raws.map(x => str({ line: x }, 'line', TEXT_MAX));
      }
      return { ...(title !== undefined ? { title } : {}), ...(lines !== undefined ? { lines } : {}), ...(severity !== undefined ? { severity } : {}), ...(badge !== undefined ? { badge } : {}) };
    },
    run: async (ctx, p) => { deps.contributions.setSummary(ctx.manifest.id, p); return true as const; },
  });
  d.register({
    name: 'tile.setContext', feature: 'tile',
    pick: raw => ({ text: str(obj(raw), 'text', TEXT_MAX) }),
    run: async (ctx, p) => { deps.contributions.setContext(ctx.manifest.id, p.text); return true as const; },
  });

  // Notifications. The host cuts the texts (title 60, body 200) and draws the toast; a plugin defines no buttons.
  d.register({
    name: 'notifications.show', feature: 'notifications',
    pick(raw) {
      const r = obj(raw);
      const title = str(r, 'title', TEXT_MAX);
      const body = optStr(r, 'body', TEXT_MAX);
      const sev = optStr(r, 'severity', 16);
      if (!isDisplayText(title, TEXT_MAX)) throw fail('bad_params', 'title must be printable characters on one line');
      if (body !== undefined && !isDisplayText(body, TEXT_MAX)) throw fail('bad_params', 'body must be printable characters on one line');
      if (sev !== undefined && sev !== 'normal' && sev !== 'attention' && sev !== 'alert') throw fail('bad_params', 'severity must be normal, attention or alert');
      const severity: 'normal' | 'attention' | 'alert' | undefined = sev;
      return { title, ...(body !== undefined ? { body } : {}), ...(severity !== undefined ? { severity } : {}) };
    },
    async run(ctx, p) {
      if (!deps.notify) throw fail('unavailable', 'notifications are not available');
      const r = deps.notify(ctx.manifest.id, p);
      if ('error' in r) throw fail('rate_limited', 'at most 3 notifications at once, then one every 10 seconds');
      return { id: r.id, muted: r.muted };
    },
  });

  // Services. The consumer's id is the caller's own (ctx.manifest.id), never a field of the params.
  const ID_MAX = 64;
  d.register({
    name: 'services.call', feature: 'services',
    pick(raw) {
      const r = obj(raw);
      const g = r.gesture;
      if (g !== undefined && g !== 'grant' && g !== 'revoke') throw fail('bad_params', "gesture must be 'grant' or 'revoke'");
      return { iface: str(r, 'interface', ID_MAX), method: str(r, 'method', ID_MAX), params: r.params, ...(g !== undefined ? { gesture: g as 'grant' | 'revoke' } : {}) };
    },
    // The host, not the consumer, says which characters the consumer may see: its grant cut by the vault (the rule of `characters.list`). A vault that cannot be read attests nobody.
    run: async (ctx, p) => {
      // API 1.23.0, before the first await (a credit lasts 1 s): `grant` spends one main-page credit of a built-in consumer, from its main page only, for a
      // method a grant is for (GRANT_METHODS); no credit is no error (the call goes ahead without a grant). An overlay page, a plugin that is not built in or
      // another method spends nothing. `revoke` needs no press. The spent credit takes a ticket in the same turn: an end that comes while the
      // vault read or the provider's start is awaited kills it, so that end cannot be outrun by the mint.
      let act: GestureAct | undefined;
      let ticket: GrantTicket | undefined;
      if (p.gesture === 'grant') {
        const credited = (ctx.page?.key ?? 'main') === 'main' && deps.builtIn?.(ctx.manifest.id) === true && grantable(p.iface, p.method) && deps.mainCredits?.().consume(ctx.manifest.id) === true;
        ticket = credited ? deps.services.reserveGrant(ctx.manifest.id, ctx.granted, p.iface) : undefined;
        const seq = ticket?.seq ?? deps.services.markAct(); // every act is placed in time here, in its own turn: a later end of it touches only older acts
        act = { act: 'grant', credited, ...(ticket !== undefined ? { ticket } : {}), ...(seq !== undefined ? { seq } : {}) };
      } else if (p.gesture === 'revoke') { const seq = deps.services.markAct(); act = { act: 'revoke', ...(seq !== undefined ? { seq } : {}) }; }
      try {
        const ids = ctx.granted.characters === 'none' ? [] : await allowedCharacters(ctx).then(l => l.map(c => c.id), () => []);
        return await deps.services.call(ctx.manifest.id, ctx.granted, p.iface, p.method, p.params, ctx.page?.key ?? 'main', { characterIds: ids, builtIn: deps.builtIn?.(ctx.manifest.id) === true, firstParty: deps.firstPartyExempt?.(ctx.manifest.id) === true, declared: ctx.manifest }, act);
      } finally {
        if (ticket !== undefined) deps.services.dropGrant(ticket); // never left waiting, whatever the call did
      }
    },
  });
  d.register({
    name: 'services.result', feature: 'services', exemptRate: true,
    pick(raw) {
      const r = obj(raw);
      const callId = str(r, 'callId', 32);
      if (r.error === undefined) return { callId, result: r.result };
      const e = obj(r.error);
      return { callId, error: { code: str(e, 'code', ID_MAX), message: str(e, 'message', 1024) } };
    },
    run: async (ctx, p) => { deps.services.result(ctx.manifest.id, p); return true as const; },
  });

  if (deps.testBuild) {
    d.register({
      name: 'test.report', feature: 'test',
      pick(raw) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(obj(raw))) {
          if (typeof v !== 'string') throw fail('bad_params', 'report values must be strings');
          out[k] = v;
        }
        return out;
      },
      async run(ctx, p) { deps.onReport(ctx.manifest.id, p); return true as const; },
    });
  }
  return {
    forget: id => { for (const [k, s] of subscribers) if (s.plugin === id) subscribers.delete(k); lease.dropPlugin(id); deps.clipboard?.forget(id); forgetStorage(deps.userData, id); },
    forgetPage: (id, pageKey) => { subscribers.delete(pageKeyOf(id, pageKey)); lease.drop('logs:' + pageKeyOf(id, pageKey)); lease.drop('gamelog:' + pageKeyOf(id, pageKey)); deps.clipboard?.forgetPage(pageKeyOf(id, pageKey)); },
    holds: id => { for (const s of subscribers.values()) if (s.plugin === id) return true; return deps.clipboard?.holds(id) ?? false; },
  };
}
