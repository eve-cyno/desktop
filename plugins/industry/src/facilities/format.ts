// The Facilities board's cells, exactly: a bonus as a percent with one decimal ("−5.2%"), the job-cost cell from the Catalog, and the warning
// messages. All arithmetic is bigint: an int64 above 2^53 reaches the string unchanged, never through a Number.
// One rounding rule: half away from zero, to one decimal.
import { big } from './model.js';
import type { Catalog, Int, TermsBlock, TermsRow, TermsWarning } from './model.js';

const MINUS = '−'; // the board writes −1.0%, with U+2212

/** round(num / den) half away from zero; den > 0. */
export function divRoundHalfAway(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new RangeError('industry: the divisor must be positive');
  const neg = num < 0n;
  const abs = neg ? -num : num;
  let q = abs / den;
  if ((abs % den) * 2n >= den) q += 1n;
  return neg ? -q : q;
}

/** A tenth of a percent count, as the board writes it: "−5.2%", "0.0%", "12.5%". Zero after rounding has no sign. */
export function tenthsToString(tenths: bigint): string {
  const neg = tenths < 0n;
  const abs = neg ? -tenths : tenths;
  return `${neg ? MINUS : ''}${abs / 10n}.${abs % 10n}%`;
}

/** The bonus of `factor = numerator / denominator` over 1, in percent with one decimal: (factor - 1) * 100 rounded to a tenth. */
export function ratioBonus(numerator: bigint, denominator: bigint): string {
  return tenthsToString(divRoundHalfAway((numerator - denominator) * 1000n, denominator));
}

/**
 * The bonus cell of a material or time block: structureE4 / 1e4 times every entry of rigFactorsE10 / 1e10, minus 1. securityE4 is not a factor:
 * the rig factors already carry the security multiplier (an engine rig factor is 1e10 plus the bonus times that multiplier).
 */
export function bonus(block: Pick<TermsBlock, 'structureE4' | 'rigFactorsE10'>): string {
  let num = big(block.structureE4);
  let den = 10_000n;
  for (const f of block.rigFactorsE10) { num *= big(f); den *= 10_000_000_000n; }
  return ratioBonus(num, den);
}

/** The Material and Time cells of a row; a row that cannot be built shows an em dash, as the board does. */
export function bonusCells(row: Pick<TermsRow, 'material' | 'time' | 'canBuild'>): { material: string; time: string } {
  return row.canBuild ? { material: bonus(row.material), time: bonus(row.time) } : { material: '—', time: '—' };
}

/** The Job cost cell: the structure's costE4 from the Catalog (0 means the structure has no cost bonus, as for the Tatara). */
export function costCell(catalog: Pick<Catalog, 'structures'>, structureTypeId: number, canBuild = true): string {
  if (!canBuild) return '—';
  const s = catalog.structures.find((x) => x.typeId === structureTypeId);
  if (!s) return '—';
  const c: Int = s.costE4;
  return big(c) === 0n ? tenthsToString(0n) : ratioBonus(big(c), 10_000n);
}

/**
 * The ME and TE chips of a profile in the list: the structure's own material and time bonus from the Catalog, with no rigs or skills.
 * A zero in the Catalog means no bonus; a reactor structure's time bonus is its reactionTimeE4.
 */
export function structureBonuses(catalog: Pick<Catalog, 'structures'>, structureTypeId: number | undefined): { me: string; te: string } | null {
  const s = catalog.structures.find((x) => x.typeId === structureTypeId);
  if (!s) return null;
  const cell = (e4: Int): string => (big(e4) === 0n ? tenthsToString(0n) : ratioBonus(big(e4), 10_000n));
  return { me: cell(s.materialE4), te: cell(big(s.timeE4) !== 0n ? s.timeE4 : s.reactionTimeE4) };
}

/** A tax or index count (E4 of a fraction: 100 is 1%) as the percent the user types and reads: "1.0%", "0.25%". */
export function e4ToPercent(e4: number): string {
  const whole = Math.floor(e4 / 100), cents = e4 % 100;
  const frac = cents === 0 ? '0' : String(cents).padStart(2, '0').replace(/0$/, '');
  return `${whole}.${frac}%`;
}
/** The reverse: "1.5", "1.5%", "0.25 %" to 150 and 25; an empty text or a dash to undefined; anything else, or above 100%, to 'invalid'. */
export function percentToE4(text: string): number | undefined | 'invalid' {
  const t = text.trim();
  if (t === '' || t === '—') return undefined;
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%?$/.exec(t);
  if (!m) return 'invalid';
  const v = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  return v > 10_000 ? 'invalid' : v;
}

export type WarningNote = { code: string; kind: 'bad' | 'warn'; hook: string; title: string; text: string };

const SUPERCAP_TITLE = 'No facility can build the hull';
const SUPERCAP_TEXT = 'A titan or supercarrier needs a Sotiyo with Standup Supercapital Shipyard I (35877), in a system with the Supercapital Construction Facilities upgrade (81623).';
// The board's title starts with the code (rig_overlap:); a player reads it without.
const OVERLAP_TITLE = 'Two rigs apply to the same product group';
// Copy divergence from the board: the board says the engine adds the rigs; the engine default is multiply.
const OVERLAP_TEXT = 'Industry combines the bonuses (multiply by default), shows this warning and still plans. Strongest-wins is a setting. Not verified in game yet: check one job in the client before you rely on the combined bonus.';
const SOV_TEXT = 'Confirm that Supercapital Construction Facilities is active in the system. Until you confirm it, Industry still computes the plan and shows a warning on titan and supercarrier jobs.';
const CANNOT = 'Cannot build';
const GENERIC_TITLE = 'A check on this facility needs a look';

