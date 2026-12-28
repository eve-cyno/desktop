// The one accept rule of every Assets service: `assets.owned`, `assets.stock` and
// `assets.industry`. A caller is answered only when the host attests it as built in OR first party, AND its plugin id is on the list, AND every egress path
// the host attests for it is one reviewed for that id. The id alone is never enough: a sideloaded or developer-folder copy of Industry carries the same id
// with `firstParty: false` and is refused. A host older than API 1.32 sends no `firstParty`; that counts as false. Only the value `true` counts for
// either flag.
// Egress: since API 1.33 the host attests `egress`, the paths by which the consumer could send what it gets out of the app,
// read from its declared manifest. A path nobody reviewed for the consumer (a later Industry that declares network, AI or account) is refused; so is a
// missing or non-array `egress` (a host older than 1.33), the same as a missing `firstParty`. Every refusal is the one text (service/common.ts).
import type { ServiceContext } from '../ports.js';

/** The first-party Industry plugin. */
export const INDUSTRY_ID = 'dev.evecyno.industry';

/** Plugin ids whose calls the Assets services answer, shared by all three services. Emptying it refuses every consumer. */
export const ALLOWED_CONSUMERS: readonly string[] = Object.freeze([INDUSTRY_ID]);

/**
 * The egress paths reviewed per consumer id. Industry may provide a service: its only way out is `evecyno.industry`, whose result schema is closed and
 * whose answers are plan summaries for AI Chat. An id not listed here is answered only with no egress path at all.
 * Reversal (to refuse egress altogether): set Industry's entry to [] and restore the earlier consent texts.
 */
export const REVIEWED_EGRESS: Readonly<Record<string, readonly string[]>> = Object.freeze({ [INDUSTRY_ID]: Object.freeze(['provides']) });

/**
 * Whether every path of the attested `egress` is reviewed for `consumer`. Not an array is false. `includes` compares without coercion, so an entry that is
 * not one of the reviewed strings (a number, null, a nested array) is false too.
 */
function egressReviewed(egress: unknown, consumer: string): boolean {
  if (!Array.isArray(egress)) return false;
  const reviewed = Object.hasOwn(REVIEWED_EGRESS, consumer) ? REVIEWED_EGRESS[consumer]! : [];
  return egress.every((path: unknown) => reviewed.includes(path as string));
}

/**
 * Whether `consumer`, attested by `ctx`, may call an Assets service: (built in or first party) and on `allowed` (default ALLOWED_CONSUMERS) and every
 * attested egress path reviewed for it (REVIEWED_EGRESS).
 */
export function acceptsCaller(ctx: ServiceContext, consumer: string, allowed: readonly string[] = ALLOWED_CONSUMERS): boolean {
  return (ctx.builtIn === true || ctx.firstParty === true) && allowed.includes(consumer) && egressReviewed(ctx.egress, consumer);
}
