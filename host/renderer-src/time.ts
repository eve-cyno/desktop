// Relative time for the tiles' `asOf`: "now", "<n> min ago", "<n> h ago", then "<n> d ago". Pure.

/** `asOf` is an ISO time; an unreadable one gives an empty text. A time slightly in the future (clock skew) is "now". */
export function relTime(asOf: string, now: number = Date.now()): string {
  const t = Date.parse(asOf);
  if (Number.isNaN(t)) return '';
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return 'now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}
