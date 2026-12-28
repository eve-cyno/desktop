// Fake services broker, the provider side of host/src/services.ts as far as one plugin's tests need it.
//   handle(iface, method, h)   what the plugin registers (ServicesPort); h gets (params, consumer, ctx)
//   call({ consumer, ctx, iface, method, params })   what a consumer's call does in the broker:
//     params JSON and at most 256 KiB (too_large) -> params against the manifest schema, Ajv 2020 with the host's options (bad_params) ->
//     unknown method (not_found) -> the handler gets a JSON copy of the params, the attested `consumer` and a copy of the attested `ctx`
//     (`{ characterIds, builtIn, firstParty?, egress? }`, `firstParty` and `egress` only when the caller gave them; ctx: null = the host sent none) -> a thrown { code, message } passes only as bad_params, not_found,
//     unavailable or internal (any other code becomes internal), the message is cut at 200 characters -> the result must be JSON, at most
//     256 KiB and match the result schema, or the caller gets internal "service returned an invalid result".
//   log             one record per call: consumer, ctx, outcome ('ok' or the code) and `refusal` for the broker's own refusals
//                   (params_too_large, params_invalid, result_too_large, result_invalid): the size guard test asserts there is none.
// Every interface of the manifest may be registered (the page registers all of them); calls go to `iface` only.
// Not modelled: the 30 s deadline, the rate limits, consent and the 2 s wait for a late handler (an unregistered method is not_found at once).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServicesPort } from '../../src/ports.js';

export const SERVICE_MAX_BYTES = 256 * 1024;
const MAX_MESSAGE = 200;
const PASS_THROUGH: ReadonlySet<string> = new Set(['bad_params', 'not_found', 'unavailable', 'internal']);

export type ServiceCode = 'not_permitted' | 'bad_params' | 'not_found' | 'unavailable' | 'timeout' | 'rate_limited' | 'too_large' | 'service_conflict' | 'internal';
export type ServiceError = Error & { code: ServiceCode };
/** The attested context. `firstParty` (API 1.32) is absent when the test models an older host (the accept-rule test). */
export interface ServiceCtx { characterIds: number[]; builtIn: boolean; firstParty?: boolean; egress?: unknown }
export type ServiceHandler = (params: unknown, consumer: string, ctx: ServiceCtx) => unknown | Promise<unknown>;
export type Refusal = 'params_too_large' | 'params_invalid' | 'result_too_large' | 'result_invalid';
export interface CallRecord { consumer: string; ctx: ServiceCtx | null; iface: string; method: string; outcome: 'ok' | ServiceCode; refusal?: Refusal }
export interface CallArgs { consumer?: string; ctx?: ServiceCtx | null; iface?: string; method: string; params?: unknown }
export interface FakeServicesOptions {
  /** The interface this plugin contributes. Default: the first of the manifest. */
  iface?: string;
  /** Another manifest than the plugin's own (a path to a plugin.json). */
  manifestPath?: string;
}

type Validate = ((v: unknown) => boolean) & { errors?: { instancePath: string; keyword: string; message?: string; params: Record<string, unknown> }[] | null };
interface AjvLike { compile(schema: object): Validate; addKeyword(k: { keyword: string; schemaType: string }): AjvLike }
type AjvCtor = new (o: Record<string, unknown>) => AjvLike;

const here = dirname(fileURLToPath(import.meta.url)); // build/test/fakes
export const PLUGIN_ROOT = join(here, '..', '..', '..');
// ajv is the app's dependency; the plugin has none of its own (as the other plugins' manifest tests do).
const Ajv2020 = (createRequire(join(PLUGIN_ROOT, '..', '..', 'host', 'package.json'))('ajv/dist/2020') as { default: AjvCtor }).default;

/** newPluginAjv() of host/src/manifest.ts: the one validator the host runs for service calls. */
function pluginAjv(): AjvLike {
  return new Ajv2020({ strict: true, inlineRefs: false, loopEnum: 8, loopRequired: 8, logger: false })
    .addKeyword({ keyword: 'x-unit', schemaType: 'string' }).addKeyword({ keyword: 'x-enumLabels', schemaType: 'array' })
    .addKeyword({ keyword: 'x-multiline', schemaType: 'boolean' }).addKeyword({ keyword: 'x-preview', schemaType: 'boolean' });
}
/** A copy of the attested ctx; `firstParty` is copied only when present, so an old host's ctx stays without the key. */
const copyCtx = (c: ServiceCtx): ServiceCtx => ({
  characterIds: [...c.characterIds], builtIn: c.builtIn, ...('firstParty' in c ? { firstParty: c.firstParty } : {}),
  ...('egress' in c ? { egress: Array.isArray(c.egress) ? [...c.egress] : c.egress } : {}),
});
const coded = (code: ServiceCode, message: string): ServiceError => Object.assign(new Error(message), { code }) as ServiceError;

