// The AI chat host's settings: the providers (no key: the key is in the keychain, here only `hasKey`), which one is the default, what each
// plugin may use, the user's price overrides. Persisted as <userData>/ai/settings.json ({version: 1, ...}). Pure (no Electron).
// A missing or broken file gives the defaults (a broken one is quarantined by readJsonDetailed); a busy one (Windows lock) is left alone and
// this session's changes stay in memory. A failed write is logged by its code only and keeps the change in memory.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';
import { resolveHost, resolveWithin } from './localaddr';
import type { AiModelInfo, ProviderEntry, ProviderKind, StoredModel } from './types';
import type { PriceOverrides } from './prices';
import { CLAUDE_CLI_PROVIDER } from './claudeflag';
import { CLAUDE_CLI_ALIASES } from './claudetext';
import { ASK_TURNS_DEFAULT, isAskTurns, type AskTurns } from '../gesture';

/**
 * `askTurns` (additive, `version` stays 1): the user's "Turns per ask" for this plugin; the store keeps any whole number 1 to 30 except 12 (6 and 16 of the old three-value select stay as they were). Absent means ASK_TURNS_DEFAULT (12):
 * 12 itself is never kept, so a policy the user never moved off 12 is written exactly as a 0.1.0 build wrote it. Any other value in the file (0, 31, 1.5, a string, null) is dropped on
 * load (12). A 0.1.0 build that opens a newer file drops the key (its cleanPolicy keeps two fields) and so runs 12.
 */
export type PluginAiPolicy = { providers: 'default' | 'all' | string; capTokens: number | null; askTurns?: AskTurns };
export type ProviderInput = { id?: string; kind: ProviderKind; name: string; baseUrl: string; models: AiModelInfo[]; defaultModel: string | null; trusted: boolean; keyed: boolean };
export type SaveResult = { ok: true; id: string } | { ok: false; reason: 'bad_url' | 'needs_trust' | 'bad_params' };
/** The user's consent to start their own Claude Code (null: off, the default). The provider entry exists only while this is set. */
export type ClaudeCliConsent = { consentAt: string };
export type AiSettings = { version: 1; providers: ProviderEntry[]; defaultProvider: string | null; plugins: Record<string, PluginAiPolicy>; prices: PriceOverrides; dataKeySet: boolean; claudeCli: ClaudeCliConsent | null };

