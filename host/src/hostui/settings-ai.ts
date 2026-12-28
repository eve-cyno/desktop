// The host UI side of Settings > AI (AI chat): `ai.*` and the `ai.changed` event. Every call answers the main window only and builds its
// arguments from picked, type-checked fields. A key (a provider's or the EVE data key) goes in, to the keychain, and never comes out: no reply, event
// or log line holds one, and the view says only `hasKey` / `dataKeySet`. No provider text, base URL or plugin name reaches a log line.
import { coded } from '../errors';
import type { GrantRecord } from '../grants';
import type { ManifestV1 } from '../manifest';
import type { AiService } from '../ai/service';
import { resolveHost } from '../ai/localaddr';
import { BUNDLED_PRICES, type Price } from '../ai/prices';
import type { VaultSecrets } from '../ai/secrets';
import type { AiSettingsStore, PluginAiPolicy, ProviderInput } from '../ai/settings';
import { AI_TEST_TEXT, aiTestOk } from '../ai/types';
import { isAskTurns } from '../gesture';
import type { UsageStore } from '../ai/usage';
import type { AiPolicy, AiSaveResult, AiSettingsView, AiTestResult, HostCalls, PluginAiRow, WindowId } from '../../shared/hostui';
import { mainOnly } from './characters';
import type { CallMeta, HostUiServer } from './server';
import { fmtDay, fmtTokens } from '../aifmt.gen';

