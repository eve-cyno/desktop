// The host side of the vault: which scopes a sign-in round asks for (bundle, installed plugins), which characters lack some, the
// add rounds, and a resumable re-auth queue. `cynod` keeps tokens and runs the rounds; this module drives them. Pure (no
// Electron import): the browser opener, the clock and the RPC come in through the constructor. It never logs a character name or id.
import * as path from 'node:path';
import esiScopes from './schemas/esi-scopes.json';
import { openAuthorizeUrl } from './authurl';
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import { waitVaultUsable } from './vaultwait';
import { coded } from './errors';
import { optionalOf, perCharacterGroupOf } from './optional';
import type { ManifestV1 } from './manifest';

export type Bundle = 'standard' | 'allRead' | 'everything';
/** The ESI access bundles, least first. `everything` is every registered scope, the three write scopes included. */
export const BUNDLES: readonly Bundle[] = ['standard', 'allRead', 'everything'];
const isBundle = (v: unknown): v is Bundle => typeof v === 'string' && (BUNDLES as readonly string[]).includes(v);
/** `reason` is one of probing, keychain_unavailable, sso_unavailable, vault_corrupt (characters.json unreadable; vault.setAside starts empty). */
export type VaultState = { available: boolean; reason?: string };
/** Wait codes that make no progress when repeated: a re-auth chain stops on them. */
export const NO_PROGRESS_CODES = new Set(['keychain_unavailable', 'port_busy', 'sso_unavailable', 'vault_corrupt', 'internal']);
export type VaultCharacter = { id: number; name: string; scopes: string[]; missing: string[]; refreshedAt: number; needsReauth: boolean };
/**
 * One plugin's per-character scopes of one group for one character (the Characters page line): the plugin's granted ESI scopes the registry
 * marks per character (`perCharacter`, optional or required) that the bundle does not hold and that `group` names ("corporation data",
 * "saving fittings"). `on`: the token holds them all. `asked`: a live queue item asks them (a turn-on whose round is open or waits).
 */
export type OptionalLine = { pluginId: string; group: string; scopes: string[]; on: boolean; asked: boolean };
export type VaultCharacterView = VaultCharacter & { optional: OptionalLine[] };
/** A wait code that leaves the item pending, a vault.beginAdd error, or `internal` (the URL check or the open failed). */
export type PendingReason = 'timeout' | 'wrong_character' | 'sso_error' | 'keychain_unavailable' | 'port_busy' | 'sso_unavailable' | 'vault_corrupt' | 'internal';
export type QueueItem = {
  id: string; characterId: number; scopes: string[]; state: 'pending' | 'running' | 'done' | 'skipped'; reason?: PendingReason; updatedAt: number;
};
/**
 * `code` is set when the round failed before it started (nothing was opened; `cancelled` after cancelStart); its result also reaches onRound,
 * after the caller has the Round. A Round that comes back with any `code` made no progress: a chain stops on it whatever the code is.
 */
export type Round = {
  roundId: string; kind: 'add' | 'reauth'; itemId?: string; deadline: number; code?: string; /** The scope ids the round asks for (set once the round is open). */ scopes?: string[];
  /** A re-authorisation that adds per-character scopes (a turn-on or a plugin's characters.open): those ids, as asked; absent when none. */ extra?: string[];
};
export type RoundResult = { roundId: string; code?: string; duplicate?: boolean; characterId?: number };
/**
 * `esi`: every granted scope, required and allowed optional. `perCharacter`: the granted ESI scopes the registry marks per
 * character, optional or required (vaultGrants); they are asked only of the characters the user turns them on for, never through
 * needed() or the add round. Absent: none.
 */
export type GrantView = { pluginId: string; characters: 'none' | 'selected' | 'all'; selected: number[]; esi: string[]; perCharacter?: string[] };

type VaultRec = { pluginId: string; granted: { characters: GrantView['characters']; selected: number[]; esi: string[] } };

/**
 * The grant records of the plugins that are registered right now; a record left by an uninstalled plugin adds no scopes. `perCharacter`: every granted
 * scope the registry marks per character. Asking per character is the scope's property in the registry, never
 * how a plugin lists it, so a marked scope is per character whether the manifest lists it optional or required, or no longer lists it, and it never
 * fans out to every covered character. `esiOf`: the manifest's required and optional `esi`, which give only the order of the Characters line:
 * the optional list, then the required one, then the rest in the record's order.
 */
export function vaultGrants(
  recs: readonly VaultRec[], registered: (id: string) => boolean,
  esiOf: (id: string) => { required: readonly string[]; optional: readonly string[] } | undefined = () => undefined,
): GrantView[] {
  return recs.filter(r => registered(r.pluginId)).map(r => {
    const m = esiOf(r.pluginId);
    const held = r.granted.esi.filter(s => PER_CHARACTER.has(s));
    const perCharacter = [...new Set([...(m?.optional ?? []), ...(m?.required ?? [])].filter(s => held.includes(s)).concat(held))];
    return { pluginId: r.pluginId, characters: r.granted.characters, selected: r.granted.selected, esi: r.granted.esi, perCharacter };
  });
}

/** What main.ts hands the vault: the registered plugins' records, read against their registered manifests. */
export function grantsForVault(recs: readonly VaultRec[], registered: (id: string) => boolean, manifestOf: (id: string) => ManifestV1 | undefined): GrantView[] {
  return vaultGrants(recs, registered, id => {
    const m = manifestOf(id);
    return m ? { required: m.permissions.esi ?? [], optional: optionalOf(m).esi ?? [] } : undefined;
  });
}

