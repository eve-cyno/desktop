// Host-brokered inter-plugin services (pure, no Electron). A plugin offers typed, versioned services
// (`contributes.services`); another plugin calls them through the host, never directly, and only with the user's consent
// for that consumer/provider pair (Granted.services). The host validates params and results against the provider's schemas
// (in the validator worker, never on the main thread), tells the provider who is calling (attested, never taken from the
// params), and bounds every call: size, time, calls in flight and call rate.
import { createHash, randomBytes } from 'node:crypto';
import * as semver from 'semver';
import { coded } from './errors';
import type { ApiErrorCode } from './errors';
import type { Granted } from './grants';
import type { ManifestV1, ServiceDecl } from './manifest';
import { checkJson } from './jsonvalue';
import { optionalOf } from './optional';
import { EGRESS_ALL, egressOf } from './egress-attest';
import type { EgressPath } from './egress-attest';
import { TokenBuckets } from './tokenbucket';
import { validate as validateInWorker } from './validator';
import type { ValidationResult } from './validator';
import type { GestureGrants, GrantTicket } from './gesture';

export type Limits = { maxBytes: number; timeoutMs: number; maxInFlight: number; ratePerSec: number };
export const DEFAULT_LIMITS: Limits = { maxBytes: 262144, timeoutMs: 30_000, maxInFlight: 8, ratePerSec: 20 };

export type Sender = { send(msg: object): void };
export type ProviderInfo = { pluginId: string; hosts: string[] };

type BrokerOpts = {
  /** Starts the provider if needed (for a call of `iface`) and resolves once it can receive; returns the way to message it. */
  activate: (id: string, iface: string) => Promise<Sender>;
  now?: () => number;
  /** Runs `fn` after `ms`; returns the cancel function. Tests pass a fake clock. */
  schedule?: (fn: () => void, ms: number) => () => void;
  limits?: Partial<Limits>;
  validate?: (pluginId: string, schemaKey: string, schema: object, value: unknown, maxBytes: number) => Promise<ValidationResult>;
  /** The gesture grants (API 1.23.0, OsServices.grants). Absent: no call ever carries a grant. */
  grants?: Pick<GestureGrants, 'mark' | 'reserve' | 'drop' | 'mint' | 'endPair' | 'end'>;
  /** Whether a plugin is built in (the host's own rule). Only a call between two built-in plugins carries a grant. Absent: none is. */
  builtIn?: (pluginId: string) => boolean;
  /** The registry's first-party verdict on a plugin (firstpartyallow.ts, PluginRegistry.firstPartyExempt). Read only for the Industry tool log line's provider. Absent: none is. */
  firstParty?: (pluginId: string) => boolean;
  /** The host log (one line, words and counts only). Absent: the broker logs nothing. */
  log?: (line: string) => void;
};

/**
 * The consumer's act on a call (API 1.23.0 `ServiceCallParams.gesture`), decided by `services.call` in the call's own turn: `grant` with whether one main-page
 * credit of the consumer was spent for it (a real press at most 1 s old) and the ticket taken with that credit (reserveGrant), or `revoke`. `seq`:
 * the act's mark, taken in that same turn (the ticket's own when there is one; markAct). Either act ends what an older act of the consumer gave this
 * provider; one without a mark (a caller that took none) is marked when it reaches the broker.
 */
export type GestureAct = { act: 'grant'; credited: boolean; ticket?: GrantTicket; seq?: number } | { act: 'revoke'; seq?: number };

type Provider = { pluginId: string; version: string; decl: ServiceDecl; hosts: string[]; keys: Map<string, string>; served: ReadonlySet<string> };
type Pending = {
  providerId: string; consumerId: string; iface: string; method: string; resultSchema: object; resultKey: string;
  resolve(v: unknown): void; reject(e: unknown): void;
  /** Set for a call from an overlay page: that page's reload or close ends the call. */
  page?: PageToken;
};
type PageToken = { dead: boolean };

