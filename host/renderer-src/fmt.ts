// Text forms shared by the Marketplace and Settings > Updates: sizes in MB, dates, "<n> minutes ago", and the reasons an install or an update failed.
import type { MarketInstallError } from '../shared/hostui';

// "Install failed: <reason>". The errors without a failure box are the Marketplace page itself (busy, built_in, revoked;
// not_allowed: the page draws the index state again; not_found: the list). Settings > Updates draws a failed row from the same table.
// `other`: the host rejected the call itself (bad_params, internal, ...) rather than reporting an install that ended: it says nothing of the connection.
export const FAILED: Partial<Record<MarketInstallError | 'other', string>> = {
  hash_mismatch: 'the download does not match the signed list.', listing_mismatch: 'the plugin is not the one the list describes.',
  archive: 'the archive is not safe to unpack.', incompatible_api: 'it needs a newer EVE-Cyno.', reserved_name: "its name or author reads like EVE-Cyno's own.",
  disk: 'not enough disk space, or the folder cannot be written.', offline: 'the download did not finish; check your connection.',
  unavailable: 'the download did not finish; check your connection.', too_large: 'the download is too large.', theme_full: 'there is no room for another theme.', other: 'something went wrong.',
};

const MB = 1_048_576;
/** Bytes as megabytes with one decimal ("1.2"). */
export const mb = (n: number): string => (n / MB).toFixed(1);
/** Bytes as whole megabytes ("34"): the app's download line. */
export const mbWhole = (n: number): string => String(Math.round(n / MB));
// `thousands` is shared with the main process (shared/numfmt.ts): "1,024", the plugins' form (the Privacy page's `3 MB of 1,024 MB`).
export { thousands } from './numfmt.gen.js';
/** A time as its UTC date, "2026-10-20". */
export const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** `day(ms)`, or null for a time that is not a date (NaN, out of range): the sentence is worded without it, never with a hole. */
export const dayOr = (ms: number): string | null => (Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? day(ms) : null);
/** "a moment ago", "<n> minute(s) ago", then hours, then days. */
export function ago(ms: number, now: number = Date.now()): string {
  const min = Math.max(0, Math.floor((now - ms) / 60_000));
  const unit = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'} ago`;
  if (min < 1) return 'a moment ago';
  if (min < 60) return unit(min, 'minute');
  if (min < 1440) return unit(Math.floor(min / 60), 'hour');
  return unit(Math.floor(min / 1440), 'day');
}
