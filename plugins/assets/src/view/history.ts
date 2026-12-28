// The History tab (chart and table, or the too-short message). Markup is ported from board-history-2026-11-03.html; test/design-history-chart.test.ts compares it with the
// board frames (classes, ids, roles, aria names, texts). The view holds no data rule: the page sends buckets (logic/history.ts) and the view draws them.
//
//   .as-hist
//     .as-hhead   h2 `Value over time`, the ranges (radiogroup `Range`), the swap button `Show as table` / `Show as chart`
//     .as-lines   the Worth line toggles (view/worth.ts)
//     .as-chart   (tabindex 0, role group) svg `aria-hidden`: gridlines and axis labels `.as-cg` `.as-cax`, the boundary `.as-cb`, the area `.as-ca`, the line `.as-cl`,
//                 points `.as-cp` (dots in 7 days only; a partial point is always drawn, hollow, `data-partial`), the focus ring `.as-cf`; then the tooltip `.as-ptip`
//     .as-htbl    the table (view/table.ts), newest first; a partial hour is tagged `Partial`
//     .as-wnotes  the notes that apply
//   Too short (fewer than 2 points): the title only, then `.as-empty`.
//
// One resolution per range: the buckets already are hours or UTC days (logic/history.ts). A daily point says `UTC day` in its label, its tooltip and its table cell, in both
// bases. Data goes in as text nodes. The chart keeps its element across renders, so the focus stays where it was; Left, Right, Home and End move between
// points, and each move reports the tooltip text to `announce` (the polite region).
import { el, svgEl, icon, clear, type DocLike } from './dom.js';
import { createLineToggles } from './worth.js';
import { createTable, nextSort, sortRows, dashCell, iskCell, type Table, type TCell, type TCol, type TSort } from './table.js';
import { timeEl } from './time.js';
import { bothBases, fmtInt, fmtIsk, fmtTime, header, inSentence, type TimeOpts } from '../logic/format.js';
import { bucketView, dayLabel, tooShort, type HistBucket, type HistRange } from '../logic/history.js';
import type { LineKey } from '../logic/worth.js';
import { LINE_KEYS } from './worth.js';
import { S27, S28 } from '../strings.js';

export const RANGES: readonly HistRange[] = ['7d', '30d', '90d', '1y', 'all'];

export interface HistoryModel {
  range: HistRange;
  on: Record<LineKey, boolean>;
  view: 'chart' | 'table';
  buckets: readonly HistBucket[];
  /** The applied-window boundary (ms) or null: the dashed line, and the note `Older than <d> days`. */
  boundary: number | null;
  appliedDays: number;
  firstPointAt: number | null;
  pointCount: number;
  /** The distinct hours of points in the whole history (all ranges): the too-short message alone (no Range control) only when this is short too. */
  historyHours: number;
  time: TimeOpts;
  /** The pane width in px: a wide pane draws the chart at 1000 x 300, a narrow one at its own width. */
  width: number;
}
export interface HistoryCb {
  onRange(r: HistRange): void;
  onLines(on: Record<LineKey, boolean>): void;
  onView(v: 'chart' | 'table'): void;
  /** The text of the point the keys moved to (the polite region). */
  announce?(text: string): void;
  /** Draws the note `Value history uses the ESI average, whatever price basis you pick.` after the other notes; the page sets it (the 2026-11-03 history board has no such note). */
  basisNote?: boolean;
}
export interface HistoryView<N = any> {
  /** `.as-hist` */
  root: N;
  radios: Record<HistRange, N>;
  swap: N;
  toggles: Record<LineKey, N>;
  /** `.as-chart` (the same element across renders). */
  chart: N;
  /** The table of the table view, null until it has been shown. */
  table(): Table | null;
  setModel(m: HistoryModel): void;
  /** The index (in the drawn points) of the point the tooltip shows, or null. */
  focusedPoint(): number | null;
  /** The tooltip text of a drawn point (the same the key announces). */
  pointText(index: number): string | null;
  /** The page is torn down: the table stops watching its viewport. */
  stop(): void;
}

