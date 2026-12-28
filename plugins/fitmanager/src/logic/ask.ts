// Ask logic. Pure: the context of an ask, its caps, the characters not shared yet, "Ask without them", the wire
// params (session refs only) and the map from an `askUpdate` to a field state. State CODES only: the texts come with the view. Nothing here reads a host, a store
// or a clock, and nothing here holds a character name: a pilot is a character id inside the page, a session ref on the wire.
import { MANY_REFS } from '../service/pack.js';
import type { AskUpdate } from '../service/types.js';
import type { SourceChoice } from './skillsource.js';
import { t } from './strings.js';

export const ASK_TEXT_MAX = 2000;                    // longer text is "too long"
export const ASK_FITS_MAX = 2000;                    // more fits are "too many"

/** A library fit the ask may name: its row id and, for an in-game fit, the character it belongs to (null for every other fit). Page memory; the id never leaves the page. */
export interface AskFitRef { id: string; owner: number | null }
/** What the window has selected: checked fit rows, the open fit. */
export interface AskSelection { checked: readonly AskFitRef[]; open: AskFitRef | null }

/** The character an in-game fit belongs to, read from its row id (`esi/<characterId>/<fittingId>`, adapters/esi.ts); null for every other fit. Page memory: the id never leaves the page. */
export function ownerOfRowId(id: string): number | null { const m = /^esi\/(\d+)\/[^/]+$/.exec(id); return m === null ? null : Number(m[1]); }
/** "A", "A and B", "A, B and C" (the names in the share question and in status lines; the word is `fm.list.and`). */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return t('fm.list.and', { head: names.slice(0, -1).join(', '), last: names[names.length - 1]! });
}

export type AskPilot = { kind: 'allV' } | { kind: 'allZero' } | { kind: 'character'; characterId: number };

/** Where the fits come from, in the order of 18.13: checked rows, else the open fit. */
export type AskSource = 'checked' | 'open' | 'none';
export interface AskContext {
  source: AskSource;
  /** The fits the ask is about. */
  fits: AskFitRef[];
  count: number;
  pilot: AskPilot;
}

/**
 * The pilot is the Fly as choice, else the Skills choice. What if has no character behind it: it asks as All skills V (levels are never sent).
 */
export function pilotOf(flyAs: SourceChoice | null, skills: SourceChoice): AskPilot {
  const c = flyAs ?? skills;
  if (c.kind === 'character') return { kind: 'character', characterId: c.characterId };
  return c.kind === 'allZero' ? { kind: 'allZero' } : { kind: 'allV' };
}

const dedupe = (fits: readonly AskFitRef[]): AskFitRef[] => { const seen = new Set<string>(); return fits.filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true))); };

export function askContext(sel: AskSelection, flyAs: SourceChoice | null, skills: SourceChoice): AskContext {
  const pilot = pilotOf(flyAs, skills);
  if (sel.checked.length > 0) { const fits = dedupe(sel.checked); return { source: 'checked', fits, count: fits.length, pilot }; }
  if (sel.open !== null) return { source: 'open', fits: [sel.open], count: 1, pilot };
  return { source: 'none', fits: [], count: 0, pilot };
}

/** Why Ask is disabled for the current context and text (no selection, too many fits, text too long), or null. */
export type AskBlock = 'no_selection' | 'too_many' | 'too_long' | 'empty_text';
export function askBlock(ctx: AskContext, text: string): AskBlock | null {
  if (ctx.count === 0) return 'no_selection';
  if (ctx.count > ASK_FITS_MAX) return 'too_many';
  if (Array.from(text).length > ASK_TEXT_MAX) return 'too_long';
  if (text.trim() === '') return 'empty_text';
  return null;
}

/** The share question: the characters the ask needs and the user has not shared this session: the pilot, and the owners of the selected in-game fits. Ids in page memory, ascending. */
export function unsharedCharacters(ctx: AskContext, isShared: (characterId: number) => boolean): number[] {
  const need = new Set<number>();
  if (ctx.pilot.kind === 'character') need.add(ctx.pilot.characterId);
  for (const f of ctx.fits) if (f.owner !== null) need.add(f.owner);
  return [...need].filter((id) => !isShared(id)).sort((a, b) => a - b);
}

/**
 * "Ask without them": the pilot becomes All skills V when it is one of those characters, and the in-game fits of those characters leave the context..
 */
export function withoutThem(ctx: AskContext, unshared: readonly number[]): AskContext {
  const out = new Set(unshared);
  const pilot: AskPilot = ctx.pilot.kind === 'character' && out.has(ctx.pilot.characterId) ? { kind: 'allV' } : ctx.pilot;
  const fits = ctx.fits.filter((f) => f.owner === null || !out.has(f.owner));
  const source: AskSource = fits.length === 0 ? 'none' : ctx.source;
  return { source, fits, count: fits.length, pilot };
}

/** The session-ref functions the wire params need (SessionRefs has them). */
export interface AskRefs { fitRef(id: string): string; charRef(id: number): string; selectionRef(fits: readonly AskFitRef[]): string }
export type AskStartParams = {
  text: string;
  fits: { refs: string[] };
  pilot: { kind: 'allV' } | { kind: 'allZero' } | { kind: 'character'; ref: string };
};
/**
 * The params of `askStart`: the user's text and session tokens. Never a library id, a character id, a name or a level. Over MANY_REFS fits (50, the most one
 * fit_evaluate_many call reads) the fits go as ONE new selection ref `s_…` instead of one ref per fit, so the model never copies more than a page of refs;
 * 50 fits or fewer go as today.
 */