const MAX_MESSAGE = 200;
const PASS_THROUGH: ReadonlySet<string> = new Set(['bad_params', 'not_found', 'unavailable', 'internal']);

// Content hash of a schema, so the validator's cache key changes when the schema does (a plugin update).
const keyOf = (s: object): string => createHash('sha256').update(JSON.stringify(s)).digest('hex');

const err = (code: ApiErrorCode, message: string) => coded(code, message);
const notPermitted = () => err('not_permitted', 'services.call'); // the same words as an ungranted method

/**
 * What the host attests with a call, besides the consumer id: the characters the consumer may see now (its grant cut by the vault; empty when none or when
 * the vault could not be read) and whether it is a built-in plugin. API 1.23.0: the `service.invoke` may also carry `gesture`, a grant the broker minted for
 * this call (GestureAct); it is never part of the attestation a caller passes in, never taken from the params, and never in the consumer's reply.
 * API 1.32.0: `firstParty` is the registry's first-party verdict on the consumer (firstpartyallow.ts; false for a built-in); the provider decides what it unlocks.
 * API 1.33.0: `declared` is the consumer's registered manifest; the broker derives `canSendOut` and `egress` from it relative to the called provider (egressOf).
 * Without it the invoke fails closed: `canSendOut` true and every path.
 */
export interface ServiceAttest { characterIds: number[]; builtIn: boolean; firstParty: boolean; declared?: ManifestV1 }

/** API 1.33.0: the egress fields of an invoke for `attest` to `provider`; fail closed (every path) when the consumer's manifest is not there. */
const egressFields = (attest: ServiceAttest, provider: Provider): { canSendOut: boolean; egress: EgressPath[] } => {
  const egress = attest.declared ? egressOf(attest.declared, i => provider.served.has(i)) : [...EGRESS_ALL];
  return { canSendOut: egress.length > 0, egress };
};

export class ServiceBroker {
  private providers = new Map<string, Provider>();   // interface id -> provider
  private off = new Set<string>();                    // providers switched off (the registry's `disabled`): registered, but not listed (setSwitchedOff)
  private pending = new Map<string, Pending>();       // callId -> call
  private generation = new Map<string, number>();    // consumer -> page generation (bumped by a reload or unload)
  private pageCalls = new Map<string, Set<PageToken>>(); // consumer + overlay page -> its calls in flight (bounded by the in-flight cap)
  private inFlight = new Map<string, { n: number }>(); // consumer -> calls of its current page (a reload starts a new count)
  private buckets: TokenBuckets; // consumer + provider -> rate bucket
  private limits: Limits;
  private now: () => number;
  private schedule: NonNullable<BrokerOpts['schedule']>;
  private activate: BrokerOpts['activate'];
  private validate: NonNullable<BrokerOpts['validate']>;
  private grants: BrokerOpts['grants'];
  private builtIn: (pluginId: string) => boolean;
  private firstParty: (pluginId: string) => boolean;
  private log: (line: string) => void;

