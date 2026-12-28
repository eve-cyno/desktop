// Save to game form and outcome logic. Pure: no host call, no DOM. The SG codes name the texts of the save dialog; this module only picks the code.

export type SgCode = 'SG-1' | 'SG-2' | 'SG-3' | 'SG-4' | 'SG-5' | 'SG-6' | 'SG-7' | 'SG-8' | 'SG-9' | 'SG-10' | 'SG-11' | 'SG-12' | 'SG-13' | 'SG-14' | 'SG-15' | 'SG-16';

/** Limits count code points, not UTF-16 units. */
export const NAME_MAX = 50;
export const DESCRIPTION_MAX = 500;

const cpLen = (s: string): number => [...s].length;

// The host refuses a name that is blank after cleanShown (host/src/hostapi/esiwrite.ts: HIDDEN, then BLANK). Fit cannot import host code, so both sets are mirrored here:
// HIDDEN = bidi controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) and the C0 and C1 controls with DEL; BLANK = the white space the host's BLANK allows.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// The host also clips invisible marks (clipInvisible: format characters and default-ignorable code points; its emoji exceptions only keep a mark next to a visible character), so a name of
// only such marks is blank there: mirrored here so Save is off for it.
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const BLANK = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;
/** True when the name is blank after the host strips its hidden characters (empty, white space, or only invisible characters). */
export const isBlank = (s: string): boolean => BLANK.test(s.replace(HIDDEN, '').replace(INVISIBLE, ''));

/** The "{n}/50" figure of the name field: code points after the characters the host strips, the count saveForm checks. */
export const nameCount = (s: string): number => cpLen(s.replace(HIDDEN, ''));
/** The "{n}/500" figure of the description field: code points, the count saveForm checks. */
export const descriptionCount = (s: string): number => cpLen(s);

export type SaveMode = 'add' | { replace: { fittingId: number; name: string } };

export interface SaveFormInput {
  name: string; description: string;
  dropped: readonly { typeId: number; reason: string }[];
  fitsCharacter: boolean; writeAllowed: boolean; reauthNeeded: boolean; mode: SaveMode;
}

/**
 * The notes the form shows, in code order. SG-2 (name over 50 code points), SG-3 (description too long), SG-6 (sign-in lacks the scope) and SG-7 (write not allowed) disable Save; SG-4 (items left out) and SG-5 only inform. A blank name (empty, white
 * space, or only characters the host strips) disables Save too; the view shows its own note under the fields (fm.sg.1.noteName), not an SG code.
 * For a replace, `writeAllowed` must cover the read of the fittings scope as well as the write scope: the host answers not_permitted without both and Fit would show SG-8 on every retry.
 */
export function saveForm(input: SaveFormInput): { notes: SgCode[]; canSave: boolean } {
  const notes: SgCode[] = [];
  const n = nameCount(input.name); // the host counts after it strips the hidden characters
  if (n > NAME_MAX) notes.push('SG-2');
  if (descriptionCount(input.description) > DESCRIPTION_MAX) notes.push('SG-3');
  if (input.dropped.length > 0) notes.push('SG-4');
  if (!input.fitsCharacter) notes.push('SG-5');
  if (input.reauthNeeded) notes.push('SG-6');
  if (!input.writeAllowed) notes.push('SG-7');
  return { notes, canSave: !isBlank(input.name) && !notes.some((c) => c === 'SG-2' || c === 'SG-3' || c === 'SG-6' || c === 'SG-7') };
}

/** After a refused scope the hold is the picked character; it clears when the picker moves to another character. */
export function reauthAfter(prev: { characterId: number } | null, outcome: SgCode | null, pickedCharacterId: number): { characterId: number } | null {
  if (outcome === 'SG-6') return { characterId: pickedCharacterId };
  if (prev !== null && prev.characterId !== pickedCharacterId) return null;
  return prev;
}

export type SaveOutcome =
  | { status: 'saved'; fittingId: number; old?: 'deleted' | 'not_deleted' | 'unknown' }
  | { status: 'cancelled' } | { status: 'needs_reauth' } | { status: 'refused'; message: string } | { status: 'unknown' };
export type DeleteOutcome =
  | { status: 'deleted' } | { status: 'cancelled' } | { status: 'needs_reauth' } | { status: 'refused'; message: string } | { status: 'unknown' };
export type HostError = { error: 'not_permitted' | 'rate_limited' | 'unavailable' | 'timeout' | 'not_found' | 'bad_params' };

/** Fit reads the character's fittings again after a write that changed, or may have changed, the game's list. */
export function needsReread(r: SaveOutcome | DeleteOutcome): boolean {
  return r.status === 'saved' || r.status === 'deleted' || r.status === 'unknown';
}

/**
 * The SG code of a result, or null (deleted: the row goes after the re-read; cancelled: the dialog stays open).
 * `unknown` means the request was sent and the outcome is not known: SG-16 (outcome unknown), never SG-15 (SG-15 is for errors before the send).
 */
export function outcomeCode(r: SaveOutcome | DeleteOutcome | HostError, mode: 'add' | 'replace' | 'delete'): SgCode | null {
  if ('error' in r) {
    switch (r.error) {
      case 'not_permitted': return 'SG-8';
      case 'rate_limited': case 'unavailable': case 'timeout': return 'SG-15';
      case 'not_found': case 'bad_params': return 'SG-13';
      default: return 'SG-15'; // any other code (internal, too_large, service_conflict, an unknown string): an error before the outcome is known
    }
  }
  const s = r as SaveOutcome | DeleteOutcome;
  switch (s.status) {
    case 'saved':
      // Fail safe: `old` decides on its own, whatever the mode; a replace without `old` is not known to have gone right (SG-16, unknown, not SG-10, saved).
      if (s.old === 'deleted') return 'SG-11';
      if (s.old === 'not_deleted') return 'SG-12';
      if (s.old === 'unknown') return 'SG-16';
      return mode === 'replace' ? 'SG-16' : 'SG-10';
    case 'deleted': return null;
    case 'cancelled': return null;
    case 'unknown': return 'SG-16';
    case 'needs_reauth': return 'SG-6';
    case 'refused': return /limit|maximum|too many/i.test(s.message) ? 'SG-14' : 'SG-13';
  }
}