export function askStartParams(ctx: AskContext, text: string, refs: AskRefs): AskStartParams {
  const fits = { refs: ctx.fits.length > MANY_REFS ? [refs.selectionRef(ctx.fits)] : ctx.fits.map((f) => refs.fitRef(f.id)) };
  const pilot = ctx.pilot.kind === 'character' ? { kind: 'character' as const, ref: refs.charRef(ctx.pilot.characterId) } : { kind: ctx.pilot.kind };
  return { text, fits, pilot };
}
/** The selection ref the params carry (an ask over 50 fits), or null: the Fit window binds it to the ask, or drops it when askStart fails. */
export function selectionRefOf(p: AskStartParams): string | null {
  const r = p.fits.refs;
  return r.length === 1 && r[0]!.startsWith('s_') ? r[0]! : null;
}

// ------------------------------------------------------------------------------------------------------------------------------------------------ the AQ states

/** `hidden` (nothing drawn), `field`, `noSelection`, `unshared`, `running`, `question`, `job`, `failed`, `done`,
 *  `cancelled`, `tooMany`, `tooLong`, `stopped`. */
export type AqState = 'hidden' | 'field' | 'noSelection' | 'unshared' | 'running' | 'question' | 'job' | 'failed' | 'done' | 'cancelled' | 'tooMany' | 'tooLong' | 'stopped';

/** What `askInfo` and the listing together say about the field. `unknown`: not asked yet (nothing is drawn). */
export type Availability = 'unknown' | 'hidden' | 'ready';

/** The field when no ask runs: `hidden` hides it, `noSelection`, `tooMany` and `tooLong` are the context's and the text's. An empty text only disables the button. */
export function fieldState(availability: Availability, block: AskBlock | null): AqState {
  if (availability === 'unknown' || availability === 'hidden') return 'hidden';
  return block === 'no_selection' ? 'noSelection' : block === 'too_many' ? 'tooMany' : block === 'too_long' ? 'tooLong' : 'field';
}

export const isActive = (s: AqState): boolean => s === 'running' || s === 'question' || s === 'job';

/**
 * The reasons AI Chat reports for `failed` that have a text of their own. `cap_reached` is the failed state's monthly-limit line, `busy` its other-request line, `cancelled` is the
 * answer to our own Cancel (cancelled, not a failure). Everything else is quoted untrusted text.
 */
export type FailKind = 'cap_reached' | 'busy' | 'cancelled' | 'other';
export function failKind(reason: string | undefined): FailKind {
  const r = (reason ?? '').trim().toLowerCase();
  return r === 'cap_reached' ? 'cap_reached' : r === 'busy' ? 'busy' : r === 'cancelled' ? 'cancelled' : 'other';
}

/**
 * The line a failed ask shows for a reason: a code is never shown. `cancelled` is "The request was stopped.", any other code (snake_case) "The request failed.", and a
 * sentence from AI Chat ends with exactly one period. `cap_reached` and `busy` have lines of their own in the view and are not routed here.
 */
export function reasonLine(reason: string | undefined): string {
  const r = (reason ?? '').trim();
  if (r.toLowerCase() === 'cancelled') return t('fm.aq.8.stopped');
  if (r === '' || /^[a-z][a-z0-9_]*$/.test(r)) return t('fm.aq.8.failed');
  return r.replace(/\.+$/, '') + '.';
}

/** One ask as a view needs it: the AQ state and the quoted fields that state shows. */
export interface AskView {
  askId: string;
  state: Extract<AqState, 'running' | 'question' | 'job' | 'failed' | 'done' | 'cancelled' | 'stopped'>;
  step?: string; question?: string; answer?: string; reason?: string; failKind?: FailKind; jobId?: string;
}

/** The map from `askUpdate` state to field state. `cancelledHere`: the user pressed Cancel; the forced `failed` of AI Chat that follows must not turn `cancelled` into `failed`. */
export function aqOfUpdate(u: AskUpdate, o: { cancelledHere: boolean } = { cancelledHere: false }): AskView {
  const base = { askId: u.askId, ...(u.jobId === undefined ? {} : { jobId: u.jobId }) };
  if (o.cancelledHere) return { ...base, state: 'cancelled' };
  switch (u.state) {
    case 'running': return { ...base, state: u.jobId === undefined ? 'running' : 'job', ...(u.step === undefined ? {} : { step: u.step }) };
    case 'question': return { ...base, state: 'question', ...(u.question === undefined ? {} : { question: u.question }) };
    case 'done': return { ...base, state: 'done', ...(u.answer === undefined ? {} : { answer: u.answer }) };
    case 'failed': {
      const kind = failKind(u.reason);
      if (kind === 'cancelled') return { ...base, state: 'cancelled' };
      return { ...base, state: 'failed', failKind: kind, ...(u.reason === undefined ? {} : { reason: u.reason }) };
    }
  }
}