  constructor(opts: BrokerOpts) {
    this.activate = opts.activate;
    this.grants = opts.grants;
    this.builtIn = opts.builtIn ?? (() => false);
    this.firstParty = opts.firstParty ?? (() => false);
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.limits = { ...DEFAULT_LIMITS, ...opts.limits };
    this.buckets = new TokenBuckets(this.limits.ratePerSec, this.now);
    this.validate = opts.validate ?? ((p, k, s, v, max) => validateInWorker(p, k, s, v, max));
    this.schedule = opts.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); });
  }

  /** Registers the services a manifest provides. Throws `service_conflict` when another plugin already provides one of them. */
  addProvider(m: ManifestV1): void {
    const decls = m.contributes.services ?? [];
    for (const d of decls) {
      const cur = this.providers.get(d.id);
      if (cur && cur.pluginId !== m.id) throw err('service_conflict', `interface ${d.id} is already provided by another plugin`);
    }
    this.dropRegistration(m.id); // a reload or an update of the same plugin replaces its earlier registration (switched off, it stays off: setSwitchedOff)
    // The provider's whole reach: its required origins, then its optional ones (any of them may be switched on later). A consumer's consent line names
    // these, so it may overstate what the provider reaches now, never understate it (as a wider list).
    const origins = [...(m.permissions?.network ?? []), ...(m.permissions ? optionalOf(m).network ?? [] : [])];
    const hosts = [...new Set(origins)]; // whole origins: the line that names them shows an http one with its scheme (permtext.ts shownHost)
    const served: ReadonlySet<string> = new Set(decls.map(d => d.id)); // every interface this plugin serves (API 1.33.0: not a way out relative to it)
    for (const d of decls) {
      const keys = new Map<string, string>();
      for (const [name, meth] of Object.entries(d.methods)) { keys.set(`${name}:params`, keyOf(meth.params)); keys.set(`${name}:result`, keyOf(meth.result)); }
      this.providers.set(d.id, { pluginId: m.id, version: d.version, decl: d, hosts, keys, served });
    }
  }

  /** Whether the plugin has a call in flight, as consumer or provider (it is not idle). */
  busy(pluginId: string): boolean {
    for (const p of this.pending.values()) if (p.consumerId === pluginId || p.providerId === pluginId) return true;
    return false;
  }

  /** The provider stops offering (uninstalled, unloaded): its pending calls fail with `unavailable`. */
  removeProvider(id: string): void {
    this.dropRegistration(id);
    this.off.delete(id);
  }

  private dropRegistration(id: string): void {
    for (const [iface, p] of [...this.providers]) if (p.pluginId === id) this.providers.delete(iface);
    this.providerGone(id);
    this.buckets.deleteWhere(k => k.endsWith(`\0${id}`));
  }

  /**
   * The registry switched the plugin off (`disabled`: by the user, by its consent or by a revocation) or on again. While off, its
   * interfaces are not listed: `available` (capabilities().services) leaves them out and a call gets the answer of no provider (`not_permitted`), starting nothing;
   * its calls in flight end `unavailable`. The registration stays (consent: `providersFor`; the interface conflict), so a consumer's grant naming it never changes.
   * A plugin that is only stopped or suspended is on: a call starts it.
   */
  setSwitchedOff(id: string, off: boolean): void {
    if (!off) { this.off.delete(id); return; }
    this.off.add(id);
    this.providerGone(id);
  }

  // The consumer's current page is gone: its calls end now with `unavailable` (their replies would go to a dead port), and a call
  // of the old generation that has not been sent yet is never sent.
  private dropConsumerCalls(id: string): void {
    this.generation.set(id, (this.generation.get(id) ?? 0) + 1);
    this.inFlight.delete(id);
    for (const [callId, p] of [...this.pending]) {
      if (p.consumerId !== id) continue;
      this.pending.delete(callId);
      p.reject(err('unavailable', 'service unavailable'));
    }
  }

  /** Forgets a consumer's counters (the plugin was unloaded) and ends its calls. */
  forgetConsumer(id: string): void {
    this.dropConsumerCalls(id); // the generation stays: a call of the old page must still see that it is old
    this.buckets.deleteWhere(k => k.startsWith(`${id}\0`));
  }

  /**
   * An overlay page of a consumer was reloaded, crashed or closed: its calls in flight end now with `unavailable` and are never sent. The
   * consumer's other pages and its counters are untouched. (`pageKey` `main` is `pageReloaded`.)
   */
  pageGone(id: string, pageKey: string): void {
    if (pageKey === 'main') { this.pageReloaded(id); return; }
    const toks = this.pageCalls.get(`${id}\0${pageKey}`);
    if (!toks) return;
    this.pageCalls.delete(`${id}\0${pageKey}`);
    for (const t of toks) t.dead = true;
    for (const [callId, p] of [...this.pending]) {
      if (!p.page || !toks.has(p.page)) continue;
      this.pending.delete(callId);
      p.reject(err('unavailable', 'service unavailable'));
    }
  }

  /**
   * A plugin page was reloaded or navigated: calls to it as a provider fail with `unavailable` now (not after the timeout), and
   * as a consumer its pending calls end and it starts a new in-flight count. The rate buckets stay.
   */
  pageReloaded(id: string): void {
    this.providerGone(id);
    this.dropConsumerCalls(id);
  }

  /** Who provides what a manifest asks to consume, for the consent prompt and `ensureGrant`. */
  providersFor(m: ManifestV1): Record<string, ProviderInfo> {
    const out: Record<string, ProviderInfo> = {};
    for (const iface of Object.keys(m.permissions?.services ?? {})) {
      const p = this.providers.get(iface);
      if (p) out[iface] = { pluginId: p.pluginId, hosts: [...p.hosts] };
    }
    return out;
  }

  // Allowed only when the consent names the provider that is installed now and not switched off, and its version still satisfies the consented range.
  private allowed(g: Granted, iface: string): Provider | null {
    if (!Object.hasOwn(g.services, iface)) return null;
    const s = g.services[iface];
    const p = this.providers.get(iface);
    if (!p || this.off.has(p.pluginId) || s.provider === null || s.provider !== p.pluginId) return null;
    if (semver.validRange(s.range) === null || !semver.satisfies(p.version, s.range)) return null;
    return p;
  }

  /** The interfaces this consumer may call right now, interface id -> installed version. */
  available(consumer: ManifestV1, g: Granted): Record<string, string> {
    const out: Record<string, string> = {};
    for (const iface of Object.keys(consumer.permissions?.services ?? {})) {
      const p = this.allowed(g, iface);
      if (p) out[iface] = p.version;
    }
    return out;
  }

  private take(consumer: string, provider: string): boolean { return this.buckets.take(`${consumer}\0${provider}`); }

  /**
   * API 1.23.0: the ticket of a credited `grant` act, taken by `services.call` in the act's own turn (before its first await), for the provider that
   * `iface` resolves to now (its holder, so only that provider's ends and the consumer's touch it). Undefined with no grant store or no provider. The caller
   * drops it when the call ends (`dropGrant`); every end that would touch its grant kills it meanwhile, and a dead ticket mints nothing.
   */
  reserveGrant(consumerId: string, g: Granted, iface: string): GrantTicket | undefined {
    const p = this.allowed(g, iface);
    return p && this.grants ? this.grants.reserve(consumerId, p.pluginId) : undefined;
  }
  dropGrant(ticket: GrantTicket): void { this.grants?.drop(ticket); }
  /** The mark of an act without a ticket (a `revoke`, a `grant` with no press), taken in its own turn. Undefined with no grant store. */
  markAct(): number | undefined { return this.grants?.mark(); }

  /**
   * `pageKey`: the page the call came from (`main`, or `overlay:<id>`; an overlay page's reload or close ends its calls, see `pageGone`). `act` (API 1.23.0): the
   * consumer's act; it ends what an older act of the pair made (grant and tickets), a `revoke` even when the call is then refused (the holder is the plugin
   * registered for `iface`), a `grant` once the provider is known; and a credited `grant`
   * from the main page of a built-in consumer to a built-in provider mints a new one from the ticket right before the call is sent, for a method a grant is
   * for only (GRANT_METHODS; a call that never reaches the provider mints nothing).
   */
  async call(consumerId: string, g: Granted, iface: string, method: string, params: unknown, pageKey = 'main', attest?: ServiceAttest, act?: GestureAct): Promise<unknown> {
    const ticket = act?.act === 'grant' ? act.ticket : undefined;
    try {
      return await this.callAct(consumerId, g, iface, method, params, pageKey, attest, act, ticket);
    } finally {
      if (ticket) this.grants?.drop(ticket); // used up by its mint, or never minted: either way it is gone (the caller drops it too)
    }
  }

  private async callAct(consumerId: string, g: Granted, iface: string, method: string, params: unknown, pageKey: string, attest: ServiceAttest | undefined, act: GestureAct | undefined, ticket: GrantTicket | undefined): Promise<unknown> {
    const provider = this.allowed(g, iface);
    // A revoke ends what the consumer's older acts gave the provider of this interface before the permission check, so it still ends them when the pair
    // no longer resolves (consent changed, provider switched off, version out of range). The holder is the plugin registered for `iface` now: endPair touches only
    // this consumer's grants and tickets for that one holder, never another consumer's, nor this consumer's grants held by another plugin.
    if (act?.act === 'revoke' && this.grants) {
      const holder = provider?.pluginId ?? this.providers.get(iface)?.pluginId;
      if (holder !== undefined) this.grants.endPair(consumerId, holder, act.seq ?? this.grants.mark());
    }
    if (!provider) throw notPermitted();
    // The user acted again: what an older act gave this provider ends, whatever comes next; a newer act's ticket or grant does not.
    if (act?.act === 'grant' && this.grants) this.grants.endPair(consumerId, provider.pluginId, act.seq ?? ticket?.seq ?? this.grants.mark()); // the ticket's mark is the act's
    if (!Object.hasOwn(provider.decl.methods, method)) throw err('not_found', 'method');
    const decl = provider.decl.methods[method];
    const count = this.inFlight.get(consumerId) ?? { n: 0 };
    if (count.n >= this.limits.maxInFlight || !this.take(consumerId, provider.pluginId)) throw err('rate_limited', 'too many service calls');
    count.n++;
    this.inFlight.set(consumerId, count);
    const gen = this.generation.get(consumerId) ?? 0;
    const token: PageToken | undefined = pageKey === 'main' ? undefined : { dead: false };
    const tokKey = `${consumerId}\0${pageKey}`;
    if (token) { let set = this.pageCalls.get(tokKey); if (!set) this.pageCalls.set(tokKey, set = new Set()); set.add(token); }
    try {
      return await this.run(consumerId, gen, provider, iface, method, decl.result, params === undefined ? {} : params, decl.params, token, attest, act);
    } finally {
      if (token) { const set = this.pageCalls.get(tokKey); set?.delete(token); if (set?.size === 0) this.pageCalls.delete(tokKey); }
      count.n--; // this page's count: a reload since then replaced it
      if (count.n <= 0 && this.inFlight.get(consumerId) === count) this.inFlight.delete(consumerId);
    }
  }

  /**
   * One log line when a Fit or Industry tool call from a built-in plugin ends (the provider built in, or for Industry first party): `service: fit tool=<name> status=<s> class=<c> ms=<n>` (or `code=<error code>`
   * when it failed). The name is the provider's own pack name and is printed only when it is a plain lowercase word, else `other`. Never the arguments or the result.
   */
  private async run(consumerId: string, gen: number, provider: Provider, iface: string, method: string, resultSchema: object, params: unknown, paramsSchema: object, page?: PageToken, attest?: ServiceAttest, act?: GestureAct): Promise<unknown> {
    const label = iface === 'evecyno.fit' ? 'fit' : iface === 'evecyno.industry' ? 'industry' : '';
    // The consumer is built in; the provider too, or for Industry the registry's first-party install (it never ships in a bundled root).
    const providerOk = this.builtIn(provider.pluginId) || (label === 'industry' && this.firstParty(provider.pluginId));
    if (!label || method !== 'toolsCall' || !this.builtIn(consumerId) || !providerOk) return this.runCall(consumerId, gen, provider, iface, method, resultSchema, params, paramsSchema, page, attest, act);
    const t0 = this.now();
    const tool = (params as { tool?: unknown } | null)?.tool;
    const name = typeof tool === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(tool) ? tool : 'other';
    const word = (v: unknown, ok: RegExp): string => (typeof v === 'string' && ok.test(v) ? v : 'other');
    try {
      const r = await this.runCall(consumerId, gen, provider, iface, method, resultSchema, params, paramsSchema, page, attest, act);
      const o = (r ?? {}) as { status?: unknown; class?: unknown };
      this.log(`service: ${label} tool=${name} status=${word(o.status, /^[a-z_]{1,32}$/)} class=${word(o.class, /^[a-z_]{1,32}$/)} ms=${Math.max(0, Math.round(this.now() - t0))}`);
      return r;
    } catch (e) {
      this.log(`service: ${label} tool=${name} code=${word((e as { code?: unknown } | null)?.code, /^[a-z_]{1,32}$/)} ms=${Math.max(0, Math.round(this.now() - t0))}`);
      throw e;
    }
  }

  // One deadline per call, from its start: validation, starting the provider and the reply all count against `timeoutMs`.
  private async runCall(consumerId: string, gen: number, provider: Provider, iface: string, method: string, resultSchema: object, params: unknown, paramsSchema: object, page?: PageToken, attest?: ServiceAttest, act?: GestureAct): Promise<unknown> {
    let expire: () => void = () => {};
    const expired = new Promise<never>((_, rej) => { expire = () => rej(err('timeout', 'timed out')); });
    expired.catch(() => undefined);
    const cancel = this.schedule(() => expire(), this.limits.timeoutMs);
    let callId = '';
    try {
      const c = checkJson(params, this.limits.maxBytes);
      if (!c.ok) throw c.reason === 'too_large' ? err('too_large', `params larger than ${this.limits.maxBytes} bytes`) : err('bad_params', 'params must be JSON');
      // The params are the consumer's value: validation time is charged to the consumer, so it cannot stall the provider's other callers.
      const v = await Promise.race([this.validate(consumerId, `${iface}:${provider.keys.get(`${method}:params`)}`, paramsSchema, params, this.limits.maxBytes), expired]);
      if (!v.ok) throw err(v.code, v.code === 'internal' ? 'internal error' : v.message);
      // A call of a page that is gone never starts a provider: the consumer's generation is checked before activation, not after. Nor does a provider switched off meanwhile.
      if (this.providers.get(iface) !== provider || this.off.has(provider.pluginId) || (this.generation.get(consumerId) ?? 0) !== gen || page?.dead) throw err('unavailable', 'service unavailable');
      let sender: Sender;
      try { sender = await Promise.race([this.activate(provider.pluginId, iface), expired]); }
      catch (e) { throw (e as { code?: unknown })?.code === 'timeout' ? err('timeout', 'timed out') : err('unavailable', 'service unavailable'); }
      // The provider may have been removed, replaced or switched off while it started (a switch-off in the microtask before this line too): it is sent nothing.
      if (this.providers.get(iface) !== provider || this.off.has(provider.pluginId) || (this.generation.get(consumerId) ?? 0) !== gen || page?.dead) throw err('unavailable', 'service unavailable');
      callId = randomBytes(16).toString('hex');
      const id = callId;
      // API 1.23.0: the grant is minted here, after validation, activation and the last liveness check, so only a call that is sent carries one. A main-page
      // call only (an overlay page earns no main-page credit), both plugins built in, from the act's own live ticket (an end since the press killed it),
      // for a method a grant is for. A mint that fails sends no grant (the provider then refuses Claude Code).
      let gesture: string | undefined;
      if (act?.act === 'grant' && act.credited && act.ticket !== undefined && act.ticket.consumer === consumerId && page === undefined && this.grants && this.builtIn(consumerId) && this.builtIn(provider.pluginId)) {
        try { gesture = this.grants.mint(act.ticket, provider.pluginId, iface, method); } catch { gesture = undefined; }
      }
      const reply = new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, {
          providerId: provider.pluginId, consumerId, iface, method, resultSchema, resultKey: `${iface}:${provider.keys.get(`${method}:result`)}`,
          resolve, reject, page,
        });
        try {
          // Built from picked fields: `consumer` (and `characterIds`, `builtIn`, 1.32.0 `firstParty` and 1.33.0 `canSendOut` and `egress`) is the host's attestation
          // and nothing of the params is spread into the message.
          // `gesture` is the grant minted just above for this provider, or absent.
          sender.send({ event: 'service.invoke', data: { callId: id, iface, method, params, consumer: consumerId, ...(attest ? { characterIds: [...attest.characterIds], builtIn: attest.builtIn === true, firstParty: attest.firstParty === true, ...egressFields(attest, provider) } : {}), ...(gesture !== undefined ? { gesture } : {}) } });
        } catch {
          this.pending.delete(id);
          reject(err('unavailable', 'service unavailable')); // never delivered: the catch below ends the grant
        }
      });
      try {
        return await Promise.race([reply, expired]);
      } catch (e) {
        // A grant-carrying call that fails after its mint (the send threw, the provider refused or is gone, the consumer's page went, the deadline
        // passed) ends exactly the grant it minted: the consumer sees a failure, so nothing may go on paying with that grant.
        if (gesture !== undefined) this.grants?.end(gesture);
        throw e;
      }
    } finally {
      cancel();
      if (callId) this.pending.delete(callId); // a late reply finds nothing
    }
  }

  /** The provider answered a call. Only the provider that received the callId can resolve it; anything else is dropped. */
  result(providerId: string, msg: { callId: string; result?: unknown; error?: { code: string; message: string } }): void {
    if (typeof msg?.callId !== 'string') return;
    const p = this.pending.get(msg.callId);
    if (!p || p.providerId !== providerId) return;
    this.pending.delete(msg.callId);
    // A provider switched off has no call to answer (setSwitchedOff ended them): should one still be here, it ends `unavailable`, never with this reply.
    if (this.off.has(providerId)) { p.reject(err('unavailable', 'service unavailable')); return; }
    if (msg.error !== undefined) {
      const e = msg.error;
      const code = typeof e?.code === 'string' && PASS_THROUGH.has(e.code) ? e.code as ApiErrorCode : 'internal';
      const text = typeof e?.message === 'string' ? e.message.slice(0, MAX_MESSAGE) : '';
      p.reject(err(code, code === 'internal' && !text ? 'internal error' : text || code));
      return;
    }
    const bad = (why: string): void => {
      console.warn(`service result refused: ${p.iface}.${p.method} (${why})`); // interface, method and a fixed word, never the value or a path in it
      p.reject(err('internal', 'service returned an invalid result'));
    };
    const json = checkJson(msg.result, this.limits.maxBytes);
    if (!json.ok) { bad(json.reason); return; }
    // Result validation is charged to the provider+consumer pair: one consumer's burst cannot starve another pair's, and a
    // slow schema or a costly answer opens the breaker for that pair only.
    this.validate(`${p.providerId}\u2192${p.consumerId}`, p.resultKey, p.resultSchema, msg.result, this.limits.maxBytes).then(
      r => {
        if (r.ok) p.resolve(msg.result);
        else if (r.code === 'rate_limited') p.reject(err('rate_limited', 'too many service calls'));
        else bad(r.reason ?? r.code);
      },
      () => bad('worker'),
    );
  }

  /** The provider crashed or went away: its pending calls fail with `unavailable`. */
  providerGone(providerId: string): void {
    for (const [id, p] of [...this.pending]) {
      if (p.providerId !== providerId) continue;
      this.pending.delete(id);
      p.reject(err('unavailable', 'service unavailable'));
    }
  }
}
