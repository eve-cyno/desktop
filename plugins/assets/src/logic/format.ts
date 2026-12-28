// The display formats (pure, no DOM, no host): ISK, quantities, volume, plurals, ages and times in both bases (UTC and local).
// The Worker and the views call the same functions, so a cell and a status line never disagree.
import { S06 } from '../strings.js';

export type TimeBasis = 'local' | 'utc';
export type TimeOpts = { basis: TimeBasis; now: number; timeZone: string };

/** A missing value: the board's en dash, the same as every other empty cell. */
const DASH = S06.cell.none;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nfVol = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
/** Up to two decimals: a unit price below 1,000 ISK and a volume below 100 m³. */
const nfUnit = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** The first `max` UTF-16 units of `s`; a cut never splits a surrogate pair (the protocol limits a text to 4096 units and refuses the message above it). */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Whole number with commas. */
export function fmtInt(n: number): string { return Number.isFinite(n) ? nf0.format(n) : DASH; }

/** Compact ISK: `43.8 T`, `412.3 B`, `9.8 M`, `125.4 k`, whole numbers below 1,000. A missing value (NaN) is a dash, never 0. */
export function fmtIsk(n: number): string {
  if (!Number.isFinite(n)) return DASH;
  const a = Math.abs(n), sign = n < 0 ? '-' : '';
  if (a < 999.5) return sign + nf0.format(a);
  // T is the top unit (43.8 T); a value that rounds to 1000.0 of a unit moves up to the next one.
  const units: [number, string][] = [[1e3, 'k'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']];
  let i = a >= 1e12 ? 3 : a >= 1e9 ? 2 : a >= 1e6 ? 1 : 0;
  if (i < 3 && Math.round((a / units[i]![0]) * 10) / 10 >= 1000) i++;
  const [size, mark] = units[i]!;
  return `${sign}${nf1.format(Math.round((a / size) * 10) / 10)} ${mark}`;
}

/** The tooltip figure: `412,312,445,120 ISK`. */
export function fmtIskFull(n: number): string { return Number.isFinite(n) ? `${nf0.format(n)} ISK` : DASH; }

/** A unit price (the reprocess panel's Unit price column): below 1,000 ISK up to two decimals, trailing zeros dropped (`4.08`, `15.9`, `98`); from 1,000 the compact figure (`fmtIsk`). A missing value is a dash. */
export function fmtUnitIsk(n: number): string {
  if (!Number.isFinite(n)) return DASH;
  return Math.round(Math.abs(n) * 100) / 100 < 1000 ? nfUnit.format(n) : fmtIsk(n);
}

/** The tooltip of a unit price: `4.08 ISK` below 1,000 ISK (the same figure), the full figure from there (`fmtIskFull`). */
export function fmtUnitIskFull(n: number): string {
  if (!Number.isFinite(n)) return DASH;
  return Math.round(Math.abs(n) * 100) / 100 < 1000 ? `${nfUnit.format(n)} ISK` : fmtIskFull(n);
}

/** `12,400 m³`; under 100 m³ two decimals as the board shows them (`0.01 m³`, `58.77 m³`), trailing zeros dropped. */
export function fmtVolume(n: number): string { return Number.isFinite(n) ? `${(Math.abs(n) < 100 ? nfUnit : nfVol).format(n)} m³` : DASH; }

/** `1 item`, `2 items`; pass `plur` for an irregular plural. */
export function plural(n: number, sing: string, plur = `${sing}s`): string { return `${fmtInt(n)} ${n === 1 ? sing : plur}`; }

type Parts = { y: number; mo: number; d: number; h: number; mi: number };
const dtf = new Map<string, Intl.DateTimeFormat>();
function parts(ms: number, timeZone: string): Parts {
  let f = dtf.get(timeZone);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); dtf.set(timeZone, f); }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(ms)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return { y: o.year!, mo: o.month!, d: o.day!, h: o.hour! % 24, mi: o.minute! };
}
const zone = (basis: TimeBasis, timeZone: string): string => (basis === 'utc' ? 'UTC' : timeZone);
const p2 = (n: number): string => String(n).padStart(2, '0');

/** `14:20` today, `2 Nov 14:20` this year, `2 Nov 2025` before; "today" and "this year" are calendar days in the basis. 24-hour clock. */
export function fmtTime(ms: number, o: TimeOpts): string {
  const z = zone(o.basis, o.timeZone);
  const t = parts(ms, z), n = parts(o.now, z);
  const hm = `${p2(t.h)}:${p2(t.mi)}`;
  if (t.y === n.y && t.mo === n.mo && t.d === n.d) return hm;
  if (t.y === n.y) return `${t.d} ${MONTHS[t.mo - 1]} ${hm}`;
  return `${t.d} ${MONTHS[t.mo - 1]} ${t.y}`;
}

/** `just now`, `12 min`, `3 h`, `2 d`. Basis-free. A time in the future counts as just now. */
export function fmtAge(ms: number, now: number): string {
  const s = Math.max(0, now - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

/** `in 3 d 4 h`, `in 3 h 12 min`, `in 12 min`. Basis-free. Under a minute (or past) is `in under 1 min`. */
export function fmtIn(ms: number, now: number): string {
  const m = Math.floor(Math.max(0, ms - now) / 60000);
  if (m < 1) return 'in under 1 min';
  if (m < 60) return `in ${m} min`;
  if (m < 1440) { const h = Math.floor(m / 60), r = m % 60; return r ? `in ${h} h ${r} min` : `in ${h} h`; }
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return h ? `in ${d} d ${h} h` : `in ${d} d`;
}

const stamp = (ms: number, z: string): string => { const t = parts(ms, z); return `${t.y}-${p2(t.mo)}-${p2(t.d)} ${p2(t.h)}:${p2(t.mi)}`; };

/** The tooltip line, cell basis first: `2026-11-02 14:20 local · 2026-11-02 13:20 UTC`. */
export function bothBases(ms: number, basis: TimeBasis, timeZone: string): string {
  const local = `${stamp(ms, timeZone)} local`, utc = `${stamp(ms, 'UTC')} UTC`;
  return basis === 'utc' ? `${utc} · ${local}` : `${local} · ${utc}`;
}

/** A time inside a sentence: `fmtTime` plus ` UTC` in the UTC basis only. */
export function inSentence(ms: number, o: TimeOpts): string { return o.basis === 'utc' ? `${fmtTime(ms, o)} UTC` : fmtTime(ms, o); }

/** A time column header: the name plus ` (UTC)` in the UTC basis only. */
export function header(name: string, basis: TimeBasis): string { return basis === 'utc' ? `${name} (UTC)` : name; }

/** An ESI word written out: `player_trading` becomes `Player trading` (journal `ref_type`, order status). */
export function writtenOut(word: string): string {
  const s = word.replace(/_+/g, ' ').trim();
  return s === '' ? s : s.charAt(0).toUpperCase() + s.slice(1);
}