function describe(e: NonNullable<Validate['errors']>[number]): string {
  const where = e.instancePath || '/';
  if (e.keyword === 'additionalProperties') return `${where}/${String(e.params.additionalProperty)}: unknown key`;
  return `${where}: ${e.message ?? 'invalid'}`;
}
const jsonBytes = (v: unknown): number | null => {
  try { const t = JSON.stringify(v); return t === undefined ? null : Buffer.byteLength(t, 'utf8'); } catch { return null; }
};

export class FakeServices implements ServicesPort {
  readonly log: CallRecord[] = [];
  /** The manifest's declaration of the interface: methods with their params and result schemas. */
  readonly methods: Record<string, { params: object; result: object }>;
  readonly iface: string;
  /** `iface.method` of every method the manifest contributes, over all its interfaces. */
  private readonly declared: ReadonlySet<string>;
  /** Keyed `iface.method`. */
  private readonly handlers = new Map<string, ServiceHandler>();
  private readonly params = new Map<string, Validate>();
  private readonly results = new Map<string, Validate>();

  constructor(o: FakeServicesOptions = {}) {
    const m = JSON.parse(readFileSync(o.manifestPath ?? join(PLUGIN_ROOT, 'plugin.json'), 'utf8')) as { contributes: { services: { id: string; methods: FakeServices['methods'] }[] } };
    const decl = m.contributes.services.find((s) => o.iface === undefined || s.id === o.iface);
    if (!decl) throw new Error(`manifest has no service ${String(o.iface)}`);
    this.iface = decl.id;
    this.methods = decl.methods;
    this.declared = new Set(m.contributes.services.flatMap((s) => Object.keys(s.methods).map((x) => `${s.id}.${x}`)));
    const ajv = pluginAjv();
    for (const [name, d] of Object.entries(decl.methods)) { this.params.set(name, ajv.compile(d.params)); this.results.set(name, ajv.compile(d.result)); }
  }

  // ---- ServicesPort
  handle(iface: string, method: string, h: ServiceHandler): void {
    if (!this.declared.has(`${iface}.${method}`)) throw new Error(`${iface}.${method} is not contributed by the manifest`);
    this.handlers.set(`${iface}.${method}`, h);
  }
  /** Whether a handler is registered for `method` of `iface` (default: this one) (the boot test: registered before the engine starts). */
  has(method: string, iface: string = this.iface): boolean { return this.handlers.has(`${iface}.${method}`); }

  // ---- the consumer's side
  async call(a: CallArgs): Promise<unknown> {
    const consumer = a.consumer ?? 'test.consumer';
    const ctx: ServiceCtx | null = a.ctx === undefined ? { characterIds: [], builtIn: false } : a.ctx;
    const rec: CallRecord = { consumer, ctx: ctx && copyCtx(ctx), iface: a.iface ?? this.iface, method: a.method, outcome: 'ok' };
    this.log.push(rec);
    const fail = (code: ServiceCode, message: string, refusal?: Refusal): never => {
      rec.outcome = code;
      if (refusal) rec.refusal = refusal;
      throw coded(code, message);
    };
    const params = a.params === undefined ? {} : a.params;
    const pb = jsonBytes(params);
    if (pb === null) return fail('bad_params', 'params must be JSON', 'params_invalid');
    if (pb > SERVICE_MAX_BYTES) return fail('too_large', `params larger than ${SERVICE_MAX_BYTES} bytes`, 'params_too_large');
    if (rec.iface !== this.iface) return fail('not_permitted', 'services.call');
    const pv = this.params.get(a.method);
    if (!pv) return fail('not_found', 'unknown method');
    const copy: unknown = JSON.parse(JSON.stringify(params));
    if (!pv(copy)) return fail('bad_params', (pv.errors ?? []).map(describe).join('; ') || 'invalid params', 'params_invalid');
    const h = this.handlers.get(`${this.iface}.${a.method}`);
    if (!h) return fail('not_found', 'no handler is registered for the method');
    let result: unknown;
    try {
      result = await h(copy, consumer, (ctx ? copyCtx(ctx) : undefined) as ServiceCtx);
    } catch (e) {
      const x = e as { code?: unknown; message?: unknown } | null;
      const c = typeof x?.code === 'string' && PASS_THROUGH.has(x.code) ? x.code as ServiceCode : 'internal';
      const text = typeof x?.message === 'string' ? x.message.slice(0, MAX_MESSAGE) : '';
      return fail(c, c === 'internal' && !text ? 'internal error' : text || c);
    }
    const rb = jsonBytes(result);
    if (rb === null) return fail('internal', 'service returned an invalid result', 'result_invalid');
    if (rb > SERVICE_MAX_BYTES) return fail('internal', 'service returned an invalid result', 'result_too_large');
    const out: unknown = JSON.parse(JSON.stringify(result));
    if (!this.results.get(a.method)!(out)) return fail('internal', 'service returned an invalid result', 'result_invalid');
    return out;
  }
}
