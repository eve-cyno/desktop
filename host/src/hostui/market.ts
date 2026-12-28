// The host UI side of the Marketplace: `market.view`, `market.entry` and `market.check`, and the `market.changed` event; the
// install calls `market.install` and `market.openSource` (a user gesture each) and the `market.install.state` event. Every call answers
// the main window only. The page gets listing text as data (never markup) and no archive URL, no hash and no catalog size: the install path
// reads those from the catalog in the main process. Arguments are picked and type-checked; an id is looked up only as an own key.
// The cards, pages and update rows of a private source carry its id and name; `market.sources.*` keep the list of private sources
// (registerMarketSources). Nothing here logs: a failed call is the server's one line (the method name only).
import { coded } from '../errors';
import { optionalLine, permLines, permSummary, permTags } from '../permtext';
import type { PermCtx, PermLine } from '../permtext';
import { DISCORD_URL } from './home';
import { emptyGranted, requested, withItems, withProviders } from '../grants';
import { isFirstPartyExempt } from '../firstpartyallow';
import { fromKeys, optionalKeys, optionalOf } from '../optional';
import type { ManifestV1, PermissionsV1 } from '../manifest';
import type { Providers } from '../grants';
import type { MarketClient } from '../market/client';
import type { MarketShots, ShotReply } from '../market/shots';
import type { InstallRecords } from '../market/records';
import { CATEGORIES, INDEX_EVERY_MS, SHOT_MAX, type Listing, type ListingVersion } from '../market/indexformat';
import { newestVersion } from '../market/versions';
import type { Installer, InstallState } from '../market/installer';
import type { PluginUpdates } from '../market/updates';
import { KEY_CHANGE_NOT_VERIFIED_COPY, MAX_SOURCES, SOURCE_FAILURE_COPY, checkSourceKeys, quoted, refusalText, sourceKeyInfo } from '../market/sources';
import type { MarketSources, PrivateSource, SourceRefusal, SourceStore } from '../market/sources';
import type { SourcePlugins } from '../market/sourceplugins';
import type {
  IndexState, MarketCard, MarketCategory, MarketGate, MarketInstallState, MarketShotReply, MarketPage, MarketUpdateResult, MarketView, PluginUpdateRow, PluginUpdatesView,
  SourceAddResult, SourceCheckResult, SourceDraft, SourceEditResult, SourceFailure, SourceKeyView, SourceRefusalView, SourceRemoveResult, SourceRowView, SourcesView, SourceStateView,
} from '../../shared/hostui';
import { mainOnly } from './characters';
import type { HostUiServer } from './server';
import { OFFICIAL_SOURCE_NAME, addressOf } from './sourceview';

// The page's install state and the installer's are one type: a change to either fails the build here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameInstallState: Same<InstallState, MarketInstallState> = true;
void sameInstallState;
const sameShotReply: Same<ShotReply, MarketShotReply> = true; // the shot reply of the fetcher and the page's are one type
void sameShotReply;

/** The private sources the Marketplace page lists besides the official index (main.ts builds it from MarketSources, the store and the install records). */
export type MarketUiSources = {
  sourceIds(): string[];
  client(sourceId: string): Pick<MarketClient, 'state' | 'catalog' | 'visible' | 'installGate'> | undefined;
  /** The source as the store has it: its name (a card or page names it). */
  source(sourceId: string): { name: string } | undefined;
  onChange(fn: () => void): () => void;
  /** The index an installed plugin is bound to (InstallRecords.boundSource): null the official one, a source id, undefined none, `busy` while the records are held. */
  boundSource(id: string): string | null | undefined | 'busy';
};

export type MarketUiDeps = {
  client: Pick<MarketClient, 'state' | 'catalog' | 'visible' | 'onChange' | 'checkNow' | 'installGate' | 'checksOn'>;
  /** The private sources; absent: the official index only. */
  sources?: MarketUiSources;
  /** The screenshots of official listings (wire.ts appMarketShots); absent: `market.shot` finds nothing. */
  shots?: Pick<MarketShots, 'get' | 'allow'>;
  /** The registered version of the plugin, or null (the registry's answer). A theme listing asks themePackage instead. */
  installedVersion(id: string): string | null;
  /** The added theme package of `id` (never a bundled one): its version and theme count, or null (wire.ts marketThemeOf; absent: none). */
  themePackage?(id: string): { version: string; themes: number } | null;
  /** The listing ships in the app: a bundled plugin, or (a theme listing) a bundled theme package (the installer's `built_in` rule). */
  builtIn(id: string, type: 'plugin' | 'theme'): boolean;
  /** The listed version that replaces the installed one when an update is on offer (the caller passes this). */
  updateFor?(id: string): string | null;
  /**
   * The revocation that covers `version` of the plugin (main.ts: Revocations.revocationOf). `from`: the index a
   * listing that is not installed comes from (a source id, or null the official one); undefined for an installed one (its own binding decides).
   */
  revocationOf?(id: string, version: string, from?: string | null): { reason: string; date: string } | null;
  /**
   * Who provides the services a listing asks to use (main.ts: the plugin host's providersFor) and a provider's name: the page's permission
   * lines name the installed provider as the install prompt does (prompts.ts productPromptView). Without them a service reads "not installed yet".
   */
  providersFor?(p: PermissionsV1): Providers;
  providerName?(pluginId: string): string;
  /** The clock and a timer for the head's expiry (default Date.now and an unref'd setTimeout; the self-test passes fakes). */
  now?(): number;
  later?(fn: () => void, ms: number): () => void;
};

