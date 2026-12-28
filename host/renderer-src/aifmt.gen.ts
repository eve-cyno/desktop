// GENERATED from host/shared/aifmt.ts by scripts/sync-shared.mjs: do not edit.
// How Settings > AI writes token counts and reset days (board desktop-host-settings-ai, "Copy, caps, usage"), pure and shared:
// the host writes them into the 80 % notice, the Settings page into the cap lines. Edit this file, never a copy (scripts/sync-shared.mjs).

/** Tokens as the board writes them: under 1,000 as is; 1,000 to 999,999 as whole k, rounded down; 1,000,000 and up as millions with two decimals, none when whole. */
export function fmtTokens(n: number): string {
  const t = Math.max(0, Math.floor(n));
  if (t < 1000) return String(t);
  if (t < 1_000_000) return `${Math.floor(t / 1000)} k`;
  const h = Math.floor(t / 10_000); // hundredths of a million, rounded down
  return h % 100 === 0 ? `${h / 100} M` : `${Math.floor(h / 100)}.${String(h % 100).padStart(2, '0')} M`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `2026-11-01` as "1 Nov" (day, three-letter English month); anything else as it came. */
export function fmtDay(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : ymd;
}

/** `2026-10-30` as "30 Oct 2026" (the "As of" tag of the prices); anything else as it came. */
export function fmtDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${fmtDay(ymd)} ${m[1]}` : ymd;
}