const MAX_PROVIDERS = 16;
const MAX_MODELS = 512;
const MAX_NAME = 80;
const MAX_ID = 256; // plugin ids, model ids, price keys
const MAX_URL = 2048;
const MAX_PLUGINS = 512;
const MAX_PRICES = 256;
const KINDS: readonly ProviderKind[] = ['anthropic', 'openai-compatible', 'ollama'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const CLAUDE_CLI_ID = 'claude-cli';
export const CLAUDE_CLI_NAME = 'Claude Code (your own install)';
const RESERVED_IDS = ['all', 'default', CLAUDE_CLI_ID]; // policy keywords: a provider of that id would collide with them; claude-cli is the one entry enableClaudeCli makes

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** `hand` is optional (a file from before the flag has none: false) but when present it is a boolean; anything else makes the whole list invalid. */
function cleanModels(v: unknown): StoredModel[] | null {
  if (!Array.isArray(v) || v.length > MAX_MODELS) return null;
  const out: StoredModel[] = [];
  for (const m of v) {
    if (!isObj(m) || !str(m.id, MAX_ID) || typeof m.tools !== 'boolean' || (m.hand !== undefined && typeof m.hand !== 'boolean')) return null;
    const ctx = m.maxContext;
    if (ctx !== null && !(typeof ctx === 'number' && Number.isInteger(ctx) && ctx > 0)) return null;
    out.push({ id: m.id, tools: m.tools, maxContext: ctx, hand: m.hand === true });
  }
  return out;
}

/** A stored provider, or null when it is not one (the file is edited by hand or damaged: such an entry is dropped, the rest is kept). */
function cleanProvider(v: unknown): ProviderEntry | null {
  if (!isObj(v) || typeof v.id !== 'string' || !ID_RE.test(v.id) || RESERVED_IDS.includes(v.id) || !KINDS.includes(v.kind as ProviderKind)) return null;
  const models = cleanModels(v.models);
  if (!str(v.name, MAX_NAME) || !str(v.baseUrl, MAX_URL) || !models || (v.defaultModel !== null && !str(v.defaultModel, MAX_ID))) return null;
  return { id: v.id, kind: v.kind as ProviderKind, name: v.name, baseUrl: v.baseUrl, models, defaultModel: v.defaultModel, trusted: v.trusted === true, hasKey: v.hasKey === true };
}

const cleanCap = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const cleanPolicy = (v: unknown): PluginAiPolicy => {
  const o = isObj(v) ? v : {};
  const t = o.askTurns;
  return {
    providers: str(o.providers, MAX_ID) ? o.providers : 'default', capTokens: cleanCap(o.capTokens),
    ...(isAskTurns(t) && t !== ASK_TURNS_DEFAULT ? { askTurns: t } : {}), // the key after the 0.1.0 two, and only off the default
  };
};

function cleanPrices(v: unknown): PriceOverrides {
  const out: PriceOverrides = {};
  if (!isObj(v)) return out;
  for (const [k, p] of Object.entries(v)) {
    if (Object.keys(out).length >= MAX_PRICES) break;
    if (!str(k, MAX_ID) || !isObj(p)) continue;
    const { inUsdPerMTok: i, outUsdPerMTok: o } = p;
    if (typeof i === 'number' && typeof o === 'number' && Number.isFinite(i) && Number.isFinite(o) && i >= 0 && o >= 0) out[k] = { inUsdPerMTok: i, outUsdPerMTok: o };
  }
  return out;
}

const empty = (): AiSettings => ({ version: 1, providers: [], defaultProvider: null, plugins: {}, prices: {}, dataKeySet: false, claudeCli: null });
const accept = (v: unknown): boolean => isObj(v) && v.version === 1;

/** The claude-cli entry as the host makes it: fixed id, name, models (tools through MCP) and flags; only the path and the default model are the user's. */
function cliEntry(baseUrl: string, defaultModel: string | null): ProviderEntry {
  return {
    id: CLAUDE_CLI_ID, kind: 'claude-cli', name: CLAUDE_CLI_NAME, baseUrl,
    models: CLAUDE_CLI_ALIASES.map(id => ({ id, tools: true, maxContext: 200000, hand: false })),
    defaultModel: defaultModel !== null && CLAUDE_CLI_ALIASES.includes(defaultModel) ? defaultModel : CLAUDE_CLI_ALIASES[0], trusted: true, hasKey: false,
  };
}
const cleanPath = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_URL && !/[\x00-\x1f\x7f]/.test(v);

/** An ISO time (`2026-10-31T10:00:00.000Z`) that is not in the future. A hand edit of the user's own file counts as their consent; a restored backup or another local program can set it too. */
function validConsentAt(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 40 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?(Z|[+-]\d\d:\d\d)$/.test(v)) return false;
  const t = Date.parse(v);
  return Number.isFinite(t) && t <= Date.now();
}