/** The state as the pages see it: the catalog hash and size stay in the main process. */
export function indexStateView(s: IndexStateIn): IndexState {
  const h = (x: { generated: string; expires: string; verifiedAt: number } | null) => (x ? { generated: x.generated, expires: x.expires, verifiedAt: x.verifiedAt } : null);
  switch (s.phase) {
    case 'idle': case 'checking': return { phase: s.phase, held: h(s.held) };
    case 'ok': return { phase: 'ok', held: h(s.held)!, checkedAt: s.checkedAt };
    case 'stale': return { phase: 'stale', held: h(s.held)!, checkedAt: s.checkedAt };
    case 'error': return { phase: 'error', reason: s.reason, held: h(s.held), checkedAt: s.checkedAt };
  }
}
type IndexStateIn = ReturnType<MarketClient['state']>;

/**
 * The permission lines of a listed version, built as the install prompt builds them (prompts.ts productPromptView): the request with the
 * installed providers of its services, and their names. The listing carries no `background`, no `wasm` (API 1.30.0) and no `contributes` (all are in
 * the archive's manifest only): the prompt adds the background and WebAssembly lines and, for a plugin that provides a service, may leave out the
 * window-titles fact.
 */
function linesOf(v: ListingVersion, d: MarketUiDeps, builtIn: boolean, firstPartyExempt: boolean): PermLine[] {
  const perms = v.permissions ?? {};
  const providers = d.providersFor?.(perms) ?? {};
  const m = { permissions: perms } as ManifestV1;
  const required = withProviders(requested(m, builtIn, firstPartyExempt), providers);
  // Optional items, as the install prompt draws them (prompts.ts buildPromptView, every switch on): the required lines, then one line per optional
  // item with its key (the page shows the Optional tag). The names facts read the required part (every switch off), who data could reach the whole with every optional
  // item on: a line may overstate and never understates. Without optional items `whole` and `reach` are the request itself, as before.
  const optional = optionalOf(m);
  const ctx: PermCtx = {
    background: false, wasm: false, providers, provides: false, providerNames: id => d.providerName?.(id) ?? id, characterCount: () => null, whole: required, reach: withItems(required, optional),
  };
  const opt = optionalKeys(optional).flatMap(key => {
    const l = optionalLine(key, permLines(withItems(emptyGranted(), fromKeys([key])), ctx).filter(x => x.kind !== 'background')[0]);
    return l === null ? [] : [l];
  });
  return [...permLines(required, ctx), ...opt];
}
// The card's short tags count what the plugin can have: the optional items too (they may overstate, never understate).
const tagsOf = (v: ListingVersion, builtIn: boolean, firstPartyExempt: boolean): string[] => {
  if (!v.permissions) return [];
  const m = { permissions: v.permissions } as ManifestV1;
  return permTags(withItems(requested(m, builtIn, firstPartyExempt), optionalOf(m)));
};
// The first-party exemption (firstpartyallow.ts): the listing's first-party verdict, as its install prompt reads it (installer.ts firstPartyOf): the
// official index's listing (no `sourceId`) marked first-party. The card and the detail lines then show the chat logs the prompt asks for.
const exemptOf = (l: Pick<Listing, 'id' | 'type' | 'firstParty'>, sourceId: string | undefined): boolean => l.type === 'plugin' &&
  isFirstPartyExempt(l.id, () => ({ source: 'market', official: sourceId === undefined, firstParty: sourceId === undefined && l.firstParty === true }));

/**
 * `id_taken`: the installed plugin `id` is bound to another index than the one this listing comes from (`sourceId`, null the official one),
 * so the listing can neither install nor update it. `by` names that index: the source's name, "EVE-Cyno Marketplace", or null for a source that was removed
 * or is not known (and for records that cannot be read: in doubt, taken). Undefined: not taken (no sources, no record, or the same index).
 */
function takenOf(id: string, sourceId: string | null, type: 'plugin' | 'theme', d: MarketUiDeps): { by: string | null; origin: 'bundled' | 'manual' | 'official' | 'source' } | undefined {
  if (d.sources === undefined || type !== 'plugin') return undefined;
  let bound: string | null | undefined | 'busy';
  try { bound = d.sources.boundSource(id); } catch { return { by: null, origin: 'source' }; }
  if (bound === undefined && sourceId !== null) { // a bundled or manual copy is no private source's
    if (d.builtIn(id, type)) return { by: null, origin: 'bundled' };
    if (d.installedVersion(id) !== null) return { by: null, origin: 'manual' };
  }
  if (bound === undefined || bound === sourceId) return undefined;
  if (bound === 'busy') return { by: null, origin: 'source' };
  if (bound === null) return { by: OFFICIAL_SOURCE_NAME, origin: 'official' };
  try { return { by: d.sources.source(bound)?.name ?? null, origin: 'source' }; } catch { return { by: null, origin: 'source' }; }
}

