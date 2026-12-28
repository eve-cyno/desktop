// The acceptance rule a solver tool asks for. A tool call that states what to keep is a request; one that leaves it open takes the engine's fallback for the
// kind, which is the one place outside the dialogs where a proposal can be marked as run under the fallback rule. This file is the only one under `src/service` that may build a fallback policy.
import { fallback, type Kind, type Policy } from '../logic/acceptance.js';

export const AT_LEAST_MIN = 90;
export const AT_LEAST_MAX = 100;
/** The one set of rule args (pack.ts declares exactly these on the solver tools): `tolerance` is the percent both stats keep, `keepDps` and `keepEhp` set one stat (and win over `tolerance`). */
export const POLICY_ARGS = ['tolerance', 'keepDps', 'keepEhp', 'baseline', 'allowRigChanges', 'allowT2toT1'];

export type PolicyResult = { ok: true; policy: Policy } | { ok: false; why: string };
type Args = Record<string, unknown>;

const percent = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= AT_LEAST_MIN && v <= AT_LEAST_MAX;

/**
 * Tool args to a Policy. What to keep: `tolerance` (both stats), `keepDps`, `keepEhp` (whole percent, 90 to 100): "keep DPS, lose at most 5 % EHP" is `keepDps: 100, keepEhp: 95`.
 * Any of them present: `from: 'request'` and exactly those gates. None: the gates of the fallback for the kind and `from: 'fallback'` (Fix keeps both at 98, the others gate nothing),
 * even when `baseline` or an option is stated: those do not say what to keep, so the fallback note still shows.
 */
export function policyFromArgs(kind: Kind, a: Args): PolicyResult {
  const base = fallback(kind);
  for (const k of ['tolerance', 'keepDps', 'keepEhp'] as const) if (a[k] !== undefined && !percent(a[k])) return { ok: false, why: `${k} is a whole percent from ${AT_LEAST_MIN} to ${AT_LEAST_MAX}.` };
  if (a.baseline !== undefined && a.baseline !== 'flown' && a.baseline !== 'designed') return { ok: false, why: 'baseline is flown or designed.' };
  for (const k of ['allowRigChanges', 'allowT2toT1'] as const) if (a[k] !== undefined && typeof a[k] !== 'boolean') return { ok: false, why: `${k} is true or false.` };
  const dps = (a.keepDps ?? a.tolerance) as number | undefined;
  const ehp = (a.keepEhp ?? a.tolerance) as number | undefined;
  const stated = dps !== undefined || ehp !== undefined;
  const gates: Policy['gates'] = stated
    ? [...(dps === undefined ? [] : [{ stat: 'dps' as const, atLeast: dps }]), ...(ehp === undefined ? [] : [{ stat: 'ehp' as const, atLeast: ehp }])]
    : base.gates;
  return {
    ok: true,
    policy: {
      gates,
      baseline: (a.baseline as 'flown' | 'designed' | undefined) ?? base.baseline,
      allowT2toT1: typeof a.allowT2toT1 === 'boolean' ? a.allowT2toT1 : base.allowT2toT1,
      allowRigChanges: typeof a.allowRigChanges === 'boolean' ? a.allowRigChanges : base.allowRigChanges,
      from: stated ? 'request' : base.from,
    },
  };
}
