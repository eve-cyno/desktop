// The accept rule of evecyno.industry and the two handlers it guards. Industry answers one consumer: the built-in AI Chat. A call is
// answered only when the host attests the consumer as built in AND its id is AI Chat's; every other caller, first party or not, gets the one refusal text.
// The attested egress paths (API 1.33) are only logged: AI Chat's way out is the AI provider by design, and the results are library class.
import type { ServiceCallContext } from '@eve-cyno/plugin-api';

/** The built-in AI Chat plugin, the only consumer Industry answers. */
export const AICHAT_ID = 'dev.evecyno.aichat';

/** The one refusal text every other caller gets. */
export const REFUSAL = 'Industry answers AI Chat only.';
export const BAD_PARAMS = 'The tool or its arguments are not valid.';
export const FAILED = 'Industry could not answer this call.';

/** A fault the host passes on to the caller: only these four codes reach it (plugin-api ServicesApi.handle). */
export class ServiceFault {
  constructor(readonly code: 'bad_params' | 'not_found' | 'unavailable' | 'internal', readonly message: string) {}
}

/** Whether `consumer`, attested by `ctx`, may call evecyno.industry. Only the value `true` counts. */
export function acceptsCaller(consumer: string, ctx: Pick<ServiceCallContext, 'builtIn'> | null | undefined): boolean {
  return ctx !== null && ctx !== undefined && ctx.builtIn === true && consumer === AICHAT_ID;
}

export interface ServicePort {
  handle(iface: string, method: string, handler: (params: unknown, consumer: string, ctx: ServiceCallContext) => unknown | Promise<unknown>): void;
}

export interface IndustryHandlers {
  packGet(): unknown;
  toolsCall(params: unknown): Promise<unknown>;
}

/** Where the attested egress of each call goes; the console by default. */
export type EgressLog = (line: string) => void;

const defaultLog: EgressLog = (line) => { console.info(line); };

/**
 * Registers packGet and toolsCall of evecyno.industry on `services`. A host without services, or one that refuses the registration, leaves the
 * service unanswered. A fault thrown by a handler passes as it is; any other throw becomes `internal` with one generic text.
 */
export function serve(services: Partial<ServicePort> | undefined, h: IndustryHandlers, log: EgressLog = defaultLog): void {
  if (typeof services?.handle !== 'function') return;
  const guard = (fn: (params: unknown) => unknown | Promise<unknown>) => async (params: unknown, consumer: string, ctx: ServiceCallContext): Promise<unknown> => {
    const egress = Array.isArray(ctx?.egress) ? ctx.egress.filter((p): p is string => typeof p === 'string') : [];
    log(`evecyno.industry: call from ${String(consumer)}, egress [${egress.join(', ')}]`);
    if (!acceptsCaller(consumer, ctx)) throw new ServiceFault('unavailable', REFUSAL);
    try { return await fn(params); } catch (e) {
      if (e instanceof ServiceFault) throw e;
      throw new ServiceFault('internal', FAILED);
    }
  };
  try {
    services.handle('evecyno.industry', 'packGet', guard(() => h.packGet()));
    services.handle('evecyno.industry', 'toolsCall', guard((p) => h.toolsCall(p)));
  } catch { /* the host refused the registration: calls to it fail there */ }
}