/**
 * Whether a listing's version is revoked. An installed listing asks at the installed version with the plugin's own binding (`from`
 * undefined); one that is not installed (a taken one included) asks with the index it comes from, so another index's revocation of an installed copy
 * never marks it and its own index's does.
 */
function revocationFor(id: string, version: string, installed: string | null, sourceId: string | undefined, d: MarketUiDeps): { reason: string; date: string } | null | undefined {
  return installed !== null ? d.revocationOf?.(id, installed) : d.revocationOf?.(id, version, sourceId ?? null);
}

/** The card of a listing (a private source's carries its `sourceId`: MarketSources tags it). */
export function cardOf(l: Listing & { sourceId?: string }, d: MarketUiDeps): MarketCard {
  const v = newestVersion(l);
  // A theme listing is installed when its package was added, never by a plugin of the same id; a plugin by the registry.
  const pkg = l.type === 'theme' ? d.themePackage?.(l.id) ?? null : null;
  const sourceId = typeof l.sourceId === 'string' ? l.sourceId : undefined;
  const taken = takenOf(l.id, sourceId ?? null, l.type, d); // another index's copy is installed: this card shows none of it
  const installed = taken ? null : l.type === 'theme' ? pkg?.version ?? null : d.installedVersion(l.id);
  const builtIn = sourceId === undefined && d.builtIn(l.id, l.type); // a private listing is never the bundled plugin
  const exempt = exemptOf(l, sourceId);
  let sourceName: string | undefined;
  if (sourceId !== undefined) { try { sourceName = d.sources?.source(sourceId)?.name; } catch { sourceName = undefined; } }
  return {
    id: l.id, type: l.type, name: l.name, author: l.author, firstParty: l.firstParty, summary: l.summary, categories: [...l.categories],
    version: v.version, permSummary: permSummary(linesOf(v, d, builtIn, exempt)), builtIn, installed,
    update: taken ? null : d.updateFor?.(l.id) ?? null, revoked: revocationFor(l.id, v.version, installed, sourceId, d) != null, permTags: tagsOf(v, builtIn, exempt),
    ...(pkg ? { themes: pkg.themes } : {}),
    ...(sourceId !== undefined ? { sourceId } : {}), ...(sourceName !== undefined ? { sourceName } : {}), ...(taken ? { idTaken: taken } : {}),
  };
}

/** The Marketplace page of a listing: the card plus the text of its newest version and its permission lines. */
export function pageOf(l: Listing & { sourceId?: string }, d: MarketUiDeps): MarketPage {
  const v = newestVersion(l);
  const card = cardOf(l, d);
  const rev = revocationFor(l.id, v.version, card.installed, card.sourceId, d);
  return {
    ...card, description: l.description, source: l.source, released: v.released, changes: v.changes, lines: linesOf(v, d, card.builtIn, exemptOf(l, card.sourceId)),
    ...(rev ? { revokedReason: rev.reason, revokedDate: rev.date } : {}),
    // Text and sides only: no URL, hash or size (market.shot looks the file up by index). A private source's listing never has shots.
    shots: card.sourceId === undefined ? (v.screenshots ?? []).map(x => ({ caption: x.caption, width: x.width, height: x.height })) : [],
    shotsOff: !d.client.checksOn(),
  };
}

/** The private sources that have a client now, each with it (a source without one is not listed: nothing of it is held). */
function privateClients(d: Pick<MarketUiDeps, 'sources'>): { id: string; name: string; client: NonNullable<ReturnType<MarketUiSources['client']>> }[] {
  const s = d.sources;
  if (s === undefined) return [];
  let ids: string[] = [];
  try { ids = s.sourceIds(); } catch { return []; }
  return ids.flatMap(id => {
    try { const client = s.client(id), name = s.source(id)?.name; return client && name !== undefined ? [{ id, name, client }] : []; } catch { return []; }
  });
}
/** Each private source's state and gate as the Marketplace and Updates pages draw its line. */
export function sourceStatesOf(d: Pick<MarketUiDeps, 'sources'>): SourceStateView[] {
  return privateClients(d).map(({ id, name, client }) => ({ id, name, state: indexStateView(client.state()), gate: gateOf(client) }));
}

export function marketView(d: MarketUiDeps): MarketView {
  const priv = privateClients(d);
  const listings: (Listing & { sourceId?: string })[] = [...(d.client.catalog()?.plugins ?? [])];
  for (const p of priv) listings.push(...(p.client.catalog()?.plugins ?? []));
  const cards = listings.map(l => cardOf(l, d))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || (a.sourceId ?? '').localeCompare(b.sourceId ?? ''));
  const used = new Set<MarketCategory>(cards.flatMap(c => c.categories));
  return {
    visible: d.client.visible() || priv.some(p => p.client.visible()), state: indexStateView(d.client.state()), gate: gateOf(d.client), checksOn: d.client.checksOn(),
    categories: CATEGORIES.filter(c => used.has(c)), cards, ...(priv.length > 0 ? { sources: sourceStatesOf(d) } : {}),
  };
}