function parse(v: unknown, claudeCliOn: boolean): AiSettings {
  const o = v as Record<string, unknown>;
  const providers: ProviderEntry[] = [];
  if (Array.isArray(o.providers)) {
    for (const raw of o.providers) {
      const p = cleanProvider(raw);
      if (p && providers.length < MAX_PROVIDERS && !providers.some(x => x.id === p.id)) providers.push(p);
    }
  }
  // The claude-cli entry needs the build flag and a stored consent; it is rebuilt from the fixed fields, never taken from the file as it is.
  const consent = isObj(o.claudeCli) && validConsentAt(o.claudeCli.consentAt) ? { consentAt: o.claudeCli.consentAt } : null;
  const stored = Array.isArray(o.providers) ? o.providers.find((p): p is Record<string, unknown> => isObj(p) && p.kind === 'claude-cli' && p.id === CLAUDE_CLI_ID) : undefined;
  const cliOn = claudeCliOn && consent !== null; // the claude-cli entry takes none of the MAX_PROVIDERS slots (those are for the providers the user adds)
  if (cliOn) providers.push(cliEntry(stored && cleanPath(stored.baseUrl) ? stored.baseUrl : '', stored && typeof stored.defaultModel === 'string' ? stored.defaultModel : null));
  const plugins: Record<string, PluginAiPolicy> = {};
  if (isObj(o.plugins)) {
    for (const [id, pol] of Object.entries(o.plugins)) if (str(id, MAX_ID) && Object.keys(plugins).length < MAX_PLUGINS) plugins[id] = cleanPolicy(pol);
  }
  if (!cliOn) for (const pol of Object.values(plugins)) if (pol.providers === CLAUDE_CLI_ID) pol.providers = 'default'; // the entry is gone: a policy naming it falls back (as removeProvider does)
  const def = typeof o.defaultProvider === 'string' && o.defaultProvider !== CLAUDE_CLI_ID && providers.some(p => p.id === o.defaultProvider) ? o.defaultProvider : null; // claude-cli is never the default: a plugin names it in its policy
  return { version: 1, providers, defaultProvider: def, plugins, prices: cleanPrices(o.prices), dataKeySet: o.dataKeySet === true, claudeCli: cliOn ? consent : null };
}

export class AiSettingsStore {
  private data: AiSettings = empty();
  /** True when the file was busy for the whole retry: it is left alone and this session's changes stay in memory. */
  private readOnly = false;
  private fns: (() => void)[] = [];

  /** `claudeCliOn`: the build flag (a parameter for the selftests). Off: the claude-cli entry and its consent are dropped on load and enableClaudeCli is refused. */
  constructor(private readonly file: string, private readonly resolve: typeof resolveHost = resolveHost, private readonly claudeCliOn: boolean = CLAUDE_CLI_PROVIDER) {
    const r = readJsonDetailed(file, accept);
    if (r.status === 'busy') { this.readOnly = true; console.warn('ai settings: file busy, changes stay in memory this session'); }
    else if (r.status === 'ok') {
      this.data = parse(r.value, claudeCliOn);
      // A claude-cli entry or consent the load dropped (flag off, or a consent that is not a valid past time) is gone from the file too.
      const v = r.value as Record<string, unknown>;
      const cliOn = this.data.claudeCli !== null;
      const dropped = (isObj(v.claudeCli) && !cliOn) // a consent object that was not kept (flag off, bad or future time); a plain `null` is the normal "off" and changes nothing
        || (!cliOn && Array.isArray(v.providers) && v.providers.some(p => isObj(p) && p.kind === 'claude-cli'))
        || (v.defaultProvider === CLAUDE_CLI_ID && this.data.defaultProvider === null)
        || (!cliOn && isObj(v.plugins) && Object.values(v.plugins).some(pol => isObj(pol) && pol.providers === CLAUDE_CLI_ID));
      if (dropped) this.save();
    }
  }

  /** Whether the claude-cli provider is in this build (Settings shows its section only then). */
  get claudeCliAvailable(): boolean { return this.claudeCliOn; }

  /** A copy: the caller cannot change the store by changing what it got. */
  get(): AiSettings { return structuredClone(this.data); }

