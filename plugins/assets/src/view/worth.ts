// The Worth tab and the price-state legend under it. Markup is ported from board-worth-2026-11-03.html; test/design-worth.test.ts compares it with
// the board frames (classes, ids, nesting, role and aria names, texts).
//
//   .as-worth
//     .as-whead > .as-wtot     Total, the sum with its Partial tag, the coverage line (absent when nothing is counted)
//     .as-lines                five toggles `aria-pressed` (Items, Wallet, Sell orders, Buy escrow, Contracts), each with its line value
//     .as-btabs                tablist By owner | By place | By category (arrows, Home and End move the choice)
//     tabpanel > table.as-wtbl Name, Value, Share, Items, Volume; the share bar is decorative (aria-hidden), the number beside it is the value
//     .as-wnotes               the notes that apply, then the link `Custom prices (<n>)`
//     .as-wleg                 one row per price state (label, sample value with its mark, text)
//
// The view holds no data rule: the page sends a model (numbers from the Worker, texts from logic/coverage.ts) and `render` shows it. A value that is missing
// is a dash, never 0. The bars are plain width (no transition, no animation), so reduced motion changes nothing in them. The toggles,
// tabs and the link keep their elements across renders, so the focus stays where it was.
import { el, clear, type DocLike } from './dom.js';
import { priceValue } from './price-mark.js';
import { S06, S12, S23, S23COV, S24 } from '../strings.js';
import { fmtInt, fmtIsk, fmtIskFull, fmtVolume } from '../logic/format.js';
import type { LineKey } from '../logic/worth.js';
import type { WorthBy, WorthRow } from '../worker/protocol.js';

/** One piece of the coverage line; the `unpriced` one is drawn as a button when the model says the list has items. */
export interface CoveragePart { text: string; unpriced?: true }

export const LINE_KEYS: readonly LineKey[] = ['items', 'wallet', 'sellOrders', 'escrow', 'contracts'];
export const BY_KEYS: readonly WorthBy[] = ['owner', 'place', 'category'];
/** Whose holders Worth sums. */
export type WorthOf = 'personal' | 'corp' | 'both';
export const OF_KEYS: readonly WorthOf[] = ['personal', 'corp', 'both'];
const DASH = S06.cell.none;
/** The ids of the board: the breakdown tabs and their panel. */
const TAB_ID = (by: WorthBy): string => `w1-bt-${by}`;
const PANEL_ID = 'w1-bp';

/** The texts of the legend rows that depend on the price book and the custom prices; the rest is fixed. */
/** `freshTitle`, `staleTitle`, `customTitle`: the time of the text in both bases, its tooltip. */
export interface WorthLegend {
  fresh: string; stale: string; custom: string; freshTitle?: string; staleTitle?: string; customTitle?: string;
  /** The rows that change while a hub table is held: the Estimated lines (the two ESI fallbacks first, then the two that stay) and the Missing line. */
  estimated?: readonly string[]; missing?: string;
}

export interface WorthModel {
  /** Sum of the lines that are on; null = none of them has data. */
  total: number | null;
  /** The Partial tag: not every character is synced yet. */
  partial: boolean;
  /** The coverage line (7.4), or null when nothing is counted. */
  coverage: string | null;
  /** The pieces of that line, in order (the same text); a piece with `unpriced` is a button that opens the Items without a price. Absent: the line is plain text. */
  coverageParts?: readonly CoveragePart[] | null;
  /** All five lines whatever the toggles; null = no data for that line. */
  lines: Record<LineKey, number | null>;
  on: Record<LineKey, boolean>;
  by: WorthBy;
  /** The switch `Personal | Corporation | Both`; absent while no corporation is listed (the switch is not drawn). */
  of?: WorthOf | null;
  rows: readonly WorthRow[];
  notes: readonly string[];
  customCount: number;
  legend: WorthLegend;
}