/** The install gate as the pages see it: what the host's install and update calls decide by (a block kept across a restart included). */
function gateOf(c: Pick<MarketClient, 'installGate'>): MarketGate {
  const g = c.installGate();
  return g.ok ? 'open' : g.reason;
}

/** The shortest time between two manual checks (a check that ended well holds the next press back; the page's "Check now" is off for as long). */
export const MANUAL_CHECK_MIN_MS = 30_000;

/** setTimeout's longest delay: a later expiry is reached by waking up early and arming again. */
const MAX_TIMER_MS = 2_147_483_647;
const realLater = (fn: () => void, ms: number): (() => void) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SOURCE_ID = /^[0-9a-f]{16}$/;
/** The optional `sourceId` of a call: a private source's id (16 lower hex), or null (absent: the official index). Anything else is `bad_params`. */
function sourceIdOf(p: unknown): string | null {
  const v = isObj(p) ? p.sourceId : undefined;
  if (v === undefined) return null;
  if (typeof v !== 'string' || !SOURCE_ID.test(v)) throw coded('bad_params', 'sourceId');
  return v;
}

/** True when a screenshot call names a `sourceId` (any value): shots belong to the official index only. Called after shotParams, so `p` is an object. */
function hasSourceId(p: unknown): boolean { return (p as Record<string, unknown>).sourceId !== undefined; }

/** The `{id, index}` of a screenshot call (`index` unchecked for shotsAllow): `id` a string of 1-256 characters, `index` an integer 0 to SHOT_MAX - 1 (a string is refused). Extra keys are ignored. */
function shotParams(p: unknown, idOnly: boolean): { id: string; index: number } {
  const id = isObj(p) ? p.id : undefined;
  if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw coded('bad_params', 'id');
  const index = isObj(p) ? p.index : undefined;
  if (!idOnly && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= SHOT_MAX)) throw coded('bad_params', 'index');
  return { id, index: idOnly ? 0 : index as number };
}

/** Registers the calls and the event (to the main window). Returns the stop function: it removes the index listener. */
export function registerMarket(server: HostUiServer, d: MarketUiDeps): () => void {
  server.register('market.view', (_p, from) => { mainOnly(from); return marketView(d); });
  server.register('market.entry', (p, from) => {
    mainOnly(from);
    const id = isObj(p) ? p.id : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw coded('bad_params', 'id');
    const sourceId = sourceIdOf(p);
    const catalog = sourceId === null ? d.client.catalog() : privateClients(d).find(x => x.id === sourceId)?.client.catalog(); // a value comparison: no lookup by a page-chosen key
    const l = catalog?.plugins.find(x => x.id === id);
    if (!l) throw coded('not_found', sourceId === null ? 'listing' : 'source listing');
    return pageOf(l, d);
  });
  // The page names a listing and an index, never a URL; the id is looked up by value in the official catalog (MarketShots.get), so a
  // `sourceId` or a private listing's id is `not_found`. `allowed` is never a parameter: only a gesture-checked shotsAllow lets an uncached shot be fetched.
  server.register('market.shot', async (p, from) => {
    mainOnly(from);
    const { id, index } = shotParams(p, false);
    if (hasSourceId(p)) throw coded('not_found', 'listing'); // shots belong to the official index only
    if (!d.shots) throw coded('not_found', 'screenshot');
    return d.shots.get(id, index, false);
  });
  server.register('market.shotsAllow', (p, from, _wc, meta) => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'loading screenshots needs a user gesture');
    const { id } = shotParams(p, true);
    if (hasSourceId(p)) throw coded('not_found', 'listing'); // as market.shot: shots belong to the official index only
    if (!d.shots?.allow(id)) throw coded('not_found', 'listing');
    return { ok: true };
  });
  // `manual` is the Marketplace's "Check now": within MANUAL_CHECK_MIN_MS of a check that ended well it sends nothing and answers the
  // state as it is, so repeated presses are not a request storm. The Retry of a failed check passes no flag and is never held back.
  server.register('market.check', async (p, from) => {
    mainOnly(from);
    const manual = isObj(p) && p.manual === true;
    if (manual) {
      const s = d.client.state();
      if (s.phase === 'ok' && (d.now ?? Date.now)() - s.checkedAt < MANUAL_CHECK_MIN_MS) return indexStateView(s);
    }
    return indexStateView(await d.client.checkNow());
  });
  // The held head expires by the clock, not by an event of the client (its state() and installGate() read the clock): at that instant the
  // pages are told again, so Install and Update go off without a reload.
  const now = d.now ?? Date.now, later = d.later ?? realLater;
  let cancel: (() => void) | null = null;
  const arm = (): void => {
    cancel?.();
    cancel = null;
    // The earliest head still to expire: the official index's or a private source's.
    const heads = [d.client.state().held, ...privateClients(d).map(p => p.client.state().held)];
    const ahead = heads.map(h => (h ? Date.parse(h.expires) : NaN)).filter(t => t >= now());
    if (ahead.length === 0) return; // no head, or all already past: the view says so
    const at = Math.min(...ahead);
    cancel = later(() => { cancel = null; if (now() > at) changed(); else arm(); }, Math.min(at - now() + 1, MAX_TIMER_MS));
  };
  const changed = (): void => { server.emit('market.changed', marketView(d), 'main'); arm(); };
  const off = d.client.onChange(changed);
  const offSources = d.sources?.onChange(changed); // a private source's check, its catalog and its gate
  arm();
  return () => { off(); offSources?.(); cancel?.(); cancel = null; };
}