// ---- pure geometry (exported for the tests) -------------------------------------------------------------------------------------------
const DAY = 86_400_000, HOUR = 3_600_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dtfs = new Map<string, Intl.DateTimeFormat>();
function ymd(ms: number, tz: string): { y: number; m: number; d: number } {
  let f = dtfs.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); dtfs.set(tz, f); }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(ms)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return { y: o.year!, m: o.month!, d: o.day! };
}
/** The offset of a zone at an instant, ms (zone clock minus UTC). */
function offsetAt(ms: number, tz: string): number {
  const f = dtfs.get(tz) ?? (ymd(ms, tz), dtfs.get(tz)!);
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(ms)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return Date.UTC(o.year!, o.month! - 1, o.day!, o.hour! % 24, o.minute!) - Math.floor(ms / 60_000) * 60_000;
}
/** The instant of 00:00 on a calendar day of a zone. */
export function zonedMidnight(y: number, m: number, d: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetAt(guess, tz);
  const again = guess - offsetAt(t, tz);
  if (again !== t) t = again;
  return t;
}

/** About `n` gridlines at round values that cover [min, max]. */
export function niceScale(min: number, max: number, n: number): { lo: number; hi: number; ticks: number[] } {
  if (!(max > min)) { const pad = Math.max(Math.abs(max) * 0.01, 1); min -= pad; max += pad; }
  const raw = (max - min) / Math.max(1, n - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? 10 * mag);
  const lo = Math.floor(min / step + 1e-9) * step, hi = Math.ceil(max / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 1e6; v += step) ticks.push(Math.round(v / step) * step);
  return { lo, hi: ticks.at(-1)!, ticks };
}

/**
 * The time-axis ticks between two instants, at 00:00 of a day of the basis: every day up to 10 days, every 7 days up to 70 days (anchored on the last day), else month
 * starts of every 1, 2, 3, 6 or 12 months (by calendar month: with 2 they are February, April ... December). Thinned from the end to at most `max`.
 */
export function timeTicks(t0: number, t1: number, tz: string, max: number): number[] {
  const days = (t1 - t0) / DAY;
  const last = ymd(t1, tz);
  let out: number[] = [];
  if (days <= 70) {
    const step = days <= 10 ? 1 : 7;
    for (let i = 0; i < 400; i++) {
      const t = zonedMidnight(last.y, last.m, last.d - i * step, tz);
      if (t < t0) break;
      if (t <= t1) out.push(t);
    }
    out.reverse();
  } else {
    const months: Array<{ t: number; m: number }> = [];
    for (let i = 0; i < 400; i++) {
      const t = zonedMidnight(last.y, last.m - i, 1, tz);
      if (t < t0) break;
      if (t <= t1) months.unshift({ t, m: ((last.m - i - 1) % 12 + 12) % 12 + 1 });
    }
    // Calendar-aligned: every k-th month (k = 2: February, April ... December), the smallest k that fits.
    for (const k of [1, 2, 3, 6, 12]) {
      out = months.filter((x) => x.m % k === 0 || k === 1).map((x) => x.t);
      if (out.length <= max) break;
    }
  }
  while (out.length > max) out = out.filter((_, i) => (out.length - 1 - i) % 2 === 0);
  return out;
}
/** `3 Sep`; the year follows on the first label when it is not `now`'s year, and on a January label (the board's `1 Dec 2025 ... 1 Feb`). */
export function axisLabels(ticks: readonly number[], now: number, tz: string): string[] {
  const nowYear = ymd(now, tz).y;
  return ticks.map((t, i) => { const p = ymd(t, tz); return `${p.d} ${MONTHS[p.m - 1]}${(i === 0 && p.y !== nowYear) || (i > 0 && p.m === 1 && p.d === 1) ? ` ${p.y}` : ''}`; });
}

// ---- the view -----------------------------------------------------------------------------------------------------------------------
const f1 = (n: number): string => n.toFixed(1);