export interface WorthViewOpts {
  /** The price basis controls (`.as-prefs`); the header takes them after the total. */
  prefs?: any;
  onLine(key: LineKey, on: boolean): void;
  onBy(by: WorthBy): void;
  /** The Worth of switch. */
  onOf?(of: WorthOf): void;
  onCustomPrices(): void;
  /** The `<n> without a price` button of the coverage line. */
  onUnpriced?(): void;
}

export interface WorthView<N = any> {
  root: N;
  /** The breakdown tab buttons by choice, the line toggles by key, the custom prices link. */
  tabs: Record<WorthBy, N>;
  /** The Worth of radios by choice. */
  ofRadios: Record<WorthOf, N>;
  toggles: Record<LineKey, N>;
  link: N;
  /** The `<n> without a price` button now on screen (it is drawn again with every render), or null. */
  unpricedButton(): N | null;
  render(m: WorthModel): void;
}

const TIP: Partial<Record<LineKey, string>> = { sellOrders: S23.lineTips.sellOrders, escrow: S23.lineTips.escrow };

export interface LineToggles<N = any> {
  /** `.as-lines` */
  root: N;
  toggles: Record<LineKey, N>;
  /** Shows the switches and the value of each line (a missing value is a dash). */
  paint(on: Readonly<Record<LineKey, boolean>>, lines: Readonly<Record<LineKey, number | null>>): void;
}
/** The five line toggles, shared with History: `aria-pressed` buttons, each with its line value. `onLine` gets the new state. */
export function createLineToggles<D extends DocLike>(doc: D, onLine: (key: LineKey, on: boolean) => void): LineToggles<ReturnType<D['createElement']>> {
  let on = {} as Record<LineKey, boolean>;
  const toggles = {} as Record<LineKey, any>;
  for (const k of LINE_KEYS) {
    toggles[k] = el(doc, 'button', { type: 'button', class: 'as-btn sm', 'aria-pressed': 'true', title: TIP[k], onclick: () => onLine(k, !on[k]) });
  }
  const root = el(doc, 'div', { class: 'as-lines' }, LINE_KEYS.map((k) => toggles[k]));
  return {
    root, toggles,
    paint(now, lines): void {
      on = { ...now };
      for (const k of LINE_KEYS) {
        const b = toggles[k];
        b.setAttribute('aria-pressed', now[k] ? 'true' : 'false');
        clear(b);
        b.appendChild(doc.createTextNode(`${S23.lines[k]} `));
        b.appendChild(el(doc, 'b', {}, [lines[k] === null ? DASH : fmtIsk(lines[k]!)]));
      }
    },
  };
}