export type MarketInstallDeps = {
  client: Pick<MarketClient, 'catalog'>;
  /** A private source's client, for `market.openSource` on its listings. */
  sources?: { client(sourceId: string): Pick<MarketClient, 'catalog'> | undefined };
  installer: Pick<Installer, 'install' | 'onState'>;
  /** Opens an `https:` URL in the user's browser (main.ts openInBrowser; a test build's recording stub). */
  open(url: string): Promise<void>;
};

/**
 * The source page of a listing as the browser may open it: the catalog's own URL when it is `https:` with a host and no credentials (the
 * catalog parser admits nothing else; this is the second check, at the point of use), else null. Never a value from the page.
 */
export function sourceUrlOf(l: Pick<Listing, 'source'>): string | null {
  if (typeof l.source !== 'string') return null;
  let u: URL;
  try { u = new URL(l.source); } catch { return null; }
  return u.protocol === 'https:' && u.hostname !== '' && u.username === '' && u.password === '' ? u.href : null;
}

/**
 * The `{id, sourceId?}` of an install call: those fields only, `id` a string of 1-256 characters, `sourceId` a private source's id when the listing is that
 * source's (a page-supplied URL or any other field is refused).
 */
function idOnly(p: unknown): { id: string; sourceId: string | null } {
  if (!isObj(p) || Object.keys(p).some(k => k !== 'id' && k !== 'sourceId')) throw coded('bad_params', 'id only');
  const id = p.id;
  if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw coded('bad_params', 'id');
  return { id, sourceId: sourceIdOf(p) };
}

/**
 * Registers `market.install`, `market.openSource` and `market.report` and sends the installer's states to the main window as `market.install.state`.
 * Each call needs a user gesture in the main window. Returns the stop function: it removes the installer listener.
 */
export function registerMarketInstall(server: HostUiServer, d: MarketInstallDeps): () => void {
  server.register('market.install', (p, from, _wc, meta) => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'installing needs a user gesture');
    const { id, sourceId } = idOnly(p);
    return sourceId === null ? d.installer.install(id) : d.installer.install(id, sourceId);
  });
  server.register('market.openSource', async (p, from, _wc, meta) => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'opening a page needs a user gesture');
    const { id, sourceId } = idOnly(p);
    const catalog = sourceId === null ? d.client.catalog() : d.sources?.client(sourceId)?.catalog();
    const l = catalog?.plugins.find(x => x.id === id); // a value comparison: no lookup by a page-chosen key
    if (!l || l.source === null) throw coded('not_found', 'source');
    const url = sourceUrlOf(l);
    if (url === null) throw coded('not_permitted', 'not an https page');
    await d.open(url);
  });
  // "Report on Discord" on a Marketplace page (a listing that is not installed has no plugin to name): the project's fixed invite only.
  server.register('market.report', async (p, from, _wc, meta) => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'opening a page needs a user gesture');
    if (!isObj(p) || Object.keys(p).length > 0) throw coded('bad_params', 'no params');
    await d.open(DISCORD_URL);
  });
  return d.installer.onState(s => server.emit('market.install.state', s, 'main'));
}

// The page's update row and the module's are one type: a change to either fails the build here.
const sameRow: Same<PluginUpdateRowIn, PluginUpdateRow> = true;
void sameRow;
type PluginUpdateRowIn = ReturnType<PluginUpdates['view']>['rows'][number];

/** What the Updates rows and lines name about the private sources. */
export type UpdatesSources = {
  /** The private source an installed plugin is bound to (id and name), or undefined: the official index, a manual copy, a source that is gone. */
  sourceOf(pluginId: string): { id: string; name: string } | undefined;
  /** One index line per private source (sourceStatesOf). */
  states(): SourceStateView[];
};

/** One row as the page sees it: a copy, nested parts included; a plugin of a private source carries its id and name. */
const rowCopy = (r: PluginUpdateRowIn, sources?: Pick<UpdatesSources, 'sourceOf'>): PluginUpdateRow => {
  let src: { id: string; name: string } | undefined;
  try { src = sources?.sourceOf(r.id); } catch { src = undefined; }
  return {
    ...r, ...(r.progress ? { progress: { ...r.progress } } : {}),
    ...(r.identity ? { identity: { ...r.identity, ...(r.identity.author ? { author: { ...r.identity.author } } : {}), ...(r.identity.name ? { name: { ...r.identity.name } } : {}) } } : {}),
    ...(src ? { sourceId: src.id, sourceName: src.name } : {}),
  };
};