  /**
   * Adds a provider (no `id`) or updates one (its `id`; the kind never changes). The URL rules: `https:` anywhere; `http:` only to a local
   * address, or for a keyless entry also to any host once `trusted`; a keyed entry never goes over `http:` to a non-local host (the key
   * would cross the network in clear). A keyless entry at a non-local host needs `trusted`. A URL with credentials, a query or a fragment is
   * refused. `newKey`: a key is about to be written for this entry, so it is saved with `hasKey` false (the rules above still treat it as keyed);
   * the caller sets `hasKey` once the write succeeded. The host is resolved once here to tell local from not; a host that does not resolve counts as not local.
   */
  async saveProvider(input: ProviderInput, o: { newKey?: boolean } = {}): Promise<SaveResult> {
    const models = cleanModels(input.models);
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!KINDS.includes(input.kind) || !str(name, MAX_NAME) || !models || typeof input.keyed !== 'boolean' || typeof input.trusted !== 'boolean'
      || (input.defaultModel !== null && !str(input.defaultModel, MAX_ID)) || (input.id !== undefined && typeof input.id !== 'string')) return { ok: false, reason: 'bad_params' };
    const url = parseBaseUrl(input.baseUrl);
    if (!url) return { ok: false, reason: 'bad_url' };
    const https = url.protocol === 'https:';
    // https + keyed needs no lookup: the key is encrypted whatever the address is.
    let local = false;
    if (!(https && input.keyed)) { const h = await resolveWithin(this.resolve, url.hostname); local = h !== null && h.ok && h.local; } // a lookup that hangs counts as not local
    if (!https && input.keyed && !local) return { ok: false, reason: 'bad_url' };
    if (!input.keyed && !local && !input.trusted) return { ok: false, reason: 'needs_trust' };