export function createWorthView<D extends DocLike>(doc: D, opts: WorthViewOpts): WorthView<ReturnType<D['createElement']>> {
  let by: WorthBy = 'owner';

  // ---- header
  const wtot = el(doc, 'div', { class: 'as-wtot' });
  const whead = el(doc, 'div', { class: 'as-whead' }, [wtot, opts.prefs]);
  // The switch sits in the header after the total, a radio group with no visible label; it is drawn only while a corporation is listed.
  const ofRadios = {} as Record<WorthOf, any>;
  const selectOf = (to: WorthOf, focus: boolean): void => { if (focus) ofRadios[to].focus(); opts.onOf?.(to); };
  for (const k of OF_KEYS) {
    ofRadios[k] = el(doc, 'button', {
      type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', onclick: () => selectOf(k, false),
      onkeydown: (e: { key: string; preventDefault(): void }) => {
        const i = OF_KEYS.indexOf(k);
        const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % OF_KEYS.length : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i + OF_KEYS.length - 1) % OF_KEYS.length : -1;
        if (next < 0) return;
        e.preventDefault();
        selectOf(OF_KEYS[next]!, true);
      },
    }, [S23.of[k]]);
  }
  const wsw = el(doc, 'div', { class: 'as-wsw' }, [el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-label': S23.of.label }, OF_KEYS.map((k) => ofRadios[k]))]);

  // ---- line toggles
  const lineToggles = createLineToggles(doc, (k, to) => opts.onLine(k, to));
  const toggles = lineToggles.toggles;
  const lines = lineToggles.root;

  // ---- breakdown tabs
  const tabs = {} as Record<WorthBy, any>;
  const select = (to: WorthBy, focus: boolean): void => { if (focus) tabs[to].focus(); opts.onBy(to); };
  for (const b of BY_KEYS) {
    tabs[b] = el(doc, 'button', {
      type: 'button', class: 'as-btab', role: 'tab', id: TAB_ID(b), onclick: () => select(b, false),
      onkeydown: (e: { key: string; preventDefault(): void }) => {
        const i = BY_KEYS.indexOf(b);
        const next = e.key === 'ArrowRight' ? (i + 1) % BY_KEYS.length : e.key === 'ArrowLeft' ? (i + BY_KEYS.length - 1) % BY_KEYS.length : e.key === 'Home' ? 0 : e.key === 'End' ? BY_KEYS.length - 1 : -1;
        if (next < 0) return;
        e.preventDefault();
        select(BY_KEYS[next]!, true);
      },
    }, [S23.by[b]]);
  }
  const btabs = el(doc, 'div', { class: 'as-btabs', role: 'tablist', 'aria-label': S23.breakdown }, BY_KEYS.map((b) => tabs[b]));

  // ---- table
  const th = (text: string, attrs: Record<string, string | true> = {}): any => el(doc, 'th', { scope: 'col', ...attrs }, [text]);
  const tbody = el(doc, 'tbody');
  const table = el(doc, 'table', { class: 'as-tbl as-wtbl' }, [
    el(doc, 'thead', {}, [el(doc, 'tr', {}, [
      th(S23.columns.name), th(S23.columns.value, { 'data-num': true }), th(S23.columns.share),
      th(S23.columns.items, { 'data-num': true, 'data-wide': true, title: S23.columnTips.items }), th(S23.columns.volume, { 'data-num': true, 'data-wide': true }),
    ])]),
    tbody,
  ]);
  const panel = el(doc, 'div', { role: 'tabpanel', id: PANEL_ID }, [table]);

  // ---- notes and legend
  const link = el(doc, 'button', { type: 'button', class: 'as-link', onclick: () => opts.onCustomPrices() });
  const linkNote = el(doc, 'p', { class: 'as-note' }, [link]);
  const wnotes = el(doc, 'div', { class: 'as-wnotes' }, [linkNote]);
  const wleg = el(doc, 'div', { class: 'as-wleg' });

  const root = el(doc, 'div', { class: 'as-worth' }, [whead, lines, btabs, panel, wnotes, wleg]);

  // ---- render
  const isk = (v: number | null): string => (v === null ? DASH : fmtIsk(v));
  const cell = (text: string, attrs: Record<string, string | true> = {}): any => el(doc, 'td', attrs, [text]);

  let unpricedBtn: any = null;
  function renderHead(m: WorthModel): void {
    const hadFocus = unpricedBtn !== null && (doc as any).activeElement === unpricedBtn;
    clear(wtot);
    unpricedBtn = null;
    const big = el(doc, 'span', { class: 'as-big' }, [
      m.total === null ? DASH : el(doc, 'span', { title: fmtIskFull(m.total) }, [S23.isk(fmtIsk(m.total))]),
      m.partial && el(doc, 'span', { class: 'as-tag', 'data-tone': 'warn' }, [S23.partial]),
    ]);
    wtot.appendChild(el(doc, 'span', { class: 'as-lab' }, [S23.total]));
    wtot.appendChild(big);
    if (m.coverage !== null) {
      const parts = m.coverageParts ?? [{ text: m.coverage }];
      const kids: any[] = [];
      parts.forEach((part, i) => {
        if (i > 0) kids.push(' · ');
        if (part.unpriced === true) kids.push(unpricedBtn = el(doc, 'button', { type: 'button', class: 'as-link', title: S23COV.withoutPriceTip, onclick: () => opts.onUnpriced?.() }, [part.text]));
        else kids.push(part.text);
      });
      wtot.appendChild(el(doc, 'p', { class: 'as-cov' }, kids));
      if (hadFocus) unpricedBtn?.focus?.();
    }
  }

  function renderOf(m: WorthModel): void {
    const on = m.of ?? null;
    if (on === null) { if (wsw.parentNode === whead) whead.removeChild(wsw); return; }
    if (wsw.parentNode !== whead) whead.insertBefore(wsw, opts.prefs ?? null);
    for (const k of OF_KEYS) {
      ofRadios[k].setAttribute('aria-checked', k === on ? 'true' : 'false');
      ofRadios[k].setAttribute('tabindex', k === on ? '0' : '-1');
    }
  }

  function renderRow(r: WorthRow): any {
    const pct = (r.share * 100).toFixed(1);
    return el(doc, 'tr', {}, [
      cell(r.name),
      cell(isk(r.value), r.value === null ? { 'data-num': true } : { 'data-num': true, title: fmtIskFull(r.value) }),
      el(doc, 'td', {}, [el(doc, 'span', { class: 'as-sharec' }, [
        el(doc, 'span', { class: 'as-share', 'aria-hidden': 'true' }, [el(doc, 'i', { style: `width:${pct}%` })]),
        el(doc, 'span', {}, [S23.share(pct)]),
      ])]),
      cell(r.items === null ? DASH : fmtInt(r.items), { 'data-num': true, 'data-wide': true }),
      cell(r.volume === null ? DASH : fmtVolume(r.volume), { 'data-num': true, 'data-wide': true }),
    ]);
  }

  function renderLegend(l: WorthLegend): void {
    clear(wleg);
    const row = (label: string, value: any, text: ReadonlyArray<string>, title?: string): any[] => [
      el(doc, 'dt', {}, [label]), el(doc, 'dd', {}, [value]),
      el(doc, 'dd', title ? { title } : {}, text.flatMap((t, i) => (i === 0 ? [t] : [el(doc, 'br'), t]))),
    ];
    const s = S12.state, sample = S24.sample;
    wleg.appendChild(el(doc, 'span', { class: 'as-lab' }, [S24.title]));
    wleg.appendChild(el(doc, 'dl', { class: 'as-legend' }, [
      ...row(s.fresh, priceValue(doc, 'fresh', sample), [l.fresh], l.freshTitle),
      ...row(s.stale, priceValue(doc, 'stale', sample), [l.stale], l.staleTitle),
      ...row(s.estimated, priceValue(doc, 'estimated', `~${sample}`), l.estimated ?? S24.estimated),
      ...row(s.missing, priceValue(doc, 'missing', DASH), [l.missing ?? S24.missing]),
      ...row(s.custom, priceValue(doc, 'custom', sample), [l.custom], l.customTitle),
      ...row(s.pending, priceValue(doc, 'pending', ''), [S24.pending]),
    ]));
  }

  function render(m: WorthModel): void {
    by = m.by;
    renderHead(m);
    renderOf(m);
    lineToggles.paint(m.on, m.lines);
    for (const t of BY_KEYS) {
      const sel = t === by;
      tabs[t].setAttribute('aria-selected', sel ? 'true' : 'false');
      tabs[t].setAttribute('tabindex', sel ? '0' : '-1');
      if (sel) tabs[t].setAttribute('aria-controls', PANEL_ID); else tabs[t].removeAttribute('aria-controls');
    }
    panel.setAttribute('aria-labelledby', TAB_ID(by));
    clear(tbody);
    for (const r of m.rows) tbody.appendChild(renderRow(r));
    while (wnotes.childNodes.length > 1) wnotes.removeChild(wnotes.childNodes[0]);
    for (const n of m.notes) wnotes.insertBefore(el(doc, 'p', { class: 'as-note' }, [n]), linkNote);
    clear(link);
    link.appendChild(doc.createTextNode(S23.customPrices(fmtInt(m.customCount))));
    renderLegend(m.legend);
  }

  return { root, tabs, ofRadios, toggles, link, unpricedButton: () => unpricedBtn, render };
}