/** The plugin updates as the page sees them: the index state without the catalog hash and size, copies of the rows, one index line per private source. */
export function updatesViewOf(v: ReturnType<PluginUpdates['view']>, sources?: UpdatesSources): PluginUpdatesView {
  let states: SourceStateView[] = [];
  try { states = sources?.states() ?? []; } catch { states = []; }
  return { index: indexStateView(v.index), auto: v.auto, rows: v.rows.map(r => rowCopy(r, sources)), upToDate: v.upToDate, ...(states.length > 0 ? { sources: states } : {}) };
}

export type MarketUpdatesDeps = { updates: Pick<PluginUpdates, 'view' | 'update' | 'setAuto' | 'onChange'>; /** The private sources' names and lines. */ sources?: UpdatesSources };

/**
 * `market.updates`, `market.update {id, force?}` (a user gesture: it installs) and `market.setAutoPlugins {on}` (on is a user
 * gesture too: it starts downloads; off is not), each for the main window only, and the `market.updates.changed` event to it. Arguments are
 * picked and type-checked (`bad_params`); an id is looked up by the module as a value, never as a key. Returns the stop function: it removes
 * the updates listener.
 */
export function registerMarketUpdates(server: HostUiServer, d: MarketUpdatesDeps): () => void {
  const view = (): PluginUpdatesView => updatesViewOf(d.updates.view(), d.sources);
  server.register('market.updates', (_p, from) => { mainOnly(from); return view(); });
  server.register('market.update', async (p, from, _wc, meta): Promise<MarketUpdateResult> => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'updating needs a user gesture');
    if (!isObj(p) || Object.keys(p).some(k => k !== 'id' && k !== 'force')) throw coded('bad_params', 'id and force only');
    const { id, force } = p;
    if (typeof id !== 'string' || id.length === 0 || id.length > 256) throw coded('bad_params', 'id');
    if (force !== undefined && typeof force !== 'boolean') throw coded('bad_params', 'force');
    const r = await d.updates.update(id, force === true ? { force: true } : {});
    return r.phase === 'updated' ? { id: r.id, phase: 'updated', version: r.version } : rowCopy(r, d.sources);
  });
  server.register('market.setAutoPlugins', (p, from, _wc, meta) => {
    mainOnly(from);
    const on = isObj(p) && Object.keys(p).every(k => k === 'on') ? p.on : undefined;
    if (typeof on !== 'boolean') throw coded('bad_params', 'on');
    if (on && !meta.gesture) throw coded('not_permitted', 'turning automatic updates on needs a user gesture'); // it starts downloads; off needs none
    d.updates.setAuto(on);
    return view();
  });
  return d.updates.onChange(() => server.emit('market.updates.changed', view(), 'main'));
}

// ---- plugin sources ------------------------------------------------------------------------------

export type MarketSourcesUiDeps = {
  /** The store's reads: the list, one source, the rules' check, the file's status, whether this start set a damaged file aside, a removed or unknown source. */
  store: Pick<SourceStore, 'list' | 'get' | 'check' | 'status' | 'setAside' | 'bindingOf'>;
  /** The index clients (MarketSources): a source's client for its state, a trial of an address and keys, a check now. */
  sources: Pick<MarketSources, 'client' | 'trial' | 'checkNow'>;
  /** Add, Change key and Remove with the plugins that follow them (SourcePlugins); `refresh` reads a store that was held at start again and applies the holds. */
  plugins: Pick<SourcePlugins, 'add' | 'remove' | 'changeKey' | 'orphansFor' | 'refresh'>;
  /** The official index's row: its client's state and gate, and its address (host and path). */
  official: { client: Pick<MarketClient, 'state' | 'installGate'>; address: string };
  /** The "Check for updates" switch. */
  checksOn(): boolean;
  /** The registered name of an installed plugin (what a removal lists as turned off); the id when it is not registered. */
  nameOf(pluginId: string): string;
  /** A host notice (a source was removed). */
  notice?(n: { title: string; body: string }): void;
  /** The home grid and the Plugins rows are drawn again (their plugins' sources moved). */
  changed?(): void;
  now?(): number;
};

const NOTICE_NAMES = 5;
/** The removal notice: the source's name in quotes, then how many plugins are turned off and which; null when none is. */
export function sourceRemovedNotice(name: string, off: readonly string[]): { title: string; body: string } | null {
  if (off.length === 0) return null;
  const shown = off.slice(0, NOTICE_NAMES).join(', '), more = off.length > NOTICE_NAMES ? ` and ${off.length - NOTICE_NAMES} more` : '';
  return {
    title: `“${quoted(name)}” was removed.`,
    body: off.length === 1 ? `1 plugin is turned off: ${shown}. Its data is kept.` : `${off.length} plugins are turned off: ${shown}${more}. Their data is kept.`,
  };
}

const MAX_TEXT = 4096, MAX_KEY_LINES = 16;
const refusalView = (r: SourceRefusal): SourceRefusalView => ({ field: r.field, code: r.code, text: refusalText(r) });
const refused = (refusals: SourceRefusal[]): SourceFailure => ({ ok: false, refusals: refusals.map(refusalView) });
const failed = (reason: keyof typeof SOURCE_FAILURE_COPY, text?: string): SourceFailure => ({ ok: false, reason, text: text ?? SOURCE_FAILURE_COPY[reason] });
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? '');
const unavailable = (): Error => coded('unavailable', 'plugin sources are not available now');
const refusalsOf = (e: unknown): SourceRefusal[] => (Array.isArray((e as { refusals?: unknown })?.refusals) ? (e as { refusals: SourceRefusal[] }).refusals : []);