/**
 * The centre of the focus tooltip, in px from the chart's left edge: the point's x, held so a tooltip of `tipW` stays inside a box of `boxW` (centred when it is wider).
 * `inset` keeps its left edge right of the y-axis labels (the plot's left edge in px), so the box never hides them.
 */
export function tipCenter(x: number, tipW: number, boxW: number, inset = 0): number {
  if (tipW >= boxW - inset) return inset + (boxW - inset) / 2;
  return Math.max(inset + tipW / 2, Math.min(boxW - tipW / 2, x));
}
const TOP = 10, LEFT = 54;

type Layout = 'short' | 'chart' | 'table';
interface Drawn { b: HistBucket; x: number; y: number; total: number; coverage: number | null; /** Borders a gap with no data: drawn hollow, like a partial point. */ edge: boolean }
type ColKey = 'time' | 'total' | LineKey | 'priced';
const COLS: readonly ColKey[] = ['time', 'total', 'items', 'wallet', 'sellOrders', 'escrow', 'contracts', 'priced'];
// Every floor holds the heading with its sort mark and an amount (`-999.9 B`).
const COL_TRACK: Record<ColKey, string> = { time: '150px', total: 'minmax(64px,1fr)', items: 'minmax(64px,1fr)', wallet: 'minmax(64px,1fr)', sellOrders: 'minmax(98px,1fr)', escrow: 'minmax(91px,1fr)', contracts: 'minmax(84px,1fr)', priced: '72px' };
export const historyColumns = (t: TimeOpts): TCol[] => COLS.map((c) => ({
  id: c, label: c === 'time' ? header(S27.columns.time, t.basis) : S27.columns[c], num: c !== 'time', keep: COL_KEEP.has(c), track: COL_TRACK[c],
}));
const COL_KEEP: ReadonlySet<ColKey> = new Set(['time', 'total', 'priced']);

