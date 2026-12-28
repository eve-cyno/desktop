// GENERATED from host/shared/turnsfield.ts by scripts/sync-shared.mjs: do not edit.
// The "Turns per ask" field of Settings > AI: what a typed text means and when the field sends it. Pure, no imports, no DOM: the page wires the
// events and draws what `view` says. Copied into src/ and renderer-src/ by scripts/sync-shared.mjs; edit this file, never a copy.
export const TURNS_FIELD_MIN = 1;
export const TURNS_FIELD_MAX = 30;
export const TURNS_FIELD_DEFAULT = 12;
/** A turns value the host row may carry: a whole number from 1 to 30 (the number itself, not text). */
export const isTurnsValue = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= TURNS_FIELD_MIN && v <= TURNS_FIELD_MAX;
/** The number a typed text stands for, or null when it is none: only digits, with spaces or tabs around them allowed; a comma (1,5 is the Polish 1.5), a dot, a sign, an exponent, a space inside, 0, 31 and an empty field are null. */
export function parseTurnsInput(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d{1,4}$/.test(s)) return null;
  const n = Number(s);
  return isTurnsValue(n) ? n : null;
}
/** ArrowUp (+1) or ArrowDown (-1) on a typed text: the valid number it stands for (or `fallback`, the stored number, when it is none) moved by `delta`, clamped to 1..30. Edits the text only. */
export function stepTurns(raw: string, delta: 1 | -1, fallback: number): number {
  const n = parseTurnsInput(raw) ?? fallback;
  return Math.min(TURNS_FIELD_MAX, Math.max(TURNS_FIELD_MIN, n + delta));
}
export type TurnsView = { value: string; refused: boolean };
export type TurnsField = { enter(raw: string): void; blur(raw: string): void; escape(): void; step(raw: string, delta: 1 | -1): void };
/**
 * The behaviour of one field whose stored number is `stored`. Enter, or leaving the field, with a valid number other than the stored one sends it once (`send`); anything
 * else is refused (`view` with refused true, nothing sent, the field stays editable). A text that stands for the stored number sends nothing and puts the stored number
 * back (clearing a refusal). Escape puts the stored number back and clears a refusal; the field stays live. A number that was sent counts as the
 * stored one from then on: Enter followed by the blur sends once, and another number typed before the host has answered is sent too. An arrow step writes the stepped valid number (stepTurns, from the stored number when the
 * text is none) and clears a refusal like any other valid text; it never sends.
 */
export function turnsField(stored: number, io: { send(n: number): void; view(v: TurnsView): void }): TurnsField {
  let last = stored; // the number the player set last
  let fresh = false; // nothing was drawn since the send: the blur that follows the Enter must not draw over the page's own answer line
  const show = (v: TurnsView): void => { fresh = false; io.view(v); };
  const back = (): void => { show({ value: String(last), refused: false }); };
  const settle = (raw: string): void => {
    const n = parseTurnsInput(raw);
    if (n === null) { show({ value: raw, refused: true }); return; }
    if (n === last) { if (!fresh) back(); return; }
    last = n;
    fresh = true;
    io.send(n);
  };
  const step = (raw: string, delta: 1 | -1): void => { show({ value: String(stepTurns(raw, delta, last)), refused: false }); };
  return { enter: settle, blur: settle, escape: back, step };
}