/** A store or source-plugins error as the call answers it: the rules' refusals as a result, a held or unwritable store `unavailable`, a missing source `not_found`. */
function failureOf(e: unknown): SourceFailure {
  const c = codeOf(e);
  if (c === 'refused') return refused(refusalsOf(e));
  if (c === 'not_found') throw coded('not_found', 'source');
  if (c.length > 0) throw unavailable(); // busy, no_id, a write's error code
  throw e;
}

/** `keys` of a call: an array of at most 16 strings of at most 4096 characters. Whether they are keys is the store's rule. */
function keyLines(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MAX_KEY_LINES || v.some(k => typeof k !== 'string' || k.length > MAX_TEXT)) throw coded('bad_params', 'keys');
  return v as string[];
}
const text = (v: unknown, field: string): string => { if (typeof v !== 'string' || v.length > MAX_TEXT) throw coded('bad_params', field); return v; };
/** A draft: exactly `name`, `indexUrl` and `keys` (and, for an add, `restore`); the page's text is untrusted and checked by the store. */
function draftOf(p: unknown, extra: readonly string[] = []): SourceDraft {
  if (!isObj(p) || Object.keys(p).some(k => k !== 'name' && k !== 'indexUrl' && k !== 'keys' && !extra.includes(k))) throw coded('bad_params', 'name, indexUrl and keys only');
  return { name: text(p.name, 'name'), indexUrl: text(p.indexUrl, 'indexUrl'), keys: keyLines(p.keys) };
}
function sourceIdParam(v: unknown): string {
  if (typeof v !== 'string' || !SOURCE_ID.test(v)) throw coded('bad_params', 'id');
  return v;
}

/**
 * `market.sources.list`, `.check`, `.add`, `.edit` (Change key) and `.remove`, each for the main window only; `add`, `edit` and `remove` need a user
 * gesture. Every line the dialogs show is finished here (SOURCE_REFUSAL_COPY, SOURCE_FAILURE_COPY): the page builds none. An add checks the rules, then fetches
 * and verifies the list with the keys given (the page's own check is not trusted), then keeps the source and rebinds the plugins it takes back; a held store
 * is `unavailable`. After each call SourcePlugins.refresh() reads a store that was held at start again, so held plugins come back without a restart. No log line.
 */
