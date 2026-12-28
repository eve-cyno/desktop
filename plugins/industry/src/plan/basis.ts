// The frozen basis of a revision: copied from the answer of a plan made with `frozen: {}`. The Store's
// validator checks its shape and bounds when the revision is written; this module only takes it out of the answer.
import type { Basis, PlanFrozen } from '../store/schema.js';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An answer that lacks a part every plan has: nothing is written. */
export const PLAN_INCOMPLETE = 'Industry got only a part of the plan, so nothing was saved. Try again.';

/** A JSON copy of the value; an integer above 2^53 (the engine client's bigint) cannot be stored and is refused. */
function copy<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (_k, x: unknown) => {
    if (typeof x === 'bigint') throw new Error('A number in this plan is too large to store, so the plan was not saved. Split it into several projects.');
    return x;
  })) as T;
}

/**
 * The basis of a plan answer: `claims` from `stockTaken`, `carried` and `frozen`, in the answer's order. The engine leaves out an
 * empty `stockTaken` or `carried` and writes a nil map as null; both are the empty value. An answer without `frozen` came from a
 * call that did not ask for it and is refused.
 */
export function basisOf(result: unknown): Basis {
  const r = isRec(result) ? result : {};
  const f = r.frozen;
  if (!isRec(f)) throw new Error(PLAN_INCOMPLETE);
  const frozen: PlanFrozen = {
    attempts: (f.attempts ?? {}) as PlanFrozen['attempts'],
    runCaps: (f.runCaps ?? {}) as PlanFrozen['runCaps'],
    blueprints: (f.blueprints ?? {}) as PlanFrozen['blueprints'],
  };
  return copy({ claims: (r.stockTaken ?? []) as Basis['claims'], carried: (r.carried ?? {}) as Basis['carried'], frozen });
}