export type AiUiDeps = {
  settings: AiSettingsStore;
  usage: UsageStore;
  secrets: VaultSecrets;
  /** The service that runs Test connection and Fetch list (it reads the key for the call). */
  service: Pick<AiService, 'testProvider' | 'listModels' | 'abortProvider'>;
  /**
   * The gesture grants (API 1.23.0, OsServices.grants). Claude Code removed, turned off or set up again ends every grant; a change of a plugin's AI policy
   * ends the grants that plugin holds. Required: a missing store would let a grant outlive the setting it was minted under.
   */
  gestureGrants: { endAll(): void; endHolder(pluginId: string): void };
  registry: {
    list(): { id: string }[];
    manifestOf(id: string): Readonly<ManifestV1> | undefined;
    onState(fn: (id: string) => void): void;
    onDropped(fn: (id: string) => void): void;
  };
  grants: { get(id: string): GrantRecord | undefined; onChange(fn: () => void): void };
  /** The home order of the plugins (ids) and a hook for when it moves; the table lists the plugins in it. Absent: the registry's own order. */
  order?: { ids(): string[]; onChange(fn: () => void): void };
  /** The host's rule for a plugin that comes with the app (the one AiService uses); Claude Code is only for such a plugin. */
  builtIn: (id: string) => boolean;
  /** The palette class of a plugin's tile colour. */
  colorClass: (m: Readonly<ManifestV1>) => string;
  /** Test seams: the address lookup behind `local`, and the clock of its cache. */
  resolve?: typeof resolveHost;
  now?: () => number;
  /** Logs a line (codes only). */
  log?: (s: string) => void;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const AICHAT_IFACE = 'evecyno.aichat';
/** Whether the plugin provides AI Chat's interface (`evecyno.aichat`, the one a gesture grant is for): its row has the "Turns per ask" control. */
const providesAiChat = (m: Readonly<ManifestV1>): boolean => (m.contributes?.services ?? []).some(s => s.id === AICHAT_IFACE);
const bad = (m: string) => coded('bad_params', m);
const codeOf = (e: unknown): string => { const c = (e as { code?: unknown } | null)?.code; return typeof c === 'string' && /^\w{1,40}$/.test(c) ? c : 'error'; };

const MAX_ID = 256; // plugin ids, model ids, price keys (as AiSettingsStore)
const POLICY_FIELDS: ReadonlySet<string> = new Set(['providers', 'capTokens', 'askTurns']);
const MAX_PRICES = 256;
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
// A key goes into a header: printable ASCII with no space. The data key is at least 8 characters (no key service issues shorter ones); a provider key may be short (local servers).
const PROVIDER_KEY = /^[\x21-\x7e]{1,1024}$/; // the same limit as cynod's vault
const DATA_KEY = /^[\x21-\x7e]{8,256}$/;
const PRICE_KEY = /^(anthropic|openai-compatible):[^\x00-\x1f\x7f]{1,200}$/;
const MAX_PRICE = 1_000_000; // US dollars per million tokens: far above any list price, below nonsense
const LOCAL_TTL_MS = 5 * 60_000, OFFLINE_TTL_MS = 15_000, LOOKUP_MS = 1500; // a lookup that hangs must not hold ai.get or ai.changed

// ---- the words the host speaks itself (the 80 % notice), from the design ----

// fmtTokens and fmtDay are one shared copy with the Settings page (shared/aifmt.ts); the selftests import them from here.
export { fmtDay, fmtTokens };

/** The host notice at 80 % of a plugin's monthly cap (once a month: UsageStore.takeWarning). */
export function capNotice(pluginName: string, usedTokens: number, capTokens: number, resetsOn: string): { title: string; body: string } {
  return {
    title: `${pluginName} passed 80 % of its AI cap`,
    body: `${fmtTokens(usedTokens)} of ${fmtTokens(capTokens)} tokens used this month. At 100 % its AI calls stop until ${fmtDay(resetsOn)}, or until you raise the cap in Settings > AI.`,
  };
}

/** The callback of `AiService.notify`: posts the 80 % notice for the plugin (the service decided it is due, once a month). `post` is the host notice center. */
export function capNotifier(d: {
  settings: Pick<AiSettingsStore, 'get'>; usage: Pick<UsageStore, 'monthTokens' | 'resetsOn'>; nameOf: (id: string) => string;
  post: (n: { title: string; body: string; severity: 'attention' }) => void;
}): (pluginId: string) => void {
  return pluginId => {
    const cap = d.settings.get().plugins[pluginId]?.capTokens;
    if (cap === null || cap === undefined) return;
    d.post({ ...capNotice(d.nameOf(pluginId), d.usage.monthTokens(pluginId), cap, d.usage.resetsOn()), severity: 'attention' });
  };
}

// ---- the calls ----

/** Registers the Settings > AI calls; pushes `ai.changed` when what the page shows changed. */
/** A rule that throws, or is missing in plain JS, counts as not built in (as `AiService.isBuiltIn` does). */
const isBuiltIn = (d: AiUiDeps, pluginId: string): boolean => { try { return d.builtIn(pluginId) === true; } catch { return false; } };

export function registerAiUi(server: HostUiServer, d: AiUiDeps): void {
  const reg = <M extends keyof HostCalls>(m: M, fn: (p: HostCalls[M]['params'], from: WindowId, meta: CallMeta) => HostCalls[M]['result'] | Promise<HostCalls[M]['result']>): void =>
    server.register(m, (p, from, _wc, meta) => fn(p, from, meta));
  // A call that stores a key, trusts a host or consents to starting a program needs the user's gesture; removing or clearing needs none.
  const gesture = (meta: CallMeta, what: string): void => { if (!meta.gesture) throw coded('not_permitted', `${what} needs a user gesture`); };
  const log = d.log ?? (() => {});
  const now = d.now ?? Date.now;
  const resolve = d.resolve ?? resolveHost;

  // Whether a provider's address is on this computer or its network, by host name (the lookup is not repeated for every event).
  const locals = new Map<string, { local: boolean; until: number }>();
  const lookups = new Map<string, Promise<boolean>>(); // one lookup per host name at a time
  const isLocal = (baseUrl: string): Promise<boolean> => {
    let host: string;
    try { host = new URL(baseUrl).hostname; } catch { return Promise.resolve(false); }
    const hit = locals.get(host);
    if (hit && hit.until > now()) return Promise.resolve(hit.local);
    let p = lookups.get(host);
    if (!p) { p = lookup(host).finally(() => { lookups.delete(host); }); lookups.set(host, p); }
    return p;
  };
  const lookup = async (host: string): Promise<boolean> => {
    let timer: NodeJS.Timeout | undefined;
    const r = await Promise.race([resolve(host).catch(() => null), new Promise<null>(done => { timer = setTimeout(() => done(null), LOOKUP_MS); })]).finally(() => clearTimeout(timer));
    const local = r !== null && r.ok && r.local;
    if (locals.size >= 64) locals.clear();
    locals.set(host, { local, until: now() + (r !== null && r.ok ? LOCAL_TTL_MS : OFFLINE_TTL_MS) });
    return local;
  };

  // The plugins in home order (the ones the order does not name follow, in the registry's order); only those whose manifest declares AI.
  const ordered = (): string[] => {
    const all = d.registry.list().map(e => e.id);
    const known = new Set(all);
    const first = (d.order?.ids() ?? []).filter(id => known.has(id));
    return [...first, ...all.filter(id => !first.includes(id))];
  };
  const rows = (policies: Record<string, PluginAiPolicy>): PluginAiRow[] =>
    ordered().flatMap(id => {
      const m = d.registry.manifestOf(id);
      if (!m || m.permissions.ai !== true) return [];
      const rec = d.grants.get(id);
      // "Turns per ask": only the row of a plugin that provides AI Chat's interface has it (only that row shows the control), with AI off for it too.
      const turns = providesAiChat(m) ? { askTurns: d.settings.askTurnsOf(id) } : {};
      const policy: AiPolicy = policies[id] ?? { providers: 'default', capTokens: null };
      const week = d.usage.week(id), month = d.usage.month(id);
      const used = month.inputTokens + month.outputTokens;
      const cap = policy.capTokens;
      return [{
        pluginId: id, name: m.name, colorClass: d.colorClass(m),
        state: rec?.granted.flags.ai === true && !(rec.revoked ?? []).includes('ai') ? 'allowed' as const : 'revoked' as const,
        policy: { providers: policy.providers, capTokens: cap }, week, month, ...(isBuiltIn(d, id) ? {} : { claudeCodeUnavailable: true as const }),
        pct: cap === null ? null : Math.min(100, Math.floor(used * 100 / cap)), stopped: cap !== null && used >= cap, ...turns,
      }];
    });
  const view = async (): Promise<AiSettingsView> => {
    const s = d.settings.get();
    // The claude-cli entry's baseUrl is a file path (or ''): it is on this computer by definition, and no lookup applies.
    const providers = await Promise.all(s.providers.map(async p => ({ ...p, local: p.kind === 'claude-cli' ? true : await isLocal(p.baseUrl) })));
    return {
      providers, defaultProvider: s.defaultProvider, plugins: rows(s.plugins),
      prices: { asOf: BUNDLED_PRICES.asOf, entries: BUNDLED_PRICES.entries, overrides: s.prices, overridden: Object.keys(s.prices).length > 0 },
      dataKeySet: s.dataKeySet, resetsOn: d.usage.resetsOn(),
      claudeCli: { available: d.settings.claudeCliAvailable, enabled: s.claudeCli !== null, consentAt: s.claudeCli?.consentAt ?? null },
    };
  };

  // The calls that touch the keychain run one after the other: a save and a remove of the same provider never interleave.
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };

  // A secret the settings do not know of (a crash between a key write and its flag): deleted if the keychain answers, never waited for, errors ignored.
  const forgetStale = (id: string): void => { void d.secrets.delete('ai', id).catch(() => undefined); };
  const originOf = (u: unknown): string | null => { try { return typeof u === 'string' ? new URL(u.trim()).origin : null; } catch { return null; } };

  const pickId = (p: unknown, key: string, max: number): string => {
    const v = isObj(p) ? p[key] : undefined;
    if (typeof v !== 'string' || v.length === 0 || v.length > max) throw bad(key);
    return v;
  };
  const savedProvider = (id: string) => d.settings.get().providers.find(p => p.id === id);
  const known = (p: unknown): { id: string } => {
    const id = pickId(p, 'id', 64);
    if (!savedProvider(id)) throw coded('not_found', 'provider');
    return { id };
  };
  const aiPlugin = (id: string): Readonly<ManifestV1> => {
    const m = d.registry.manifestOf(id);
    if (!m || m.permissions.ai !== true) throw coded('not_found', 'plugin');
    return m;
  };

  reg('ai.get', async (_p, from) => {
    mainOnly(from);
    const v = await view();
    last = JSON.stringify(v); // what the page now holds: an equal event is not sent again
    return v;
  });

  reg('ai.provider.save', (p, from, meta) => {
    mainOnly(from);
    if (!isObj(p) || !isObj(p.entry)) throw bad('params');
    const e = p.entry;
    if (e.trusted === true || typeof p.key === 'string') gesture(meta, 'Saving a trusted provider or a key');
    if (p.key !== undefined && p.key !== null && typeof p.key !== 'string') throw bad('key');
    const secret = typeof p.key === 'string' ? p.key.trim() : p.key; // a pasted key often has a trailing newline
    if (typeof secret === 'string' && !PROVIDER_KEY.test(secret)) return Promise.resolve<AiSaveResult>({ ok: false, reason: 'bad_key' }); // the key itself, not the rest of the entry
    return serial(async (): Promise<AiSaveResult> => {
      const prev = typeof e.id === 'string' ? savedProvider(e.id) : undefined;
      // A saved key never moves to another origin (scheme, host, port) on its own: the page must send the key again. A change of path only is fine.
      if (prev?.hasKey && secret === undefined && originOf(e.baseUrl) !== originOf(prev.baseUrl)) return { ok: false, reason: 'key_required' };
      // `keyed` is the host's: a new key, the key that is already saved, or none. The page's own claim is not read.
      const keyed = typeof secret === 'string' ? true : secret === null ? false : prev?.hasKey === true;
      const input = {
        id: e.id, kind: e.kind, name: e.name, baseUrl: e.baseUrl, models: e.models, defaultModel: e.defaultModel, trusted: e.trusted, keyed,
      } as ProviderInput; // saveProvider type-checks every field itself (bad_params)
      const r = await d.settings.saveProvider(input, { newKey: typeof secret === 'string' }); // a new key: hasKey only once it is written
      if (!r.ok) return r;
      // A key that cannot be written changes nothing: the entry goes back as it was (or is not added), so no keyless entry stays behind that the keyed rules let in.
      const undo = (): void => { if (prev) d.settings.restoreProvider(prev); else d.settings.removeProvider(r.id); };
      if (typeof secret === 'string') {
        try { await d.secrets.set('ai', r.id, secret); } catch (err) {
          // cynod answers keychain_unavailable after 60 s but its write may still land later (vault/store.go TimedSecrets). With the origin changed, the late key would be
          // the new provider's: the old address must not keep hasKey true, or the next request sends it there. The vault content is unknown until a key is saved again.
          if (prev && originOf(e.baseUrl) !== originOf(prev.baseUrl)) d.settings.restoreProvider({ ...prev, hasKey: false }); else undo();
          log(`ai: key write failed ${codeOf(err)}`); return { ok: false, reason: 'keychain_unavailable' };
        }
        d.settings.setHasKey(r.id, true);
      } else if (secret === null && prev?.hasKey) {
        // The entry is keyless now (saveProvider); the stored key goes too, so an id that is used again never finds it. A provider without a key makes no keychain call (the page sends undefined then).
        try { await d.secrets.delete('ai', r.id); } catch (err) { undo(); log(`ai: key delete failed ${codeOf(err)}`); return { ok: false, reason: 'keychain_unavailable' }; }
      } else if (secret === null && prev) {
        forgetStale(r.id); // no key is recorded, but a leftover secret of an id used before must not wait for a new key
      }
      return r;
    });
  });

  reg('ai.provider.remove', (p, from) => {
    mainOnly(from);
    const id = pickId(p, 'id', 64);
    return serial(async (): Promise<true | { ok: false; reason: 'keychain_unavailable' }> => {
      const prev = savedProvider(id);
      if (!prev) return true;
      // The key goes first, so an id the next provider takes finds none. A keyless provider needs no keychain call. A key that cannot be deleted
      // (keychain locked) keeps the provider: the page says so, and the user unlocks and tries again.
      if (prev.hasKey) { try { await d.secrets.delete('ai', id); } catch (err) { log(`ai: key delete failed ${codeOf(err)}`); return { ok: false, reason: 'keychain_unavailable' }; } }
      d.settings.removeProvider(id);
      d.service.abortProvider(id); // its open streams end with it
      if (prev.kind === 'claude-cli') d.gestureGrants.endAll(); // no grant outlives the provider it pays for
      if (!prev.hasKey && prev.kind !== 'claude-cli') forgetStale(id); // the claude-cli entry never had a secret: no keychain call for it
      return true;
    });
  });

  reg('ai.provider.test', async (p, from) => {
    mainOnly(from);
    const { id } = known(p);
    const r = await d.service.testProvider(id);
    const out: AiTestResult = r.ok ? { ok: true, text: aiTestOk(r.models), reason: 'ok', models: r.models } : { ok: false, text: AI_TEST_TEXT[r.why], reason: r.why };
    return out;
  });

  reg('ai.provider.models', async (p, from) => {
    mainOnly(from);
    const { id } = known(p);
    const r = await d.service.listModels(id);
    if (!r.ok) return { ok: false, text: AI_TEST_TEXT[r.why], reason: r.why };
    // The settings keep 512 models per provider; a longer list is cut and says so.
    return { ok: true, models: r.models.slice(0, 512).map(m => ({ id: m.id, tools: m.tools, maxContext: m.maxContext, hand: false })), truncated: r.models.length > 512 };
  });

  // The consent to start the user's own Claude Code. Only here (the main window), never in the plugin API. No keychain call, no process.
  reg('ai.claudeCli.enable', (p, from, meta) => {
    mainOnly(from);
    gesture(meta, 'Turning Claude Code on');
    if (!isObj(p) || typeof p.path !== 'string') throw bad('path');
    const r = d.settings.enableClaudeCli(p.path, now());
    if (r.ok) d.gestureGrants.endAll(); // the program (or its path) changed: grants minted before do not carry over
    log(`ai: claude-cli ${r.ok ? 'enabled' : 'refused'}`);
    return r;
  });

  reg('ai.claudeCli.disable', (_p, from) => {
    mainOnly(from);
    d.settings.disableClaudeCli();
    d.service.abortProvider('claude-cli'); // a turn in flight ends with the provider
    d.gestureGrants.endAll(); // and every grant with it
    log('ai: claude-cli disabled');
    return true;
  });

  reg('ai.default.set', (p, from) => {
    mainOnly(from);
    if (!isObj(p)) throw bad('params');
    if (p.id === null) d.settings.setDefault(null);
    else { const { id } = known(p); if (!d.settings.setDefault(id).ok) throw bad('id'); } // claude-cli is named in a plugin's policy, never the default
    return true;
  });

  reg('ai.plugin.set', (p, from, meta) => {
    mainOnly(from);
    if (!isObj(p) || !isObj(p.policy)) throw bad('params');
    const pluginId = pickId(p, 'pluginId', MAX_ID);
    const m = aiPlugin(pluginId);
    // A patch: the fields the request has, merged into the saved policy below in this same synchronous step. A page may still draw the policy from before another
    // save, so it never sends a field the player did not change. An unknown field is refused, and so is a policy with no field at all.
    const patch = p.policy, has = (k: string): boolean => Object.hasOwn(patch, k);
    const which = patch.providers, cap = patch.capTokens, turns = patch.askTurns;
    if (Object.keys(patch).some(k => !POLICY_FIELDS.has(k)) || !(has('providers') || has('capTokens') || turns !== undefined)) throw bad('policy');
    if (has('providers') && (typeof which !== 'string' || !(which === 'default' || which === 'all' || (PROVIDER_ID.test(which) && savedProvider(which))))) throw bad('providers');
    if (has('capTokens') && cap !== null && !(typeof cap === 'number' && Number.isSafeInteger(cap) && cap > 0)) throw bad('capTokens'); // never a silent "no cap" for a bad number
    // "Turns per ask": a whole number 1 to 30, and only for a plugin that provides AI Chat's interface (the only row with the control). Absent keeps the saved value,
    // so a save of the provider or the cap never resets it. No gesture: fewer or more turns of an ask already allowed starts nothing new.
    if (turns !== undefined && (!isAskTurns(turns) || !providesAiChat(m))) throw bad('askTurns');
    // The plugin may then start the program. Only a change to Claude Code is gated, and only a request that names it can be one: without `providers` the saved provider stays, so a cap change (the page's blur commit) needs none.
    const before = d.settings.get().plugins[pluginId];
    // AiService ends every turn of a plugin that is not built in with no_provider, so the page never sets it. A saved choice stays (a cap change on it still works).
    if (which === 'claude-cli' && before?.providers !== 'claude-cli' && !isBuiltIn(d, pluginId)) throw coded('not_permitted', 'Claude Code is not available for this plugin');
    if (which === 'claude-cli' && before?.providers !== 'claude-cli') gesture(meta, 'Letting a plugin use Claude Code');
    const turnsBefore = d.settings.askTurnsOf(pluginId);
    const next = {
      providers: has('providers') ? which as string : before?.providers ?? 'default',
      capTokens: has('capTokens') ? cap as number | null : before?.capTokens ?? null,
      askTurns: turns ?? turnsBefore,
    };
    d.settings.setPolicy(pluginId, next);
    // API 1.23.0: a changed policy ends the grants the plugin holds (a grant minted under one provider never pays a turn under another). The same value
    // sent again changes nothing and ends nothing. A change of the turns per ask, up or down, ends them too. A grant keeps the
    // turns it was minted with (GestureGrants.useTurns), so the ask in flight ends with its grant, and the next ask mints one at the new number.
    if (before?.providers !== next.providers || (before?.capTokens ?? null) !== next.capTokens || turnsBefore !== next.askTurns) d.gestureGrants.endHolder(pluginId);
    return true;
  });

  reg('ai.prices.set', (p, from) => {
    mainOnly(from);
    if (!isObj(p)) throw bad('params');
    if (p.prices === null) { d.settings.setPrices(null); return true; }
    if (!isObj(p.prices)) throw bad('prices');
    const entries = Object.entries(p.prices);
    if (entries.length === 0) throw bad('prices'); // nothing to set (the reset is null)
    const next: Record<string, Price> = {};
    for (const [k, v] of entries) {
      const ok = isObj(v) && typeof v.inUsdPerMTok === 'number' && typeof v.outUsdPerMTok === 'number';
      if (!PRICE_KEY.test(k) || !ok) throw bad('prices');
      const i = v.inUsdPerMTok as number, o = v.outUsdPerMTok as number;
      if (!(Number.isFinite(i) && Number.isFinite(o) && i >= 0 && o >= 0 && i <= MAX_PRICE && o <= MAX_PRICE)) throw bad('prices');
      next[k] = { inUsdPerMTok: i, outUsdPerMTok: o };
    }
    // Merged into the saved prices in this same synchronous step: a page that still draws the list from before another save never drops that price.
    const merged = { ...d.settings.get().prices, ...next };
    if (Object.keys(merged).length > MAX_PRICES) throw bad('prices');
    d.settings.setPrices(merged);
    return true;
  });

  reg('ai.dataKey.set', (p, from, meta) => {
    mainOnly(from);
    if (!isObj(p) || (p.key !== null && typeof p.key !== 'string')) throw bad('key');
    if (p.key !== null) gesture(meta, 'Saving the data key');
    const key = typeof p.key === 'string' ? p.key.trim() : null;
    if (key !== null && !DATA_KEY.test(key)) return Promise.resolve<{ ok: false; reason: 'bad_params' }>({ ok: false, reason: 'bad_params' });
    return serial(async (): Promise<{ ok: true } | { ok: false; reason: 'keychain_unavailable' }> => {
      try {
        if (key === null) await d.secrets.delete('producta', 'default'); else await d.secrets.set('producta', 'default', key);
      } catch (err) { log(`ai: data key write failed ${codeOf(err)}`); return { ok: false, reason: 'keychain_unavailable' }; }
      d.settings.setDataKeySet(key !== null); // the flag follows the keychain write, and is all the page and the broker know of it
      return { ok: true };
    });
  });

  let last = '';
  let seq = 0;
  /** The view is built after the address lookups: only the newest build is sent, and only when it differs from what the page last had. */
  const push = (): void => {
    const mine = ++seq;
    void view().then(v => {
      if (mine !== seq) return;
      const now = JSON.stringify(v);
      if (now === last) return;
      last = now;
      server.emit('ai.changed', v, 'main');
    }, e => log(`ai: view failed ${codeOf(e)}`));
  };
  d.settings.onChange(push);
  d.usage.onChange(push);
  d.grants.onChange(push);
  d.registry.onState(push);
  d.registry.onDropped(() => queueMicrotask(push)); // after the entry is gone
  d.order?.onChange(push);
}