export function registerMarketSources(server: HostUiServer, d: MarketSourcesUiDeps): void {
  const now = d.now ?? Date.now;
  const keyViews = (lines: readonly string[]): SourceKeyView[] => lines.map(l => { const k = sourceKeyInfo(l); return { keyId: k.keyId, fingerprint: k.fingerprint }; });
  const stateOf = (client: Pick<MarketClient, 'state'> | undefined): IndexState => (client ? indexStateView(client.state()) : { phase: 'idle', held: null });
  const gateOfClient = (client: Pick<MarketClient, 'installGate'> | undefined): MarketGate => (client ? gateOf(client) : 'none');
  const rowOf = (s: PrivateSource): SourceRowView => {
    const c = d.sources.client(s.id);
    return { id: s.id, name: s.name, address: addressOf(s.indexUrl), indexUrl: s.indexUrl, keys: keyViews(s.keys), state: stateOf(c), gate: gateOfClient(c) };
  };
  const done = (): void => { try { d.plugins.refresh(); } catch { /* the next change tries again */ } d.changed?.(); };

  server.register('market.sources.list', (_p, from): SourcesView => {
    mainOnly(from);
    return {
      official: { name: OFFICIAL_SOURCE_NAME, address: d.official.address, state: stateOf(d.official.client), gate: gateOfClient(d.official.client) },
      sources: d.store.list().map(rowOf), limit: MAX_SOURCES, everyHours: INDEX_EVERY_MS / 3_600_000, setAside: d.store.setAside(), busy: d.store.status() === 'busy', checksOn: d.checksOn(),
    };
  });

  type Vetted = { ok: true; value: { name: string; indexUrl: string; keys: string[] }; listings: number };
  /** The rules, then the trial: the draft as it would be kept (name trimmed, keys as key lines) with the list's size, or the failure to answer. */
  const vetted = async (draft: SourceDraft): Promise<Vetted | SourceFailure> => {
    let c: ReturnType<SourceStore['check']>;
    try { c = d.store.check(draft); } catch (e) { return failureOf(e); }
    if (!c.ok) return refused(c.refusals);
    const t = await d.sources.trial(c.value.indexUrl, c.value.keys);
    if (!t.ok) return failed(t.reason);
    return { ok: true, value: c.value, listings: t.listings };
  };
  const isVetted = (v: Vetted | SourceFailure): v is Vetted => v.ok;

  server.register('market.sources.check', async (p, from): Promise<SourceCheckResult | SourceStateView> => {
    mainOnly(from);
    if (isObj(p) && 'indexUrl' in p) { // the Add dialog: nothing is saved
      const v = await vetted(draftOf(p));
      if (!isVetted(v)) return v;
      let restore: { plugins: { id: string; name: string }[]; keys: { keyId: string; fingerprint: string }[] } | undefined;
      try {
        const o = d.plugins.orphansFor(v.value.indexUrl, v.value.keys);
        if (o.rotated.length > 0) restore = { plugins: o.rotated.map(x => ({ id: x.id, name: d.nameOf(x.id) })), keys: [...new Map(o.rotated.flatMap(x => x.keys).map(k => [k.keyId + k.fingerprint, k] as const)).values()] };
      } catch { restore = undefined; } // the records are held: the dialog asks nothing now, the add reports what stays off
      return { ok: true, keys: keyViews(v.value.keys), listings: v.listings, reviewed: false, ...(restore ? { restore } : {}) };
    }
    const q: unknown = p;
    if (!isObj(q) || Object.keys(q).some(k => k !== 'id' && k !== 'keys')) throw coded('bad_params', 'id and keys only');
    const id = sourceIdParam(q.id);
    const s = d.store.get(id);
    if (!s) throw coded('not_found', 'source');
    if (q.keys !== undefined) { // Change key's check: the new keys against a list fetched just now
      const k = checkSourceKeys(keyLines(q.keys));
      if (!k.ok) return refused([k.refusal]);
      const t = await d.sources.trial(s.indexUrl, k.keys);
      if (!t.ok) return failed(t.reason, t.reason === 'not_verified' ? KEY_CHANGE_NOT_VERIFIED_COPY : undefined);
      return { ok: true, keys: keyViews(k.keys), listings: t.listings, reviewed: false };
    }
    // "Check now" of one source: like the Marketplace's, nothing is sent within 30 s of a check that ended well.
    const st = d.sources.client(id)?.state();
    if (!(st && st.phase === 'ok' && now() - st.checkedAt < MANUAL_CHECK_MIN_MS)) await d.sources.checkNow(id);
    done();
    const c2 = d.sources.client(id);
    return { id, name: s.name, state: stateOf(c2), gate: gateOfClient(c2) };
  });

  server.register('market.sources.add', async (p, from, _wc, meta): Promise<SourceAddResult> => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'adding a source needs a user gesture');
    const draft = draftOf(p, ['restore']);
    const restore = (p as Record<string, unknown>).restore;
    if (restore !== undefined && typeof restore !== 'boolean') throw coded('bad_params', 'restore');
    const v = await vetted(draft);
    if (!isVetted(v)) return v;
    try {
      const r = d.plugins.add(v.value, restore === true ? { restore: true } : {});
      done();
      return { ok: true, source: rowOf(r.source), restored: r.restored, rotated: r.rotated.map(x => x.id), ...(r.failed !== undefined ? { failed: r.failed } : {}) };
    } catch (e) { return failureOf(e); }
  });

  server.register('market.sources.edit', async (p, from, _wc, meta): Promise<SourceEditResult> => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'changing a key needs a user gesture');
    if (!isObj(p) || Object.keys(p).some(k => k !== 'id' && k !== 'keys')) throw coded('bad_params', 'id and keys only');
    const id = sourceIdParam(p.id), lines = keyLines(p.keys);
    const s = d.store.get(id);
    if (!s) throw coded('not_found', 'source');
    const k = checkSourceKeys(lines);
    if (!k.ok) return refused([k.refusal]);
    const t = await d.sources.trial(s.indexUrl, k.keys); // the old key stays in use unless the list fetched now verifies with the new one
    if (!t.ok) return failed(t.reason, t.reason === 'not_verified' ? KEY_CHANGE_NOT_VERIFIED_COPY : undefined);
    try {
      const r = d.plugins.changeKey(id, k.keys);
      done();
      return { ok: true, source: rowOf(r.source), ...(r.failed !== undefined ? { failed: r.failed } : {}) }; // the records' rewrite is tried again
    } catch (e) { return failureOf(e); }
  });

  server.register('market.sources.remove', (p, from, _wc, meta): SourceRemoveResult => {
    mainOnly(from);
    if (!meta.gesture) throw coded('not_permitted', 'removing a source needs a user gesture');
    if (!isObj(p) || Object.keys(p).some(k => k !== 'id')) throw coded('bad_params', 'id only');
    const id = sourceIdParam(p.id);
    const name = d.store.get(id)?.name;
    if (name === undefined) throw coded('not_found', 'source');
    let r: ReturnType<SourcePlugins['remove']>;
    try { r = d.plugins.remove(id); } catch (e) { failureOf(e); throw e; } // a refusal cannot come from a removal: failureOf throws the coded error
    const off = r.off === null ? null : r.off.map(pid => ({ id: pid, name: d.nameOf(pid) }));
    const n = off === null ? null : sourceRemovedNotice(name, off.map(x => x.name));
    if (n !== null) { try { d.notice?.(n); } catch { /* the notice is a courtesy */ } }
    done();
    return { ok: true, name, off };
  });
}
