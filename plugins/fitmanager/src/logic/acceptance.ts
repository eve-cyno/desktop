// The acceptance rule of a solve, the tie rank, and the capacitor-warning rule: pure, our own code, mirrored by the engine's solver
// (eve-cyno-data fit/solve/accept.go and warnings.go). test/acceptance.test.ts runs it on test/fixtures/acceptance-vectors.json.

export type Kind = 'refit' | 'downgrade' | 'convert';
export interface Gate { stat: 'dps' | 'ehp'; atLeast: number }
/** The rule of one request. `allowT2toT1` stays in the wire policy and is ignored except by Convert's classic pass (2026-11-09). */
export interface Policy { gates: Gate[]; baseline: 'flown' | 'designed'; allowT2toT1: boolean; allowRigChanges: boolean; from: 'request' | 'fallback' }
/** What the rule reads of one evaluation. `stablePct` and `secondsToEmpty` are read by capacitorWarn only. */
export interface Eval { dps: number; ehp: number; valid: boolean; capStable: boolean; stablePct?: number; secondsToEmpty?: number }
export interface Verdict { accepted: boolean; gatesMet: boolean; objective: number }

/** The capacitor warning thresholds: percentage points a stable capacitor may settle lower, and the share of the baseline's seconds to empty an unstable one may lose. */
export const CAP_STABLE_PCT_DROP = 1.0;
export const CAP_SECONDS_DROP = 0.05;

/** Rounds to 10 significant digits (1e-9 relative): applied before any comparison of stats, ratios and objectives. */
export function round9(x: number): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  return Number(x.toExponential(9));
}

/** Fix keeps DPS and EHP at 98 % of the baseline; Downgrade and Convert gate on validity only. Rig changes are off. */
export function fallback(kind: Kind): Policy {
  return { gates: kind === 'refit' ? [{ stat: 'dps', atLeast: 98 }, { stat: 'ehp', atLeast: 98 }] : [], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'fallback' };
}

const STATS = ['dps', 'ehp'] as const;
const statOf = (e: Eval, s: string): number | undefined => (s === 'dps' ? e.dps : s === 'ehp' ? e.ehp : undefined);

/** min(DPS ratio, EHP ratio) against base, counting only stats whose base is above 0; 1 when there is none. Rounded. */
export function objective(base: Eval, cand: Eval): number {
  let obj = 0;
  let any = false;
  for (const s of STATS) {
    const b = base[s];
    if (b <= 0) continue;
    const r = round9(cand[s] / b);
    if (!any || r < obj) { obj = r; any = true; }
  }
  return any ? obj : 1;
}

/** Every gate met against base. A gate whose base stat is 0 or less is met; an unknown stat name is not. */
export function gatesMet(p: Policy, base: Eval, cand: Eval): boolean {
  for (const g of p.gates) {
    const b = statOf(base, g.stat);
    if (b === undefined) return false;
    if (b <= 0) continue;
    if (round9(statOf(cand, g.stat) as number) < round9(b * g.atLeast / 100)) return false;
  }
  return true;
}

/** Valid under the pilot and every gate met against the policy's baseline. The capacitor is not a gate: see capacitorWarn. */
export function accept(p: Policy, b1: Eval, b2: Eval, cand: Eval): Verdict {
  const base = p.baseline === 'designed' ? b1 : b2;
  const met = gatesMet(p, base, cand);
  return { accepted: cand.valid && met, gatesMet: met, objective: objective(base, cand) };
}

/** The change of cand against base as a signed percentage with one decimal ("−1.6 %", U+2212; "+0.9 %"; "±0.0 %"); null when base is 0 or less. */
export function signedPercent(cand: number, base: number): string | null {
  if (!(base > 0)) return null;
  const x = round9((cand / base - 1) * 100) * 10;
  const pct = (x < 0 ? -Math.round(-x) : Math.round(x)) / 10;       // half away from zero, like the engine
  if (pct > 0) return `+${pct.toFixed(1)} %`;
  if (pct < 0) return `−${(-pct).toFixed(1)} %`;
  return '±0.0 %';
}

/** The capacitor warning rule: the chosen fit's capacitor is clearly worse than the baseline's: stable in the baseline and not in the chosen fit; stable in both and settling more than 1.0 point lower; unstable in both and emptying in more than 5 % less time. */
export function capacitorWarn(b2: Pick<Eval, 'capStable' | 'stablePct' | 'secondsToEmpty'>, chosen: Pick<Eval, 'capStable' | 'stablePct' | 'secondsToEmpty'>): boolean {
  const b2s = b2.secondsToEmpty ?? 0;
  if (b2.capStable && !chosen.capStable) return true;
  if (b2.capStable && chosen.capStable) return round9((b2.stablePct ?? 0) - (chosen.stablePct ?? 0)) > CAP_STABLE_PCT_DROP;
  if (!b2.capStable && !chosen.capStable && b2s > 0) return round9((b2s - (chosen.secondsToEmpty ?? 0)) / b2s) > CAP_SECONDS_DROP;
  return false;
}

/** What the tie order reads of a candidate. `officers`: Officer lines the solver introduces (absent = 0). `hasPrice` false: ranks after any priced result. */
export interface Rank { changed: number; downgrades: number; officers?: number; objective: number; price: number; hasPrice: boolean; typeIds: number[] }

const cmp = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);
const cmp9 = (a: number, b: number): number => cmp(round9(a), round9(b));

/**
 * a ranks strictly before b. Fix (refit): fewest changed lines, fewest Officer lines, fewest downgrades, highest objective, lowest price, type ids in line order.
 * Downgrade and Convert: fewest Officer lines, highest objective, then fewest changed lines, fewest downgrades, lowest price, type ids.
 * A priced result ranks before an unpriced one; two priced results by price.
 */
export function better(kind: Kind, a: Rank, b: Rank): boolean {
  const changed = (): number => cmp(a.changed, b.changed);
  const officers = (): number => cmp(a.officers ?? 0, b.officers ?? 0);
  const downgrades = (): number => cmp(a.downgrades, b.downgrades);
  const obj = (): number => -cmp9(a.objective, b.objective);
  const price = (): number => {
    if (a.hasPrice !== b.hasPrice) return a.hasPrice ? -1 : 1;
    return a.hasPrice ? cmp9(a.price, b.price) : 0;
  };
  const ids = (): number => {
    for (let i = 0; i < a.typeIds.length && i < b.typeIds.length; i++) { const c = cmp(a.typeIds[i], b.typeIds[i]); if (c !== 0) return c; }
    return cmp(a.typeIds.length, b.typeIds.length);
  };
  const steps = kind === 'refit' ? [changed, officers, downgrades, obj, price, ids] : [officers, obj, changed, downgrades, price, ids];
  for (const s of steps) { const c = s(); if (c !== 0) return c < 0; }
  return false;
}