export function createHistoryView<D extends DocLike>(doc: D, cb: HistoryCb): HistoryView<ReturnType<D['createElement']>> {
  let model: HistoryModel | null = null;
  let layout: Layout | null = null;
  let drawn: Drawn[] = [];
  let focus: number | null = null;
  let size = { w: 1000, h: 300 };
  let table: Table | null = null;
  let tableBasis: TimeOpts['basis'] | null = null;
  let sort: TSort[] = [{ col: 'time', dir: 'desc' }];
  let rows: HistBucket[] = [];

  // ---- head
  const title = el(doc, 'h2', { class: 'as-htitle' }, [S27.title]);
  const radios = {} as Record<HistRange, any>;
  for (const r of RANGES) radios[r] = el(doc, 'button', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', onclick: () => cb.onRange(r) }, [S27.ranges[r]]);
  const seg = el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-label': S27.rangeLabel }, RANGES.map((r) => radios[r]));
  // The model's range is stale until the read lands: an arrow steps from the range the last arrow chose, until the model shows it or the group loses the focus.
  let stepped: HistRange | null = null;
  seg.addEventListener('focusout', (e: any) => { if (!seg.contains?.(e.relatedTarget)) stepped = null; });
  seg.addEventListener('keydown', (e: any) => {
    const at = RANGES.indexOf(stepped ?? model?.range ?? '7d');
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % RANGES.length : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (at + RANGES.length - 1) % RANGES.length : e.key === 'Home' ? 0 : e.key === 'End' ? RANGES.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    stepped = RANGES[to]!;
    cb.onRange(RANGES[to]!);
    radios[RANGES[to]!].focus();
  });
  const swap = el(doc, 'button', { type: 'button', class: 'as-btn sm as-hswap', onclick: () => cb.onView(model?.view === 'table' ? 'chart' : 'table') });
  const hhead = el(doc, 'div', { class: 'as-hhead' });

  const lineToggles = createLineToggles(doc, (k, to) => cb.onLines({ ...(model?.on ?? allOn()), [k]: to }));

  // ---- chart
  const svg = svgEl(doc, 'svg', { viewBox: '0 0 1000 300', 'aria-hidden': 'true', focusable: 'false' });
  const tip = el(doc, 'div', { class: 'as-ptip', role: 'tooltip' });
  const chart = el(doc, 'div', { class: 'as-chart', tabindex: '0', role: 'group', 'aria-label': S27.title }, [svg]);

  const htbl = el(doc, 'div', { class: 'as-htbl' });
  const notes = el(doc, 'div', { class: 'as-wnotes' });
  const empty = el(doc, 'div', { class: 'as-empty' });
  const root = el(doc, 'div', { class: 'as-hist' });

  // ---- tooltip texts
  function lines(d: Drawn): string[] {
    const m = model!;
    const b = d.b;
    const first = S27.tip(b.kind === 'day' ? S27.utcDay(dayLabel(b.start, m.time.now)) : fmtTime(b.start, m.time), fmtIsk(d.total), d.coverage === null ? null : String(d.coverage));
    const out = [first];
    if (b.missing > 0) out.push((b.kind === 'day' ? S27.partialDay : S27.partialHour)(fmtInt(b.missing), b.missing === 1));
    out.push(bothBases(b.start, m.time.basis, m.time.timeZone));
    return out;
  }
  const pointText = (i: number): string | null => (drawn[i] ? lines(drawn[i]!)[0]! : null);

  function showFocus(i: number | null, say: boolean): void {
    focus = i;
    const m = model;
    for (const c of Array.from<any>(svg.childNodes)) if (c.getAttribute('data-focus') !== null) svg.removeChild(c);
    clear(tip);
    if (i === null || !m || !drawn[i]) { tip.removeAttribute('style'); tip.removeAttribute('data-below'); if (tip.parentNode === chart) chart.removeChild(tip); return; }
    const d = drawn[i]!;
    const dotted = m.range === '7d' || d.b.missing > 0 || d.edge;
    svg.appendChild(svgEl(doc, 'circle', { class: 'as-cf', cx: f1(d.x), cy: f1(d.y), r: '6', 'data-focus': '' }));
    if (!dotted) svg.appendChild(svgEl(doc, 'circle', { class: 'as-cp', cx: f1(d.x), cy: f1(d.y), r: '3', 'data-focus': '' }));
    const ls = lines(d);
    ls.forEach((t, k) => { if (k > 0) tip.appendChild(el(doc, 'br')); tip.appendChild(doc.createTextNode(t)); });
    const top = (d.y / size.h) * 100;
    const topCss = `top:${f1(top)}%`;
    tip.setAttribute('style', `left:${f1((d.x / size.w) * 100)}%;${topCss}`);
    if (top < 35) tip.setAttribute('data-below', '1'); else tip.removeAttribute('data-below');
    if (tip.parentNode !== chart) chart.appendChild(tip);
    // Measured (a browser; the fake DOM has no layout): keep the box inside the plot, so it never clips, widens the page or hides the y-axis labels. Each line stays on one
    // line (the board's `max-width:340px` is for the wrapping fallback only): measure it unwrapped, and wrap within the plot only when even that does not fit.
    const boxW = Number((chart as any).clientWidth);
    if (boxW > 0) {
      const inset = (LEFT / size.w) * boxW, usable = boxW - inset;
      tip.setAttribute('style', `left:${f1(d.x / size.w * boxW)}px;${topCss};max-width:none;white-space:nowrap`);
      const tipW = Number((tip as any).offsetWidth);
      if (tipW > 0) {
        const wrap = tipW > usable;
        const cap = wrap ? `;max-width:${f1(usable).replace(/\.0$/, '')}px;white-space:normal` : ';max-width:none;white-space:nowrap';
        tip.setAttribute('style', `left:${f1(tipCenter((d.x / size.w) * boxW, tipW, boxW, inset))}px;${topCss}${cap}`);
      }
    }
    if (say) cb.announce?.(ls[0]!);
  }
  const move = (to: number): void => { if (drawn.length === 0) return; showFocus(Math.max(0, Math.min(drawn.length - 1, to)), true); };
  chart.addEventListener('keydown', (e: any) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = focus ?? drawn.length - 1;
    const to = e.key === 'ArrowLeft' ? at - 1 : e.key === 'ArrowRight' ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? drawn.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    move(focus === null ? drawn.length - 1 : to);
  });
  chart.addEventListener('focus', () => { if (focus === null && drawn.length > 0) showFocus(drawn.length - 1, true); });
  chart.addEventListener('blur', () => showFocus(null, false));
  chart.addEventListener('mousemove', (e: any) => {
    if (drawn.length === 0 || typeof (chart as any).getBoundingClientRect !== 'function') return;
    const r = (chart as any).getBoundingClientRect();
    if (!(r.width > 0)) return;
    const x = ((e.clientX - r.left) / r.width) * size.w;
    let best = 0;
    drawn.forEach((d, i) => { if (Math.abs(d.x - x) < Math.abs(drawn[best]!.x - x)) best = i; });
    if (best !== focus) showFocus(best, false);
  });
  chart.addEventListener('mouseleave', () => { if ((doc as any).activeElement !== chart) showFocus(null, false); });

  function drawChart(m: HistoryModel): void {
    const wide = m.width >= 600;
    const w = wide ? 1000 : Math.max(240, Math.round(m.width));
    const h = wide ? 300 : Math.round((w * 2) / 3);
    size = { w, h };
    const right = w - 10, bottom = h - 24, plotW = right - LEFT;
    const tz = m.time.basis === 'utc' ? 'UTC' : m.time.timeZone;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    clear(svg);
    const pts = m.buckets.map((b) => ({ b, ...bucketView(b, m.on) })).filter((p): p is { b: HistBucket; total: number; coverage: number | null } => p.total !== null);
    if (pts.length === 0) { drawn = []; return; }
    const t0 = pts[0]!.b.start, t1 = pts.at(-1)!.b.start;
    const scale = niceScale(Math.min(...pts.map((p) => p.total)), Math.max(...pts.map((p) => p.total)), wide ? 5 : 4);
    const X = (t: number): number => (t1 > t0 ? LEFT + ((t - t0) / (t1 - t0)) * plotW : LEFT + plotW / 2);
    const Y = (v: number): number => bottom - ((v - scale.lo) / (scale.hi - scale.lo)) * (bottom - TOP);
    for (const v of scale.ticks) {
      const y = Y(v);
      svg.appendChild(svgEl(doc, 'line', { class: 'as-cg', x1: String(LEFT), x2: String(right), y1: f1(y), y2: f1(y) }));
      svg.appendChild(svgEl(doc, 'text', { class: 'as-cax', x: '48', y: f1(y + 3.5), 'text-anchor': 'end' }, [fmtIsk(v)]));
    }
    const ticks = timeTicks(t0, t1, tz, Math.max(2, Math.floor(plotW / 50)));
    const labels = axisLabels(ticks, m.time.now, tz);
    ticks.forEach((t, i) => {
      const x = X(t);
      svg.appendChild(svgEl(doc, 'line', { class: 'as-cg', x1: f1(x), x2: f1(x), y1: String(bottom), y2: String(bottom + 4) }));
      svg.appendChild(svgEl(doc, 'text', { class: 'as-cax', x: f1(x), y: String(bottom + 18), 'text-anchor': 'middle' }, [labels[i]!]));
    });
    if (m.boundary !== null && m.boundary >= t0 && m.boundary <= t1) {
      const x = X(m.boundary);
      svg.appendChild(svgEl(doc, 'line', { class: 'as-cb', x1: f1(x), x2: f1(x), y1: String(TOP), y2: String(bottom) }));
    }
    // A gap with no data is not drawn as a line, so the line and the fill stop there and both ends get a hollow mark. The rule: neighbours of the same resolution further apart
    // than one step (hour 1 h, UTC day 1 day) have no bucket between them (the 3 h carry fills a holder that has no point in an hour where ANOTHER holder has one; an hour in which no holder has a point has no bucket at all, so a stretch of one hour or more with no point from any holder breaks the line here, whatever the carry). Across the day/hour boundary a
    // bucket is compared by where it ENDS: the day bucket covers [start, start + 1 day), so the next bucket is a gap when it starts more than one hour after that end (
    // e.g. the last day point at -60 d and the first hour point at -10 d). A day bucket that overlaps the first hours (the cutoff day) is no gap.
    const gapAfter = (i: number): boolean => {
      const a = pts[i]!.b, c = pts[i + 1]!.b;
      if (a.kind === c.kind) return c.start - a.start > (a.kind === 'day' ? DAY : HOUR);
      return c.start - (a.start + (a.kind === 'day' ? DAY : HOUR)) > HOUR;
    };
    drawn = pts.map((p, i) => ({ b: p.b, x: X(p.b.start), y: Y(p.total), total: p.total, coverage: p.coverage, edge: (i > 0 && gapAfter(i - 1)) || (i < pts.length - 1 && gapAfter(i)) }));
    const segments: Drawn[][] = [[]];
    drawn.forEach((d, i) => { segments.at(-1)!.push(d); if (i < drawn.length - 1 && gapAfter(i)) segments.push([]); });
    for (const seg of segments) {
      const xy = seg.map((d) => `${f1(d.x)},${f1(d.y)}`);
      if (seg.length > 1) svg.appendChild(svgEl(doc, 'path', { class: 'as-ca', d: `M${f1(seg[0]!.x)},${bottom} L${xy.join(' ')} L${f1(seg.at(-1)!.x)},${bottom} Z` }));
    }
    for (const seg of segments) if (seg.length > 1) svg.appendChild(svgEl(doc, 'polyline', { class: 'as-cl', points: seg.map((d) => `${f1(d.x)},${f1(d.y)}`).join(' ') }));
    for (const d of drawn) {
      if (d.b.missing > 0 || d.edge) svg.appendChild(svgEl(doc, 'circle', { class: 'as-cp', 'data-partial': '1', cx: f1(d.x), cy: f1(d.y), r: '3.2' }));
      else if (m.range === '7d') svg.appendChild(svgEl(doc, 'circle', { class: 'as-cp', cx: f1(d.x), cy: f1(d.y), r: '1.9' }));
    }
  }

  // ---- table
  const valueOf = (c: ColKey, m: HistoryModel, b: HistBucket): string | number | null => {
    if (c === 'time') return b.start;
    const v = bucketView(b, m.on);
    return c === 'total' ? v.total : c === 'priced' ? v.coverage : b.lines[c];
  };
  function timeCellOf(b: HistBucket, t: TimeOpts): TCell {
    const partial = b.missing > 0 ? (b.kind === 'day' ? S27.partialDay : S27.partialHour)(fmtInt(b.missing), b.missing === 1) : null;
    const label = b.kind === 'day' ? S27.utcDay(dayLabel(b.start, t.now)) : fmtTime(b.start, t);
    const text = partial === null ? label : `${label} ${S27.partialTag}`;
    return {
      text, title: b.kind === 'day' ? bothBases(b.start, t.basis, t.timeZone) : undefined,
      fill(cell, d) {
        if (b.kind === 'day') cell.appendChild(d.createTextNode(label));
        else cell.appendChild(timeEl(d as any, b.start, t));
        if (partial !== null) {
          cell.appendChild(d.createTextNode(' '));
          cell.appendChild(el(d, 'span', { class: 'as-tag', 'data-tone': 'warn', title: partial }, [S27.partialTag]));
        }
      },
    };
  }
  function cellsOf(b: HistBucket, m: HistoryModel): TCell[] {
    const v = bucketView(b, m.on);
    return [
      timeCellOf(b, m.time), iskCell(v.total), ...LINE_KEYS.map((k) => iskCell(b.lines[k])),
      v.coverage === null ? dashCell() : { text: S27.priced(String(v.coverage)) },
    ];
  }
  function paintRows(): void {
    const m = model;
    if (!m || !table) return;
    rows = sortRows(m.buckets, sort, (c, b) => valueOf(c as ColKey, m, b), (a, b) => b.start - a.start);
    table.setSort(sort);
    table.setData(rows.length, (i) => cellsOf(rows[i]!, m));
  }
  function ensureTable(m: HistoryModel): Table {
    if (!table) {
      table = createTable(doc, {
        onSort(col, additive) { sort = nextSort(sort, col, additive, true); paintRows(); },
      }, { label: S27.title, columns: historyColumns(m.time), sort });
      htbl.appendChild(table.root);
      tableBasis = m.time.basis;
    } else if (m.time.basis !== tableBasis) { tableBasis = m.time.basis; table.setColumns(historyColumns(m.time)); }
    return table;
  }

  // ---- render
  function paintHead(m: HistoryModel, short: boolean, noChart: boolean): void {
    clear(hhead);
    hhead.appendChild(title);
    if (short) return;
    hhead.appendChild(seg);
    if (!noChart) hhead.appendChild(swap); // too short under the Range control has no chart or table to swap
    for (const r of RANGES) {
      radios[r].setAttribute('aria-checked', r === m.range ? 'true' : 'false');
      radios[r].setAttribute('tabindex', r === m.range ? '0' : '-1');
    }
    clear(swap);
    swap.appendChild(doc.createTextNode(m.view === 'table' ? S27.toChart : S27.toTable));
  }
  function paintNotes(m: HistoryModel): void {
    clear(notes);
    const ts: string[] = [S27.notes.now, S27.notes.prices, ...(cb.basisNote === true ? [S27.notes.basis] : [])];
    if (m.boundary !== null) ts.push(S27.notes.older(fmtInt(m.appliedDays)));
    for (const t of ts) notes.appendChild(el(doc, 'p', { class: 'as-note' }, [t]));
  }

  function setModel(m: HistoryModel): void {
    // A repaint takes the head's buttons out and puts them back, and a layout change does the same to the chart: a browser drops the focus then (the swap keeps it).
    const act = (doc as any).activeElement;
    const keep = act && root.contains?.(act) ? act : null;
    model = m;
    if (stepped === m.range) stepped = null;
    const short = tooShort(m.pointCount);
    const want: Layout = short ? 'short' : m.view;
    paintHead(m, short && tooShort(m.historyHours), short); // a short range of a longer history keeps the Range control, without the swap
    if (short) {
      clear(empty);
      empty.appendChild(icon(doc, 'history'));
      empty.appendChild(el(doc, 'h2', { class: 'as-empty-t' }, [S28.title]));
      empty.appendChild(el(doc, 'p', {}, [m.firstPointAt === null ? S28.bodyNoTime : S28.body(inSentence(m.firstPointAt, m.time))]));
    } else {
      const last = m.buckets.at(-1);
      lineToggles.paint(m.on, last ? last.lines : { items: null, wallet: null, sellOrders: null, escrow: null, contracts: null });
      paintNotes(m);
      if (want === 'chart') {
        const had = focus;
        drawChart(m);
        showFocus(had !== null && drawn.length > 0 ? Math.min(had, drawn.length - 1) : null, false);
      } else {
        ensureTable(m);
        paintRows();
      }
    }
    if (want !== layout) {
      layout = want;
      clear(root);
      root.appendChild(hhead);
      if (want === 'short') root.appendChild(empty);
      else { root.appendChild(lineToggles.root); root.appendChild(want === 'chart' ? chart : htbl); root.appendChild(notes); }
    }
    if (want === 'table') table?.resize();
    if (keep !== null && (doc as any).activeElement !== keep) keep.focus();
  }

  return {
    root, radios, swap, toggles: lineToggles.toggles, chart,
    table: () => table, setModel, focusedPoint: () => focus, pointText, stop: () => table?.stop(),
  };
}

const allOn = (): Record<LineKey, boolean> => ({ items: true, wallet: true, sellOrders: true, escrow: true, contracts: true });