    // The state is read after the lookup: another save may have run meanwhile.
    const prev = input.id === undefined ? undefined : this.data.providers.find(p => p.id === input.id);
    if (input.id !== undefined && (!prev || prev.kind !== input.kind)) return { ok: false, reason: 'bad_params' };
    if (!prev && this.data.providers.filter(p => p.id !== CLAUDE_CLI_ID).length >= MAX_PROVIDERS) return { ok: false, reason: 'bad_params' }; // Claude Code has its own switch and no slot
    const id = prev ? prev.id : this.freeId(input.kind);
    const entry: ProviderEntry = { id, kind: input.kind, name, baseUrl: stripSlashes(input.baseUrl.trim()), models, defaultModel: input.defaultModel, trusted: input.trusted, hasKey: input.keyed && prev?.hasKey === true && o.newKey !== true };
    this.apply(d => { d.providers = prev ? d.providers.map(p => (p.id === id ? entry : p)) : [...d.providers, entry]; });
    return { ok: true, id };
  }

  /**
   * The user's consent to start their own Claude Code: creates the one claude-cli entry (the path in `baseUrl`, '' searches PATH) and stores when
   * the consent was given. Enabling again changes the path only. `saveProvider` never makes this kind, so no other call can turn it on.
   */
  enableClaudeCli(pathSetting: string, now: number): { ok: true } | { ok: false; reason: 'bad_params' } {
    if (!this.claudeCliOn || !cleanPath(pathSetting) || typeof now !== 'number' || !Number.isFinite(now) || Number.isNaN(new Date(now).getTime())) return { ok: false, reason: 'bad_params' };
    const prev = this.data.providers.find(p => p.id === CLAUDE_CLI_ID);
    const entry = cliEntry(pathSetting, prev?.defaultModel ?? null);
    this.apply(d => {
      d.providers = prev ? d.providers.map(p => (p.id === CLAUDE_CLI_ID ? entry : p)) : [...d.providers, entry];
      d.claudeCli = d.claudeCli ?? { consentAt: new Date(now).toISOString() };
    });
    return { ok: true };
  }

  /** Off again: the entry and the consent go (same as removeProvider on the entry). */
  disableClaudeCli(): void { this.removeProvider(CLAUDE_CLI_ID); }

  /** Clears the default when it was this one, and turns every policy that names it back to 'default'. */
  removeProvider(id: string): void {
    this.apply(d => {
      d.providers = d.providers.filter(p => p.id !== id);
      if (id === CLAUDE_CLI_ID) d.claudeCli = null; // the consent belongs to the entry
      if (d.defaultProvider === id) d.defaultProvider = null;
      for (const pol of Object.values(d.plugins)) if (pol.providers === id) pol.providers = 'default';
    });
  }

  /** Puts a provider back as it was: a key write that failed right after its save. No URL check (the entry passed one before); an id that is not a provider is ignored. */
  restoreProvider(prev: ProviderEntry): void {
    this.apply(d => { d.providers = d.providers.map(p => (p.id === prev.id ? structuredClone(prev) : p)); });
  }

  /** An id that is not a provider is ignored. `claude-cli` is refused (bad_params). */
  setDefault(id: string | null): { ok: true } | { ok: false; reason: 'bad_params' } {
    if (id === CLAUDE_CLI_ID) return { ok: false, reason: 'bad_params' }; // a plugin gets claude-cli only when its own policy names it
    this.apply(d => { if (id === null || d.providers.some(p => p.id === id)) d.defaultProvider = id; });
    return { ok: true };
  }

  /**
   * The provider id in a policy is not checked: a policy may outlive the provider it names, and then allows nothing. The policy replaces the stored one: an
   * absent `askTurns` (or 12, or a value that is not a whole number 1 to 30) stores none, which is 12.
   */
  setPolicy(pluginId: string, policy: PluginAiPolicy): void {
    if (!str(pluginId, MAX_ID)) return;
    const next = cleanPolicy(policy);
    this.apply(d => { if (pluginId in d.plugins || Object.keys(d.plugins).length < MAX_PLUGINS) d.plugins[pluginId] = next; });
  }

  setHasKey(id: string, has: boolean): void {
    this.apply(d => { const p = d.providers.find(x => x.id === id); if (p) p.hasKey = has; });
  }

  setDataKeySet(has: boolean): void { this.apply(d => { d.dataKeySet = has; }); }

  setPrices(p: PriceOverrides | null): void {
    const next = cleanPrices(p);
    this.apply(d => { d.prices = next; });
  }

  /** What a plugin may use: no policy is 'default' (the default provider, or nothing if there is none); an unknown id allows nothing. */
  allowedFor(pluginId: string): ProviderEntry[] {
    const which = this.data.plugins[pluginId]?.providers ?? 'default';
    // claude-cli only by name: `all` leaves it out and the default is never it (setDefault refuses it, load drops it).
    const list = which === 'all' ? this.data.providers.filter(p => p.id !== CLAUDE_CLI_ID) : this.data.providers.filter(p => p.id === (which === 'default' ? this.data.defaultProvider : which));
    return structuredClone(list);
  }

  /**
   * The plugin's "Turns per ask": a whole number 1 to 30; 12 when its policy has none (no policy, a 0.1.0 profile, a value the load dropped). Read now, on each call:
   * the gesture grants read it once per mint (GestureGrants.useTurns), plugin API 1.24.0 `ai.limits()` once per call (the plugin keeps it for one ask).
   */
  askTurnsOf(pluginId: string): AskTurns {
    const t = typeof pluginId === 'string' && Object.hasOwn(this.data.plugins, pluginId) ? this.data.plugins[pluginId].askTurns : undefined;
    return isAskTurns(t) ? t : ASK_TURNS_DEFAULT;
  }

  forgetPlugin(pluginId: string): void { this.apply(d => { delete d.plugins[pluginId]; }); }

  onChange(fn: () => void): void { this.fns.push(fn); }

  /** `anthropic`, then `anthropic-2`, `anthropic-3`, ... (the first not taken). */
  private freeId(kind: ProviderKind): string {
    for (let n = 1; ; n++) {
      const id = n === 1 ? kind : `${kind}-${n}`;
      if (!this.data.providers.some(p => p.id === id)) return id;
    }
  }

  private apply(op: (d: AiSettings) => void): void {
    const before = JSON.stringify(this.data);
    op(this.data);
    if (JSON.stringify(this.data) === before) return;
    this.save();
    for (const fn of this.fns) try { fn(); } catch { /* a listener must not stop the store */ }
  }

  private save(): void {
    if (this.readOnly) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileAtomic(this.file, JSON.stringify(this.data, null, 2) + '\n');
    } catch (e) { console.warn(`ai settings: saving failed (${(e as { code?: string })?.code ?? 'error'})`); }
  }
}

const stripSlashes = (s: string): string => s.replace(/\/+$/, '');

/** The URL when it is an http(s) base address without credentials, query or fragment, else null. The raw text is checked too: `https://h/?` parses to an empty query. */
function parseBaseUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL || /[?#]/.test(raw)) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || !u.hostname) return null;
  return u;
}