/** Every engine warning code this screen decides on purpose (a code outside this set takes the fallback in warningNote). */
export const HANDLED_CODES: ReadonlySet<string> = new Set([
  'supercap_requires_sotiyo', 'rig_overlap', 'sov_upgrade_unconfirmed', 'service_missing', 'capital_requires_35881', 'reaction_highsec',
  'rule_unverified', 'rig_filter_excludes', 'time_skills_unset',
]);
/** Codes the Facilities screen does not show on a row: it sends no skills, so time_skills_unset would sit on every manufacturing row. */
const NOT_SHOWN: ReadonlySet<string> = new Set(['time_skills_unset']);

/** The chip title of service_missing: the board names the missing service by activity ("no reactor service", "no manufacturing service"). */
function serviceTitle(detail: string): string {
  if (/reactor|reaction/i.test(detail)) return `${CANNOT}: no reactor service`;
  if (/manufactur/i.test(detail)) return `${CANNOT}: no manufacturing service`;
  return CANNOT;
}

/**
 * The board's message for one engine warning. `hook` is the board's data-t: rule-supercap and rule-rig-overlap are its message boxes,
 * result-can, result-warn and result-unverified its chips; kind is the chip's data-k/data-s (bad or warn, the only two the board has).
 * A code the board has no text for gets a generic title (never the code) and keeps the engine's detail.
 */
export function warningNote(w: TermsWarning): WarningNote {
  const detail = w.detail ?? '';
  const chip = (kind: 'bad' | 'warn', hook: string, title: string): WarningNote => ({ code: w.code, kind, hook, title, text: detail });
  switch (w.code) {
    case 'supercap_requires_sotiyo': return { code: w.code, kind: 'bad', hook: 'rule-supercap', title: SUPERCAP_TITLE, text: SUPERCAP_TEXT };
    case 'rig_overlap': return { code: w.code, kind: 'warn', hook: 'rule-rig-overlap', title: OVERLAP_TITLE, text: OVERLAP_TEXT };
    case 'sov_upgrade_unconfirmed': return { code: w.code, kind: 'warn', hook: 'result-warn', title: 'Sovereignty upgrade not confirmed', text: SOV_TEXT };
    case 'service_missing': return chip('bad', 'result-can', serviceTitle(detail));
    case 'capital_requires_35881':
    case 'reaction_highsec': return chip('bad', 'result-can', CANNOT);
    case 'rule_unverified': return chip('warn', 'result-unverified', 'Not yet confirmed in game');
    case 'rig_filter_excludes': return chip('warn', 'result-warn', 'No installed rig covers this product');
    case 'time_skills_unset': return chip('warn', 'result-warn', 'Some skill levels are not set');
    default: return chip(w.severity === 'blocking' ? 'bad' : 'warn', 'result-warn', GENERIC_TITLE);
  }
}

/**
 * The notes of a row, blocking first (the order the engine sorts them in is kept inside each class). A row note is a chip: the supercap
 * rule is the profile's message box elsewhere, here it is the board's "Cannot build: needs a Sotiyo" chip.
 */
export function rowNotes(row: Pick<TermsRow, 'warnings'>): WarningNote[] {
  const rank = (w: TermsWarning): number => (w.severity === 'blocking' ? 0 : w.severity === 'warn' ? 1 : 2);
  return row.warnings.filter((w) => !NOT_SHOWN.has(w.code)).map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i)
    .map((x) => (x.w.code === 'supercap_requires_sotiyo'
      ? { code: x.w.code, kind: 'bad' as const, hook: 'result-can', title: `${CANNOT}: needs a Sotiyo`, text: x.w.detail ?? '' }
      : warningNote(x.w)));
}

/** A blocking warning stops the build; sov_upgrade_unconfirmed and the other warn and info codes never do. */
export const blocks = (w: TermsWarning): boolean => w.severity === 'blocking';

/** What a failed write says when its cause says nothing to a player. */
export const STORE_FAILED = 'EVE-Cyno could not store the change. Try again. If it stays, restart EVE-Cyno.';
/** A store or share failure in a player's words, with no id: a validation problem names the part of the profile, a known rig failure its sentence. */
export function storeMessageText(e: unknown): string {
  if (!(e instanceof Error)) return STORE_FAILED;
  const code = (e as { code?: unknown }).code;
  if (code === 'store_full') return 'Storage is full.';
  if (code === 'invalid') {
    const path = (e as { problems?: { path?: unknown }[] }).problems?.[0]?.path;
    const field = typeof path === 'string' ? /^\$\.(\w+)/.exec(path)?.[1] : undefined;
    const what = field === undefined ? undefined : PROFILE_PART[field];
    return what === undefined ? 'This profile cannot be saved: a value in it is not valid. Check it and try again.' : `This profile cannot be saved: ${what} is not valid. Change it and try again.`;
  }
  const m = e.message;
  if (/\brig \d+ is not a rig/.test(m)) return 'A rig in this profile is not one Industry knows. Choose another rig.';
  if (/\brig \d+ is size/.test(m)) return 'A rig in this profile does not fit its structure.';
  if (m === '' || /\d{3,}|[0-9a-f]{8}-[0-9a-f]{4}/i.test(m)) return STORE_FAILED;
  return m;
}
const PROFILE_PART: Record<string, string> = {
  label: 'the name', rigTypeIds: 'a rig', structureTypeId: 'the structure type', stationId: 'the station', systemId: 'the system', security: 'the security',
  services: 'a service', taxE4: 'a tax', activityTaxE4: 'a tax', costIndexE4: 'a cost index',
};