/**
 * The ESI scopes of the plugins that ask for characters (all or selected): what the first-run wizard's sign-in adds before any grant exists. A scope the
 * registry marks per character is left out, required or not: it is asked only of a character the user turns it on for.
 */
export function plannedScopes(asks: readonly { characters: GrantView['characters']; esi: readonly string[] }[]): string[] {
  return asks.filter(a => a.characters !== 'none').flatMap(a => a.esi.filter(s => !PER_CHARACTER.has(s)));
}

/** The RPC to `cynod` (test builds pass a scripted fake, `hostapi/fakecynod.ts`, to `startProduct` as `vaultCall`). */
export type CynodCall = (method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>;

export type VaultDeps = {
  call: CynodCall;
  /** Opens a URL in the user's system browser (Electron's shell.openExternal, or xdg-open in a real-session test). */
  open: (url: string) => Promise<void>;
  clientId: string;
  /** The loopback callback port of this build (the production one unless a test build overrides it). */
  port: number;
  grants: () => GrantView[];
  /** ESI scopes an add round asks on top of the grants (the first-run wizard: plugins still switched on in step 2 that hold no grant yet). Never part of `needed`. */
  planned?: () => string[];
  /** <userData>/vault-queue.json; vault-settings.json is written next to it. */
  file: string;
  now?: () => number;
  /** The sidecar's events: `cynod.started` resets the state to probing and reads it again. */
  events?: { on(event: string, fn: (data: unknown) => void): unknown };
  /** The pause between polls while a user-started round waits for the keychain probe (a test passes a fake clock). */
  sleep?: (ms: number) => Promise<void>;
  // `now` and `sleep` must move together: a frozen `now` with no `sleep` polls forever while the vault stays unavailable.
};

type Row = { id: number; name: string; scopes: string[]; refreshedAt: number; needsReauth: boolean };

const registered = new Set(esiScopes.registered as string[]);
/** The registry's per-character scopes (optional.ts PER_CHARACTER_SCOPES reads the same list; perCharacterGroupOf names each one's group). */
const PER_CHARACTER = new Set(esiScopes.perCharacter as string[]);
/** What a grant asks of every covered character: its scopes minus the per-character ones. */
const plainEsi = (g: GrantView): string[] => { const per = new Set(g.perCharacter ?? []); return g.esi.filter(s => !per.has(s)); };
const covers = (g: GrantView, id: number): boolean => g.characters === 'all' || (g.characters === 'selected' && g.selected.includes(id));
/** What each bundle asks a sign-in for. A write scope a token holds is still used only through a plugin's grant and a user gesture per call. */
const BUNDLE_SCOPES: Readonly<Record<Bundle, readonly string[]>> = { standard: esiScopes.standard, allRead: esiScopes.allRead, everything: esiScopes.registered };
/** The registry's read bundle: a plugin's re-authorisation for its reads (optionalLacking `reads`) asks no per-character scope outside it. */
const ALL_READ = new Set(esiScopes.allRead as string[]);
/** The three write scopes of the registration (cynod/tools/genroutes writeScopes). Other scopes outside allRead (e.g. search_structures, structure_markets) are reads. */
const WRITE_SCOPES = new Set(['esi-ui.write_waypoint.v1', 'esi-ui.open_window.v1', 'esi-fittings.write_fittings.v1']);
const BEGIN_ERRORS = new Set(['port_busy', 'sso_unavailable', 'keychain_unavailable']);
const WAIT_PENDING = new Set(['timeout', 'wrong_character', 'sso_error', 'keychain_unavailable']);
const ITEM_STATES = new Set(['pending', 'running', 'done', 'skipped']);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string => String((e as { code?: unknown })?.code ?? 'error');
const uniq = (xs: string[]): string[] => [...new Set(xs)].sort();
const REASONS = new Set(['timeout', 'wrong_character', 'sso_error', 'keychain_unavailable', 'port_busy', 'sso_unavailable', 'vault_corrupt', 'internal']);
// cynod sends RFC 3339 strings; a number is taken as epoch ms.
const epoch = (v: unknown): number => { const n = typeof v === 'number' ? v : Date.parse(String(v)); return Number.isFinite(n) ? n : 0; };
const busy = (): Error => Object.assign(new Error('a sign-in round is already open'), { code: 'busy' });

export class VaultService {
  private readonly now: () => number;
  private readonly settingsFile: string;
  private bundleName: Bundle = 'standard';
  private stateNow: VaultState = { available: false, reason: 'probing' };
  private rows: Row[] = [];
  private items: QueueItem[] = [];
  private seq = 0;
  private roundSeq = 0;
  private open = false;
  // A locked file (Windows) is left alone and never overwritten this session, as GrantStore does.
  private queueLocked = false;
  private settingsLocked = false;
  private skippedWarned = { queue: false, settings: false };
  private current?: { round: Round; itemId?: string; url: string };
  private cause: { pluginId: string; added: number; characterIds: number[] } | null = null;
  private listFns: (() => void)[] = [];
  // A start in its probe wait (cancelStart sets `cancelled`).
  private starting?: { cancelled: boolean; settled: Promise<void>; settle: () => void };
  // Items the user asked for with startReauthFor: kept by ensureScopes until done or skipped.
  private readonly pinned = new Set<string>();
  // The per-character scopes a queue item asks besides its `scopes` (a turn-on, a plugin's characters.open), by item id. In memory only: the queue
  // file keeps its 0.1.0 shape, so a restart forgets them and the Characters page offers the turn-on again.
  // One plugin's (`owner`; '' when the caller named none): another plugin's ask replaces it, never merges into it, so the dialog's Adds
  // note, which names one plugin, names every scope the round adds.
  private readonly extra = new Map<string, { owner: string; scopes: string[] }>();
  // Items pinned only for their extra (a turn-on): unpinned once the extra is cut to nothing, so they follow the usual rule then.
  private readonly extraPins = new Set<string>();
  // A cause ensureScopes could not use yet (the vault was closed or the list unreadable): the next run that can, applies it.
  private deferredCause?: { pluginId: string };
  private changeFns: ((s: VaultState) => void)[] = [];
  private roundFns: ((r: RoundResult) => void)[] = [];
  private pendingFns: ((p: boolean) => void)[] = [];

  constructor(private readonly d: VaultDeps) {
    this.now = d.now ?? Date.now;
    this.settingsFile = path.join(path.dirname(d.file), 'vault-settings.json');
    this.load();
    // A restarted sidecar may have another keychain state: nothing it said before counts until it answers again.
    d.events?.on('cynod.started', () => {
      this.setState({ available: false, reason: 'probing' });
      void this.init().then(() => this.ensureScopes()).catch(() => {});
    });
  }

  // ---- persistence ---------------------------------------------------------------------------------------------------
  private load(): void {
    const s = readJsonDetailed(this.settingsFile, v => isObj(v) && isBundle(v.bundle));
    if (s.status === 'ok') this.bundleName = (s.value as { bundle: Bundle }).bundle;
    if (s.status === 'busy') this.settingsLocked = true;
    const q = readJsonDetailed(this.d.file, v => isObj(v) && Array.isArray(v.items));
    if (q.status === 'busy') this.queueLocked = true;
    if (q.status !== 'ok') return;
    for (const raw of (q.value as { items: unknown[] }).items) {
      if (!isObj(raw) || typeof raw.id !== 'string' || typeof raw.characterId !== 'number' || !Array.isArray(raw.scopes) ||
        typeof raw.state !== 'string' || !ITEM_STATES.has(raw.state)) continue;
      const it: QueueItem = {
        id: raw.id, characterId: raw.characterId, scopes: raw.scopes.filter((x): x is string => typeof x === 'string'),
        state: raw.state === 'running' ? 'pending' : raw.state as QueueItem['state'], updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
      };
      if (typeof raw.reason === 'string' && REASONS.has(raw.reason)) it.reason = raw.reason as PendingReason;
      this.items.push(it);
      const n = Number(raw.id.replace(/^q/, ''));
      if (Number.isFinite(n)) this.seq = Math.max(this.seq, n);
    }
  }
  private warnSkipped(which: 'queue' | 'settings'): void {
    if (this.skippedWarned[which]) return;
    this.skippedWarned[which] = true;
    console.warn(`vault: ${which} file is locked, changes stay in memory this session`);
  }
  private saveQueue(): void {
    if (this.queueLocked) { this.warnSkipped('queue'); return; }
    try { writeFileAtomic(this.d.file, JSON.stringify({ version: 1, items: this.items })); }
    catch (e) { console.warn(`vault: queue not saved (${codeOf(e)})`); }
  }

  // ---- state and the character list ----------------------------------------------------------------------------------
  state(): VaultState { return { ...this.stateNow }; }
  onChange(fn: (s: VaultState) => void): void { this.changeFns.push(fn); }
  onRound(fn: (r: RoundResult) => void): void { this.roundFns.push(fn); }
  onPending(fn: (pending: boolean) => void): void { this.pendingFns.push(fn); }
  /** Fires once per successful list refresh (add, remove, vault.changed, a round's finish), after the queue, the cause and the round state are updated. Returns the unsubscribe. */
  onList(fn: () => void): () => void {
    this.listFns.push(fn);
    return () => { this.listFns = this.listFns.filter(f => f !== fn); };
  }

  /** Takes a `vault.state` event (or an answer) as the current state. */
  setState(s: VaultState): void {
    const next: VaultState = s.reason === undefined ? { available: s.available } : { available: s.available, reason: s.reason };
    if (JSON.stringify(next) === JSON.stringify(this.stateNow)) return;
    this.stateNow = next;
    for (const f of this.changeFns) try { f(this.state()); } catch { /* a listener must not stop the service */ }
  }
  private async readState(): Promise<VaultState> {
    try {
      const s = await this.d.call('vault.state') as VaultState;
      this.setState({ available: s?.available === true, ...(s?.reason ? { reason: s.reason } : {}) });
    } catch { /* keep the last known state */ }
    return this.state();
  }
  /** false when the list could not be read (the old rows stay). */
  private async refreshList(quiet = false): Promise<boolean> {
    try {
      const l = await this.d.call('vault.list') as unknown;
      if (!Array.isArray(l)) return false;   // not a list (null, an object): nothing is known, and an empty list is never invented (the sweep would delete every owner's rows)
      if (!l.every(c => isObj(c) && typeof c.id === 'number' && Number.isSafeInteger(c.id) && c.id > 0)) return false;   // one malformed entry: the list is not trusted as a whole, never a shorter one
      this.rows = l.filter(isObj).map(c => ({
        id: Number(c.id), name: String(c.name ?? ''), scopes: Array.isArray(c.scopes) ? c.scopes.filter((x): x is string => typeof x === 'string') : [],
        refreshedAt: epoch(c.refreshedAt), needsReauth: c.needsReauth === true,
      }));
      if (!quiet) this.fireList();
      return true;
    } catch { return false; /* keep the last known list */ }
  }
  private fireList(): void { for (const f of [...this.listFns]) try { f(); } catch { /* a listener must not stop the service */ } }
  /** Reads the state and the character list once (call after cynod starts). True when the list was read. */
  async init(): Promise<boolean> { await this.readState(); return this.refreshList(); }

  /**
   * The vault_corrupt panel's "Set it aside and start empty": cynod renames the unreadable file and probes again. The state flips later,
   * with a `vault.state` event (main.ts then reads the list), so nothing here assumes the new state.
   */
  async setAside(): Promise<void> {
    await this.d.call('vault.setAside');
    await this.readState();
  }

  /** The keychain panel's Retry: cynod probes again. Like setAside, the new state arrives with a `vault.state` event (main.ts then reads the list). */
  async retry(): Promise<void> {
    await this.d.call('vault.retry');
    await this.readState();
  }

  // ---- bundle and scopes ---------------------------------------------------------------------------------------------
  bundle(): Bundle { return this.bundleName; }
  /** Persists the choice, then queues re-auth for every character that now misses scopes. A failed save still applies the choice for this session, then answers `internal`. */
  async setBundle(b: Bundle): Promise<void> {
    if (!isBundle(b)) return;
    this.bundleName = b;
    let saved = true;
    try { if (this.settingsLocked) this.warnSkipped('settings'); else writeFileAtomic(this.settingsFile, JSON.stringify({ bundle: b })); }
    catch (e) { saved = false; console.warn(`vault: settings not saved (${codeOf(e)})`); }
    await this.ensureScopes();
    if (!saved) throw coded('internal', 'settings not saved');
  }
  private bundleScopes(b: Bundle = this.bundleName): string[] { return [...BUNDLE_SCOPES[b]]; }
  // The per-character scopes are never asked here: only a turn-on or a plugin's characters.open asks them, of one character (startReauthFor).
  private pluginScopes(pick: (g: GrantView) => boolean): string[] {
    return this.d.grants().filter(pick).flatMap(plainEsi).filter(s => registered.has(s));
  }
  private needed(id: number, b: Bundle = this.bundleName): string[] {
    return uniq([...this.bundleScopes(b), ...this.pluginScopes(g => covers(g, id))]);
  }
  /** The per-character scopes some grant covering the character holds, minus the bundle's (a bundle that holds one asks it of everyone). */
  private markedFor(id: number, pluginId?: string): string[] {
    const bundle = new Set(this.bundleScopes());
    // In the grants' (manifest) order, each once.
    return [...new Set(this.d.grants().filter(g => covers(g, id) && (pluginId === undefined || g.pluginId === pluginId)).flatMap(g => g.perCharacter ?? []))].filter(s => registered.has(s) && PER_CHARACTER.has(s) && !bundle.has(s));
  }
  /** `want` cut to what is still asked: per-character scopes a covering grant (the owner's, when named) holds and the character's token lacks. */
  private cutExtra(id: number, want: readonly string[], owner = ''): string[] {
    const wanted = new Set(want);
    const held = new Set(this.rows.find(r => r.id === id)?.scopes ?? []);
    return this.markedFor(id, owner === '' ? undefined : owner).filter(s => wanted.has(s) && !held.has(s)); // in the grants' order (the dialog's Adds note)
  }
  /**
   * The plugin's per-character scopes this character's token lacks (what a turn-on adds); null when the plugin holds no grant that covers the
   * character (an unknown, unregistered or uninstalled plugin, or a narrowed or revoked Characters grant). [] when nothing is left to turn on.
   * `group`: only that group's scopes, the one Characters line whose Turn on was pressed (a plugin holding both groups has two).
   * `reads`: only scopes of the registry's read bundle (allRead), so no write
   * scope and no read scope outside it (a portal scope such as structure_markets). A plugin's characters.open re-authorisation asks with it: saving
   * fittings and a group outside allRead are switched on only by the user's Turn on of that group, and a re-authorisation for the plugin's reads never
   * adds them. Every group the plugin holds as granted is asked; a group whose scopes the plugin does not hold (a declined optional row) is not.
   */
  optionalLacking(characterId: number, pluginId: string, only: { group?: string; reads?: true } = {}): string[] | null {
    if (!this.d.grants().some(g => g.pluginId === pluginId && covers(g, characterId))) return null;
    const held = new Set(this.rows.find(r => r.id === characterId)?.scopes ?? []);
    return this.markedFor(characterId, pluginId).filter(s => !held.has(s) && (only.group === undefined || perCharacterGroupOf(s) === only.group) && !(only.reads && !ALL_READ.has(s)));
  }
  /** How many characters the queue would hold after a switch to bundle `b`: those missing a scope under it, and those with a dead sign-in. */
  switchQueueCount(b: Bundle): number {
    return this.rows.filter(r => r.needsReauth || this.needed(r.id, b).some(sc => !r.scopes.includes(sc))).length;
  }
  /** The scope ids an add round asks for now (the bundle's, what the plugins with all-characters grants need, and, while the first-run wizard is open, the scopes of the plugins kept in step 2: `planned`): the wizard's step 2 lists them. */
  addScopeIds(): string[] { return this.addScopes(); }
  private addScopes(): string[] { return uniq([...this.bundleScopes(), ...this.pluginScopes(g => g.characters === 'all'), ...(this.d.planned?.() ?? []).filter(s => registered.has(s))]); }

  characters(): VaultCharacterView[] {
    return this.rows.map(r => ({
      id: r.id, name: r.name, scopes: [...r.scopes], refreshedAt: r.refreshedAt, needsReauth: r.needsReauth, missing: this.needed(r.id).filter(s => !r.scopes.includes(s)),
      optional: this.optionalLines(r),
    }));
  }
  private optionalLines(r: Row): OptionalLine[] {
    const live = this.items.filter(i => i.characterId === r.id && (i.state === 'pending' || i.state === 'running')).map(i => this.extra.get(i.id)).filter(e => e !== undefined);
    return this.d.grants().filter(g => covers(g, r.id)).flatMap(g => {
      const marked = this.markedFor(r.id, g.pluginId);
      // asked: a live item asks this plugin's scopes (its own extra, or one no caller named)
      const asking = new Set(live.filter(e => e.owner === '' || e.owner === g.pluginId).flatMap(e => e.scopes));
      // One line per group the plugin holds ("corporation data", "saving fittings"), in the order its scopes come, each on or asked by its own scopes
      const groups = [...new Set(marked.map(s => perCharacterGroupOf(s) ?? ''))];
      return groups.map(group => {
        const scopes = marked.filter(s => (perCharacterGroupOf(s) ?? '') === group);
        const on = scopes.every(s => r.scopes.includes(s));
        return { pluginId: g.pluginId, group, scopes, on, asked: !on && scopes.some(s => asking.has(s)) };
      });
    });
  }

  // ---- the queue -----------------------------------------------------------------------------------------------------
  queue(): QueueItem[] { return this.items.map(i => ({ ...i, scopes: [...i.scopes] })); }
  progress(): { done: number; total: number } { return { done: this.items.filter(i => i.state === 'done').length, total: this.items.length }; }

  /** The plugin whose grant last queued characters, until the queue has no pending item (so that re-auth prompts do not tire the user). */
  lastCause(): { pluginId: string; added: number; characterIds: number[] } | null { return this.cause ? { ...this.cause, characterIds: [...this.cause.characterIds] } : null; }
  /** True when the cause's grant asks a write scope, which "all read-only" lacks: that switch alone would not clear the queue it caused. A read scope outside allRead does not count. */
  causeNeedsWrite(): boolean {
    const c = this.cause;
    if (!c) return false;
    const g = this.d.grants().find(x => x.pluginId === c.pluginId);
    return (g ? plainEsi(g) : []).some(sc => registered.has(sc) && WRITE_SCOPES.has(sc));
  }
  /** True when the cause's grant asks a registered scope that "all read-only" lacks (a write scope or a read scope outside it): only the widest bundle clears that queue. */
  causeNeedsEverything(): boolean {
    const c = this.cause;
    if (!c) return false;
    const allRead = new Set(this.bundleScopes('allRead'));
    const g = this.d.grants().find(x => x.pluginId === c.pluginId);
    return (g ? plainEsi(g) : []).some(sc => registered.has(sc) && !allRead.has(sc));
  }

  /**
   * Queues one item per character that misses scopes (merging into its pending item), and drops pending items nothing needs any more.
   * Returns how many characters this call newly queued; with a `cause` and added >= 1 the cause is kept for lastCause().
   */
  async ensureScopes(cause?: { pluginId: string }): Promise<{ added: number }> {
    // While the keychain is probing or locked vault.list fails with keychain_unavailable (never an empty list); the list is trusted only now.
    // Gated like a round: only the keychain stops it. Under sso_unavailable the store is open and the list is real.
    const st = await this.readState();
    if (!st.available && st.reason !== 'sso_unavailable') { if (cause) this.deferredCause = { pluginId: cause.pluginId }; return { added: 0 }; }
    // A list that could not be read says nothing about who is in the vault: never prune or enqueue against stale rows.
    if (!(await this.refreshList(true))) { if (cause) this.deferredCause = { pluginId: cause.pluginId }; return { added: 0 }; }
    const queued: QueueItem[] = [];
    let changed = false;
    const live = (i: QueueItem) => i.state !== 'done';
    const byId = new Map(this.characters().map(c => [c.id, c]));
    // What a character needs queued: its missing scopes, or (a dead refresh token, nothing missing) the scopes it holds.
    const want = (c: VaultCharacter): string[] => c.missing.length > 0 ? c.missing : c.needsReauth ? c.scopes : [];
    // The per-character extra is cut to what a covering grant still holds and the token lacks (a decline, a narrowed or revoked Characters grant, an
    // uninstall, a round that succeeded); a turn-on item whose extra is gone is no longer pinned for it. `scopes` below is rewritten, never the extra.
    for (const [itemId, ex] of [...this.extra]) {
      const it = this.items.find(i => i.id === itemId);
      const cut = it && it.state !== 'done' && byId.has(it.characterId) ? this.cutExtra(it.characterId, ex.scopes, ex.owner) : [];
      if (cut.length > 0) { this.extra.set(itemId, { owner: ex.owner, scopes: cut }); continue; }
      this.extra.delete(itemId);
      if (this.extraPins.delete(itemId)) this.pinned.delete(itemId);
    }
    const keep = this.items.filter(i => i.state === 'running' || i.state === 'done' || (this.pinned.has(i.id) && byId.has(i.characterId)) || (byId.has(i.characterId) && want(byId.get(i.characterId)!).length > 0));
    if (keep.length !== this.items.length) { this.items = keep; changed = true; }
    for (const id of [...this.extra.keys()]) if (!this.items.some(i => i.id === id)) { this.dropExtra(id); this.pinned.delete(id); }
    for (const c of byId.values()) {
      const w = want(c);
      if (w.length === 0) continue;
      const has = this.items.find(i => i.characterId === c.id && live(i));
      if (has) {
        if (has.state === 'pending' && has.scopes.join() !== w.join()) { has.scopes = [...w]; has.updatedAt = this.now(); changed = true; }
        continue;
      }
      if (!this.items.some(live)) this.items = []; // the queue was empty: counting starts again
      const fresh: QueueItem = { id: `q${++this.seq}`, characterId: c.id, scopes: [...w], state: 'pending', updatedAt: this.now() };
      this.items.push(fresh);
      queued.push(fresh);
      changed = true;
    }
    if (changed) this.saveQueue();
    // The cause is credited only for characters this plugin's grant made miss a scope: a run queued for another reason (a revoked
    // grant, a new character, the bundle) is not put on it.
    const why = cause ?? this.deferredCause;
    this.deferredCause = undefined;
    const whyGrant = why ? this.d.grants().find(g => g.pluginId === why.pluginId) : undefined;
    const asked = new Set(whyGrant ? plainEsi(whyGrant) : []); // the per-character scopes never queue anyone, so they never name a cause
    const byPluginItems = queued.filter(i => i.scopes.some(sc => asked.has(sc)));
    const byPlugin = byPluginItems.length;
    const added = queued.length;
    if (why && byPlugin >= 1) this.cause = { pluginId: why.pluginId, added: byPlugin, characterIds: byPluginItems.map(i => i.characterId) };
    else if (!this.items.some(i => i.state === 'pending')) this.cause = null;
    this.fireList();
    return { added };
  }

  /** How many characters wait for a re-authorisation (the status row and the palette). */
  reauthCount(): number { return this.items.filter(i => i.state === 'pending' || i.state === 'skipped').length; }

  /**
   * A new re-authorisation round starts from the characters that need it now: skipped, cancelled and declined items come back, finished
   * ones are dropped. Returns the ids of the items this round will run.
   */
  beginReauthRun(): string[] {
    this.items = this.items.filter(i => i.state !== 'done');
    this.retrySkipped();
    this.saveQueue();
    return this.items.filter(i => i.state === 'pending').map(i => i.id);
  }

  retrySkipped(): void {
    let changed = false;
    for (const i of this.items) if (i.state === 'skipped') { i.state = 'pending'; delete i.reason; i.updatedAt = this.now(); changed = true; }
    if (changed) this.saveQueue();
  }

  async suggestions(): Promise<string[]> {
    // logs.localCharacters marks `authorised` from the vault, which reads false while it is closed: answer nothing then; only the SSO being down leaves the keychain, and so the vault, readable.
    if (!this.stateNow.available && this.stateNow.reason !== 'sso_unavailable') return [];
    try {
      const l = await this.d.call('logs.localCharacters') as unknown[];
      const inVault = new Set(this.rows.map(r => r.id));
      return (Array.isArray(l) ? l : []).filter(isObj)
        .filter(c => c.authorised !== true && !inVault.has(Number(c.characterId))).map(c => String(c.name)).filter(n => n !== '');
    } catch { return []; }
  }

  /** The ids the vault holds, read fresh and only when the list is real (the keychain is open, or only the SSO is down); null otherwise (the owner-delete layer re-reads it after a failed remove). */
  async trustedIds(): Promise<number[] | null> {
    const st = await this.readState();
    if (!st.available && st.reason !== 'sso_unavailable') return null;
    if (!(await this.refreshList(true))) return null;
    return this.rows.map(r => r.id);
  }

  /** Removes the character. One the vault no longer holds (`unknown_character`: a second click behind a slow remove) counts as removed. */
  async remove(characterId: number): Promise<void> {
    try { await this.d.call('vault.remove', { characterId }); }
    catch (e) { if (codeOf(e) !== 'unknown_character') throw e; }
    this.items = this.items.filter(i => i.characterId !== characterId);
    this.saveQueue();
    await this.refreshList();
  }

  // ---- rounds --------------------------------------------------------------------------------------------------------
  /** The request does not depend on which game account the user means: the EVE page decides (the sign-in step shows the "Switch user" note). */
  startAddRound(): Promise<Round> {
    return this.startRound('add', undefined);
  }

  /**
   * Re-authorises one character first: queues it (held scopes plus needed) when absent, then starts it. `busy` while a round is open. `pin` false: a plugin asked
   * (characters.open), not the user, so a later ensureScopes keeps the item only while the character needs something.
   * `extra`: per-character scopes this round adds for this character (a turn-on, or a plugin's characters.open). It is cut here and
   * at every ensureScopes to what a grant covering the character holds as per-character and the token lacks, so nothing else can ride on it; it is
   * kept beside the item in memory only. A pinned item with extra stays while that extra is wanted. `owner`: the plugin the extra is for. The
   * same plugin's extra merges; another plugin's replaces it, and an item pinned only for the replaced extra is unpinned.
   */
  async startReauthFor(characterId: number, pin = true, extra: readonly string[] = [], owner = ''): Promise<Round> {
    if (this.open) throw busy();
    const row = this.rows.find(r => r.id === characterId);
    let item = this.items.find(i => i.characterId === characterId && i.state !== 'done');
    if (!item) {
      if (!row) throw Object.assign(new Error('character not in the vault'), { code: 'not_found' });
      if (!this.items.some(i => i.state !== 'done')) this.items = [];
      item = { id: `q${++this.seq}`, characterId, scopes: uniq([...row.scopes, ...this.needed(characterId)]), state: 'pending', updatedAt: this.now() };
      this.items.push(item);
      this.saveQueue();
    } else if (item.state === 'skipped') { item.state = 'pending'; delete item.reason; item.updatedAt = this.now(); }
    const ex = this.cutExtra(characterId, extra, owner);
    if (ex.length > 0) {
      const old = this.extra.get(item.id);
      const mine = old !== undefined && old.owner === owner;
      if (old && !mine && this.extraPins.delete(item.id)) this.pinned.delete(item.id); // never merge or keep pinning another plugin's extra
      this.extra.set(item.id, { owner, scopes: mine ? this.cutExtra(characterId, [...old.scopes, ...ex], owner) : ex });
      if (pin && !this.pinned.has(item.id)) this.extraPins.add(item.id);
    }
    if (pin) this.pinned.add(item.id); // the user asked for this one: a later ensureScopes keeps it, even when the vault sees nothing missing
    return this.startRound('reauth', item);
  }

  /** Opens the open round's authorize URL again. Throws `not_found` for an unknown or finished round. */
  reopen(roundId: string): void {
    const cur = this.current;
    if (!cur || cur.round.roundId !== roundId) throw Object.assign(new Error('no such open round'), { code: 'not_found' });
    openAuthorizeUrl(cur.url, { clientId: this.d.clientId, port: this.d.port, open: this.d.open }).catch(e => console.warn(`vault: reopen failed (${codeOf(e)})`));
  }

  /** The first pending item's re-auth round, or null when none is pending. Throws code `busy` while a round is open. */
  async startNextReauth(): Promise<Round | null> {
    if (this.open) throw busy();
    const item = this.items.find(i => i.state === 'pending');
    if (!item) return null;
    return this.startRound('reauth', item);
  }

  /** Cancel while a start is not yet open (waiting for the keychain probe, or in vault.beginAdd): it ends as `cancelled`, without the browser, and the promise resolves once the start has settled. A started round is not touched (use skip). */
  cancelStart(): Promise<void> {
    const st = this.starting;
    if (!st) return Promise.resolve();
    st.cancelled = true;
    return st.settled;
  }

  /** Skips a stopped re-authorisation item (no round open): the first pending item, or the character's. false: nothing to skip. */
  skipPending(characterId?: number): boolean {
    const item = this.items.find(i => i.state === 'pending' && (characterId === undefined || i.characterId === characterId));
    if (!item) return false;
    item.state = 'skipped'; delete item.reason; item.updatedAt = this.now(); this.pinned.delete(item.id); this.dropExtra(item.id);
    this.saveQueue();
    this.fireList();
    return true;
  }

  /** The Skip button: ends the round (`vault.cancel`); a re-auth item becomes skipped. */
  async skip(roundId: string): Promise<void> {
    const cur = this.current;
    if (!cur || cur.round.roundId !== roundId) return;
    const item = this.items.find(i => i.id === cur.itemId);
    if (item) { item.state = 'skipped'; delete item.reason; item.updatedAt = this.now(); this.dropExtra(item.id); this.saveQueue(); }
    try { await this.d.call('vault.cancel', { attemptId: roundId }); } catch { /* the wait still ends on its deadline */ }
  }

  private setPending(p: boolean): void { for (const f of this.pendingFns) try { f(p); } catch { /* ignore */ } }

  private async startRound(kind: 'add' | 'reauth', item: QueueItem | undefined): Promise<Round> {
    if (this.open) throw busy();
    this.open = true;
    this.setPending(true);
    if (item) { item.state = 'running'; item.updatedAt = this.now(); this.saveQueue(); }
    let settle = (): void => {};
    const start = { cancelled: false, settled: new Promise<void>(r => { settle = r; }), settle: () => settle() };
    this.starting = start;
    // The caller gets the Round (with its code) first; the result reaches onRound once that promise has settled.
    const failed = (code: string, attemptId?: string): Round => {
      const round: Round = { roundId: attemptId ?? `local-${++this.roundSeq}`, kind, ...(item ? { itemId: item.id } : {}), deadline: this.now(), code };
      this.starting = undefined;
      this.applyItem(item, code);
      this.release();
      start.settle();
      setImmediate(() => this.announce(round, { code }));
      return round;
    };
    // A round waits for the keychain probe (and retries a locked keychain once). Only the keychain gates a round: sso_unavailable
    // does not, beginAdd's lazy discovery is what retries the SSO.
    const wasOpen = this.stateNow.available;
    const usable = await waitVaultUsable(m => this.d.call(m), this.now, this.d.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms))), 15_000, () => start.cancelled);
    await this.readState();
    if (!usable.ok) return failed(usable.reason === 'probing' ? 'keychain_unavailable' : usable.reason);
    // The list may never have been read while the keychain was closed: a re-auth round builds its scopes from the held ones.
    if (item && !wasOpen) await this.refreshList();
    if (start.cancelled) return failed('cancelled');
    let params: { scopes: string[]; expect?: number };
    let extra: string[] = [];
    try {
      // A re-authorisation asks the held scopes, what is needed, the item's own and its cut per-character extra: a held scope is never dropped.
      if (item) { const e = this.extra.get(item.id); extra = e ? this.cutExtra(item.characterId, e.scopes, e.owner) : []; }
      params = item
        ? { scopes: uniq([...(this.rows.find(r => r.id === item.characterId)?.scopes ?? []), ...this.needed(item.characterId), ...item.scopes, ...extra]), expect: item.characterId }
        : { scopes: this.addScopes() };
    } catch { return failed('internal'); }
    let begun: { attemptId: string; authorizeUrl: string; deadline: number };
    try { begun = await this.d.call('vault.beginAdd', params) as typeof begun; }
    catch (e) { return failed(start.cancelled ? 'cancelled' : BEGIN_ERRORS.has(codeOf(e)) ? codeOf(e) : 'internal'); }
    if (!isObj(begun) || typeof begun.attemptId !== 'string' || typeof begun.authorizeUrl !== 'string') return failed(start.cancelled ? 'cancelled' : 'internal');
    if (start.cancelled) {
      try { await this.d.call('vault.cancel', { attemptId: begun.attemptId }); } catch { /* the attempt ends on its deadline */ }
      return failed('cancelled', begun.attemptId);
    }
    this.starting = undefined; // from here the browser opens and the round is started: only skip ends it
    start.settle();
    try {
      await openAuthorizeUrl(begun.authorizeUrl, { clientId: this.d.clientId, port: this.d.port, open: this.d.open });
    } catch {
      try { await this.d.call('vault.cancel', { attemptId: begun.attemptId }); } catch { /* the attempt ends on its deadline */ }
      return failed('internal', begun.attemptId);
    }
    const round: Round = { roundId: begun.attemptId, kind, ...(item ? { itemId: item.id } : {}), deadline: begun.deadline, scopes: [...params.scopes], ...(extra.length > 0 ? { extra } : {}) };
    this.current = { round, itemId: item?.id, url: begun.authorizeUrl };
    void (async () => {
      let res: { code?: string; duplicate?: boolean; character?: { id: number } };
      // Bounded by the host too: cynod ends a round at its deadline, so a call still open 5 min later means cynod hangs.
      const limit = (Number.isFinite(begun.deadline) ? Math.max(1, begun.deadline - this.now()) : 180_000) + 300_000;
      try { res = await this.d.call('vault.wait', { attemptId: begun.attemptId }, limit) as typeof res; }
      catch { res = { code: 'internal' }; }
      await this.finish(round, item, res);
    })();
    return round;
  }

  private async finish(round: Round, item: QueueItem | undefined, res: { code?: string; duplicate?: boolean; character?: { id: number } }): Promise<void> {
    const code = res.code;
    this.applyItem(item, code);
    this.current = undefined; // cynod has ended the round: reopen refuses it from now on
    const refreshed = !code && await this.refreshList(true);
    this.release();
    if (refreshed) this.fireList();
    this.announce(round, res);
  }

  // The round is over: a listener that starts the next one must find the service free and pending reporting false first.
  private release(): void {
    this.current = undefined;
    this.open = false;
    this.setPending(false);
  }

  private announce(round: Round, res: { code?: string; duplicate?: boolean; character?: { id: number } }): void {
    const code = res.code;
    const out: RoundResult = { roundId: round.roundId };
    if (code) out.code = code;
    if (res.duplicate) out.duplicate = true;
    if (!code && res.character) out.characterId = res.character.id;
    for (const f of this.roundFns) try { f(out); } catch { /* a listener must not stop the service */ }
    // A need that appeared during the round (a grant, a new character) is queued now.
    void this.ensureScopes().catch(() => {});
  }

  // A skipped or finished turn-on asks its per-character scopes no more: a later run of the queue never brings them back by itself.
  private dropExtra(itemId: string): void { this.extra.delete(itemId); this.extraPins.delete(itemId); }

  private applyItem(item: QueueItem | undefined, code: string | undefined): void {
    if (!item) return;
    if (!code) { item.state = 'done'; delete item.reason; this.pinned.delete(item.id); this.dropExtra(item.id); }
    else if (code === 'skipped' || code === 'access_denied') { item.state = 'skipped'; delete item.reason; this.pinned.delete(item.id); this.dropExtra(item.id); }
    else if (code === 'cancelled') { item.state = 'pending'; delete item.reason; }
    else { item.state = 'pending'; item.reason = (WAIT_PENDING.has(code) || BEGIN_ERRORS.has(code) || code === 'vault_corrupt' ? code : 'internal') as PendingReason; }
    item.updatedAt = this.now();
    this.saveQueue();
  }
}
