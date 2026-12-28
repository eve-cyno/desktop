// ISK as stored: a decimal string of hundredths. A JSON number loses exactness above 2^53, so stored
// money is a string of 1..19 digits, read with BigInt. No sign, no fraction, no exponent, and a leading zero only as "0" itself.

/** A non-negative ISK amount in hundredths, as a decimal string. */
export type IskString = string;

/** The most digits an IskString holds: 10^19 - 1 hundredths, far above any price or plan total. */
export const ISK_DIGITS_MAX = 19;
export const ISK_RE = /^(0|[1-9][0-9]{0,18})$/;
const ISK_LIMIT = 10n ** BigInt(ISK_DIGITS_MAX);

export const isIsk = (v: unknown): v is IskString => typeof v === 'string' && ISK_RE.test(v);

/** Reads an IskString; anything else (a number included) is a RangeError, never a guess. */
export function parseIsk(s: IskString): bigint {
  if (!isIsk(s)) throw new RangeError(`not an ISK decimal string: ${typeof s === 'string' ? JSON.stringify(s) : typeof s}`);
  return BigInt(s);
}

/** Writes an amount in hundredths as an IskString; a negative amount or one of more than 19 digits is a RangeError. */
export function formatIsk(b: bigint): IskString {
  if (typeof b !== 'bigint' || b < 0n || b >= ISK_LIMIT) throw new RangeError(`not an ISK amount: ${String(b)}`);
  return b.toString();
}
