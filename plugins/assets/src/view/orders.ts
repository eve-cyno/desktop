// The Orders tab: the open personal orders of the characters in scope in a page-side table (view/table.ts),
// a filter (Open sell, Open buy, All open), a banner for the characters whose orders are not granted, and a footer with the Worth lines (sell orders
// at item value, buy escrow). The view owns the filter and the sort; the page gives it the rows, the footer figures and the time basis. Read-only.
//
//   .as-main[role=tabpanel]            (the shell's panel; the view fills it)
//     .as-viewbar > .as-seg[role=radiogroup] > button[role=radio]*   (with the page's filter: the bar's view bar, the Show group first, then
//                                                                      the count `<n> of <m> orders` while a filter is on, else `+ Filter` and `Load`)
//     .as-filters                      the chips, while a filter is on
//     .as-banner[data-tone=warn]       characters not granted (absent at 0)
//     .as-grid | .as-empty             the table, or the empty text when no order passes the filter
//     .as-foot > span (+ p.as-note under Closed)                 `Sell orders: <b> ISK at item value · Buy escrow: <b> ISK` (absent when the page has no figures)
import { el, icon, clear, type DocLike } from './dom.js';
import { createNoMatch } from './empty.js';
import type { TabFilterUi } from './filterbar.js';
import { createTable, nextSort, sortRows, dashCell, intCell, iskCell, ownerCell, relCell, textCell, tipCell, timeCell, withPic, type Table, type TCell, type TCol, type TSort } from './table.js';
import { header, fmtIn, fmtIsk, fmtIskFull, plural, type TimeOpts } from '../logic/format.js';
import { OUTBID_TEXT, S06, S30, S52 } from '../strings.js';
import { orderStateLabel } from '../logic/orderstate.js';

export type OrdersFilter = 'sell' | 'buy' | 'all' | 'closed';
export const ORDER_FILTERS: readonly OrdersFilter[] = ['sell', 'buy', 'all', 'closed'];

/** One open personal order, ready to show. A missing value is null. */
export interface OrderLine {
  id: number; item: string; /** the item's type, for its picture */ typeId?: number; variant?: import('../logic/pictures.js').PicVariant; buy: boolean; price: number; remain: number; total: number;
  place: string; region: string | null; issuedAt: number | null; expiresAt: number | null;
  owner: string;
  /** The raw state: `open`, `gone` (left the open list: shown as Closed), or a final word from history (`expired`, `cancelled`). */
  state: string;
  /** When the owner's data is from, for a character that needs re-authorising; null for a healthy one. */
  ownerSince: number | null;
  /** Buy orders only. */
  escrow: number | null;
}
export interface OrdersFoot { sell: number | null; escrow: number | null }
/**
 * The station mark of one order. `none`: an empty cell (a hub order, an order anywhere not added, marks off). `tip` is the tooltip (a best price with no other order has its own text), null when the
 * mark carries no price data. `dash`: a mark was tried and failed, `tip` is the reason.
 */
export type OrderMark =
  | { kind: 'none' }
  | { kind: 'best' | 'tied' | 'outbid'; tip: string | null }
  | { kind: 'dash'; tip: string | null }
  | { kind: 'pending' };
export interface OutbidModel {
  on: boolean;
  /** Stations added (the notice while the marks are on and none is). */
  stations: number;
  marks: ReadonlyMap<OrderLine, OrderMark>;
}
/** What the Orders tab asks of its page for the outbid marks; without it the view has no Market column, no switch and no offer. */
export interface OutbidHost {
  onSwitch(on: boolean): void;
  /** `Stations…` (the button that was pressed is the focus's way back). */
  onStations(opener: any): void;
  /** `What does this do?`: the page opens the help popover at the link. */
  onHelp(anchor: any): void;
}
export interface OrdersModel {
  rows: readonly OrderLine[];
  /** Characters whose orders are not granted (the banner). */
  notGranted: number;
  /** The Worth lines over the same rows; null = the page has no figures yet (no footer). */
  foot: OrdersFoot | null;
  time: TimeOpts;
  /** The lines that pass the page's filter; null or absent: no filter. The footer does not follow it. */
  pass?: ReadonlySet<OrderLine> | null;
  /** The marks; absent or null while the host has no `outbid` or the page has not read them. */
  outbid?: OutbidModel | null;
}
export interface OrdersHost {
  announce?(text: string): void;
  /** Ctrl+C: tab-separated text. */
  onCopy?(text: string, rows: number): void;
  /** The filter changed (the page may keep it). */
  onFilter?(f: OrdersFilter): void;
  /** The page's filter bar: without it the view has no filter bar. */
  filter?: TabFilterUi;
  /** The outbid marks. */
  outbid?: OutbidHost;
}
export interface OrdersView {
  /** Draws the model; the filter and the sort stay. */
  render(m: OrdersModel): void;
  filter(): OrdersFilter;
  setFilter(f: OrdersFilter): void;
  /** The panel's contents were cleared by the shell (another tab opened): the next render puts the view back. */
  detach(): void;
  /** The page is torn down: the table stops watching its viewport. */
  stop(): void;
  table: Table;
  /** The rows the table shows, in its order (the CSV of This view). */
  shownLines(): readonly OrderLine[];
  /**
   * Focuses the outbid control the panel shows, the switch radio that is checked, else `Stations…`; false when the panel shows neither. Where the focus
   * goes when the control that had it left the page (a closing Stations dialog whose opener a re-read took).
   */
  focusOutbid(): boolean;
}

type ColKey = 'item' | 'kind' | 'price' | 'market' | 'remaining' | 'of' | 'place' | 'region' | 'issued' | 'expires' | 'state' | 'owner' | 'escrow';
// Every floor holds its heading with the sort mark (Issued: `Issued (UTC)`). Together (with the 28 px of the item picture, and without Market, which is drawn only while the marks are on) they fit the tab at 1228 px beside a vertical scrollbar; narrower, and with Market below about 1310 px, the table scrolls sideways (minWidthOf).
const TRACKS: Record<ColKey, string> = {
  item: 'minmax(150px,2fr)', kind: '48px', price: '72px', market: '98px', remaining: '84px', of: '72px', place: 'minmax(56px,1.4fr)', region: 'minmax(62px,.9fr)', issued: '106px', expires: '92px', state: '92px',
  owner: 'minmax(54px,.9fr)', escrow: '76px',
};
/** The narrow layout with the Market column kept: Item, Kind, Price, Market. */
const NARROW_TRACKS = 'minmax(0,1fr) 48px 72px 100px'; // Kind 48, the board has 40: its heading with the sort mark needs 46
const NUM: ReadonlySet<ColKey> = new Set(['price', 'remaining', 'of', 'escrow']);
const KEEP: ReadonlySet<ColKey> = new Set(['item', 'kind', 'price', 'market']);
const ORDER: readonly ColKey[] = ['item', 'kind', 'price', 'market', 'remaining', 'of', 'place', 'region', 'issued', 'expires', 'owner', 'escrow'];
export function orderColumns(time: TimeOpts, closed = false, market = false): TCol[] {
  // Issued is a time in the cell basis, so its header names the basis; Expires is a relative time and has none. Under Closed, State takes the place of Expires.
  return ORDER.filter((k) => market || k !== 'market').map((k) => (closed && k === 'expires' ? 'state' : k)).map((k) => ({ id: k, label: k === 'issued' ? header(S30.columns[k], time.basis) : S30.columns[k], num: NUM.has(k), keep: KEEP.has(k), icon: k === 'item', track: TRACKS[k] }));
}

/** Sort value of a column; null sorts last in both directions. */
function valueOf(k: ColKey, o: OrderLine, marks?: ReadonlyMap<OrderLine, OrderMark> | null): string | number | null {
  switch (k) {
    case 'item': return o.item; case 'kind': return o.buy ? S30.kind.buy : S30.kind.sell; case 'price': return o.price; case 'market': return markWord(marks?.get(o)); case 'remaining': return o.remain; case 'of': return o.total;
    case 'place': return o.place; case 'region': return o.region; case 'issued': return o.issuedAt; case 'expires': return o.expiresAt; case 'state': return orderStateLabel(o.state); case 'owner': return o.owner; case 'escrow': return o.escrow;
  }
}
/** The default sort of the tab: newest first. */
export const ORDERS_SORT: TSort[] = [{ col: 'issued', dir: 'desc' }];
export const sortOrders = (rows: readonly OrderLine[], keys: readonly TSort[], marks?: ReadonlyMap<OrderLine, OrderMark> | null): OrderLine[] => sortRows(rows, keys, (c, o) => valueOf(c as ColKey, o, marks), (a, b) => a.id - b.id);

/** The word of a mark for sorting and copying: `Best`, `Tied`, `Outbid`, a dash; null (sorts last) for an empty cell or one still pending. */
function markWord(m: OrderMark | undefined): string | null {
  return m === undefined || m.kind === 'none' || m.kind === 'pending' ? null : m.kind === 'dash' ? S06.cell.none : S52.marks[m.kind];
}
const MARK_TONE = { best: 'ok', tied: 'own', outbid: 'warn' } as const;
const MARK_ICON = { best: 'check', tied: 'minus', outbid: 'alert' } as const;
/** The Market cell of one order. */
export function markCell(doc: DocLike, m: OrderMark | undefined): TCell {
  if (m === undefined || m.kind === 'none') return { text: '' };
  if (m.kind === 'pending') {
    return { text: '', fill(cell) { cell.appendChild(el(doc, 'span', { class: 'as-pend', role: 'img', 'aria-label': OUTBID_TEXT.pending, title: OUTBID_TEXT.pending })); } };
  }
  if (m.kind === 'dash') {
    return {
      text: S06.cell.none, ...(m.tip !== null ? { label: m.tip } : {}),
      fill(cell) { cell.appendChild(el(doc, 'span', m.tip !== null ? { title: m.tip } : {}, [S06.cell.none])); },
    };
  }
  const word = S52.marks[m.kind];
  return {
    text: word,
    fill(cell) { cell.appendChild(el(doc, 'span', { class: 'as-st', 'data-tone': MARK_TONE[m.kind], ...(m.tip !== null ? { title: m.tip } : {}) }, [icon(doc, MARK_ICON[m.kind]), el(doc, 'span', {}, [word])])); },
  };
}

/** The icon of a closed order's state mark. */
const STATE_ICON: Readonly<Record<string, string>> = { expired: 'clock', cancelled: 'err' };
export function stateCell(doc: DocLike, state: string): TCell {
  const label = orderStateLabel(state), ic = STATE_ICON[state] ?? 'minus';
  return { text: label, fill(cell) { cell.appendChild(el(doc, 'span', { class: 'as-st' }, [icon(doc, ic), label])); } };
}

export function cellsOf(o: OrderLine, t: TimeOpts, doc?: DocLike, closed = false, market?: TCell): TCell[] {
  return [
    withPic(tipCell(o.item), o.typeId, o.variant), textCell(o.buy ? S30.kind.buy : S30.kind.sell), iskCell(o.price), ...(market ? [market] : []), intCell(o.remain), intCell(o.total), tipCell(o.place),
    o.region === null ? dashCell() : tipCell(o.region),
    timeCell(o.issuedAt, t),
    closed && doc ? stateCell(doc, o.state) : o.expiresAt === null ? dashCell() : relCell(o.expiresAt <= t.now ? S30.expired : fmtIn(o.expiresAt, t.now), o.expiresAt, t),
    ownerCell(o.owner, o.ownerSince, t),
    o.buy && !closed ? iskCell(o.escrow) : dashCell(),
  ];
}

export function createOrdersView<D extends DocLike>(doc: D, main: any, host: OrdersHost = {}): OrdersView {
  let model: OrdersModel | null = null;
  let filter: OrdersFilter = 'all';
  let sort: TSort[] = [...ORDERS_SORT];
  let shown: OrderLine[] = [];
  let laidOut = '';
  let colsKey = 'local';
  const ob = host.outbid ?? null;
  /** True while a filter hides every row the Show group would list: the no-match block stands in for the table. */
  let noMatch = false;

  const cols0 = orderColumns({ basis: 'local', now: 0, timeZone: 'UTC' }, false, false);
  const table = createTable(doc, {
    onSort(col, additive) { sort = nextSort(sort, col, additive, NUM.has(col as ColKey) || col === 'issued' || col === 'expires'); table.setSort(sort); paintRows(); },
    onCopy: (text, rows) => host.onCopy?.(text, rows),
    announce: (t) => host.announce?.(t),
  }, { label: S30.gridLabel, columns: cols0, sort });

  const radios = ORDER_FILTERS.map((f) => el(doc, 'button', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', onclick: () => setFilter(f, true) }, [S30.filters[f]]));
  const seg = el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-label': S30.viewLabel }, radios);
  seg.addEventListener('keydown', (e: any) => {
    const at = ORDER_FILTERS.indexOf(filter);
    const k = ORDER_FILTERS.length;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % k : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (at + k - 1) % k : e.key === 'Home' ? 0 : e.key === 'End' ? k - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setFilter(ORDER_FILTERS[to]!, true);
    radios[to]!.focus();
  });
  // ---- the switch, the Stations button, the offer
  const switchRadios = [S52.switchOff, S52.switchOn].map((t, i) => el(doc, 'button', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', onclick: () => ob?.onSwitch(i === 1) }, [t]));
  const switchSeg = el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-label': S52.switchLabel }, switchRadios);
  switchSeg.addEventListener('keydown', (e: any) => {
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (switchOn ? 0 : 1) : e.key === 'Home' ? 0 : e.key === 'End' ? 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    ob?.onSwitch(to === 1);
    switchRadios[to]!.focus();
  });
  const stationsBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => ob?.onStations(stationsBtn) }, [S52.stations]);
  const pref = el(doc, 'div', { class: 'as-pref' }, [el(doc, 'span', { class: 'as-lab' }, [S52.switchLabel]), switchSeg]);
  const prefs = el(doc, 'div', { class: 'as-prefs', role: 'group', 'aria-label': S52.switchLabel }, [pref]);
  let switchOn = false;
  function paintPrefs(on: boolean): void {
    switchOn = on;
    switchRadios.forEach((b, i) => { const cur = (i === 1) === on; b.setAttribute('aria-checked', cur ? 'true' : 'false'); b.setAttribute('tabindex', cur ? '0' : '-1'); });
    if (on && stationsBtn.parentNode !== pref) pref.appendChild(stationsBtn);
    else if (!on && stationsBtn.parentNode === pref) pref.removeChild(stationsBtn);
  }
  const offerText = el(doc, 'p', {});
  const offerBtns = el(doc, 'span', { class: 'as-btns' });
  const offer = el(doc, 'div', { class: 'as-banner' }, [icon(doc, 'orders'), offerText, offerBtns]);
  /** `off`: the offer to turn the marks on; `none`: the marks are on and no station is added; null: no offer. */
  let offerKind: 'off' | 'none' | null = null;
  function paintOffer(kind: 'off' | 'none' | null): void {
    if (kind === offerKind) return;
    offerKind = kind;
    clear(offerBtns);
    if (kind === 'off') {
      offerText.textContent = S52.offBanner;
      const help = el(doc, 'button', { type: 'button', class: 'as-link', onclick: () => ob?.onHelp(help) }, [S52.whatDoes]);
      offerBtns.appendChild(el(doc, 'button', { type: 'button', class: 'as-btn sm primary', onclick: () => ob?.onSwitch(true) }, [S52.turnOn]));
      offerBtns.appendChild(help);
    } else if (kind === 'none') {
      offerText.textContent = S52.noStations;
      const b = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => ob?.onStations(b) }, [S52.stations]);
      offerBtns.appendChild(b);
    }
  }
  let viewbar: any;
  if (host.filter) { viewbar = host.filter.viewbar; host.filter.setLead(seg); if (ob) host.filter.setPrefs(prefs); } else viewbar = el(doc, 'div', { class: 'as-viewbar' }, ob ? [seg, prefs] : [seg]);
  const bannerText = el(doc, 'p', {});
  const banner = el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn' }, [icon(doc, 'lock'), bannerText]);
  const emptyText = el(doc, 'p', {}, [S30.empty]);
  const empty = el(doc, 'div', { class: 'as-empty' }, [icon(doc, 'orders'), emptyText]);
  const foot = el(doc, 'div', { class: 'as-foot' });
  const note = el(doc, 'p', { class: 'as-note' }, [S30.note]);

  function paintRadios(): void {
    ORDER_FILTERS.forEach((f, i) => { radios[i]!.setAttribute('aria-checked', f === filter ? 'true' : 'false'); radios[i]!.setAttribute('tabindex', f === filter ? '0' : '-1'); });
  }
  function paintFoot(): void {
    clear(foot);
    const f = model?.foot;
    if (f) {
      const amount = (n: number | null): any => (n === null ? S06.cell.none : el(doc, 'span', { title: fmtIskFull(n) }, [fmtIsk(n)]));
      foot.appendChild(el(doc, 'span', {}, [S30.footSell, amount(f.sell), S30.footBuy, amount(f.escrow), S30.footEnd]));
    }
    const text = filter === 'closed' ? S30.note : outbidNote();
    if (text !== null) { note.textContent = text; foot.appendChild(note); }
  }
  /** The footer note of the open filters while the page gives marks. */
  function outbidNote(): string | null {
    const o = model?.outbid;
    return !o ? null : !o.on ? S52.noteOff : o.stations === 0 ? S52.noteNone : S52.noteOn;
  }
  function paintRows(): void {
    const m = model;
    if (!m) return;
    const closed = filter === 'closed';
    emptyText.textContent = closed ? S30.emptyClosed : S30.empty;
    const want = (o: OrderLine): boolean => (closed ? o.state !== 'open' : o.state === 'open' && (filter === 'all' || (filter === 'buy') === o.buy));
    // The columns first: setColumns draws the table again over the rows it still holds, and those belong to the old `shown`.
    // The Market column is drawn only while the marks are on: with them off it is always empty and its room goes to the item name.
    const market = ob !== null && m.outbid?.on === true;
    const key = `${m.time.basis}${closed ? ':closed' : ''}${market ? ':market' : ''}`;
    if (key !== colsKey) { colsKey = key; table.setColumns(orderColumns(m.time, closed, market), market ? NARROW_TRACKS : undefined); }
    if (!market && sort.some((k) => k.col === 'market')) { sort = sort.filter((k) => k.col !== 'market'); if (sort.length === 0) sort = [...ORDERS_SORT]; } // a sort key on a column that is not drawn would stay active without a sign; the other keys stay
    const base = m.rows.filter(want), pass = m.pass ?? null;
    shown = sortOrders(pass ? base.filter((o) => pass.has(o)) : base, sort, m.outbid?.marks);
    noMatch = pass !== null && shown.length === 0 && base.length > 0;
    host.filter?.setCount(shown.length, base.length);
    table.setSort(sort);
    const marks = m.outbid?.on === true && !closed ? m.outbid.marks : null;
    table.setData(shown.length, (i) => cellsOf(shown[i]!, m.time, doc, closed, market ? markCell(doc, marks?.get(shown[i]!)) : undefined));
    layout();
  }
  /** The children of the panel, in board order; rebuilt only when something appears or goes (a refresh must not move the table and lose its focus). */
  function layout(): void {
    const m = model!;
    // The offer's buttons and the Stations… button leave the page as they are repainted, and clear(main) takes the rest: remember the focused control before any of it, and give the focus back
    // to it, or else to the switch, when the panel stands again
    const active = (doc as any).activeElement ?? null;
    const held = active !== null && main.contains?.(active) === true ? active : null;
    const chips = host.filter?.hasFilters === true;
    const o = m.outbid ?? null;
    const offerNow = ob === null || o === null || closedNow() ? null : !o.on ? 'off' : o.stations === 0 ? 'none' : null;
    paintOffer(offerNow);
    paintPrefs(o?.on === true);
    const wantFoot = m.foot !== null || filter === 'closed';
    const kind = `${offerNow === null ? '' : offerNow === 'off' ? 'o' : 'z'}${m.notGranted > 0 ? 'b' : ''}${noMatch ? `n${host.filter!.activeCount}` : shown.length === 0 ? 'e' : 't'}${wantFoot ? 'f' : ''}${filter === 'closed' ? 'c' : ''}${chips ? 'F' : ''}`;
    if (kind === laidOut) return;
    laidOut = kind;
    clear(main);
    main.appendChild(viewbar);
    if (chips) main.appendChild(host.filter!.filters);
    if (m.notGranted > 0) main.appendChild(banner);
    if (offerNow !== null) main.appendChild(offer);
    main.appendChild(noMatch ? noMatchBlock() : shown.length === 0 ? empty : table.root);
    if (wantFoot) main.appendChild(foot);
    if (held !== null) {
      if (main.contains(held)) held.focus();
      else focusOutbid();
    }
  }
  /** The switch radio that is checked, else `Stations…`, when the panel shows it. */
  function focusOutbid(): boolean {
    const back = ob === null ? null : [switchRadios[switchOn ? 1 : 0], stationsBtn].find((b) => main.contains(b)) ?? null;
    back?.focus();
    return back !== null;
  }
  const closedNow = (): boolean => filter === 'closed';
  function noMatchBlock(): any {
    const f = host.filter!;
    return createNoMatch(doc, { filters: f.activeCount, search: false, onClearFilters: () => f.clearFilters() }).root;
  }
  function setFilter(f: OrdersFilter, user = false): void {
    if (f === filter && !user) return;
    const was = filter;
    filter = f;
    if ((was === 'closed') !== (f === 'closed')) sort = sort.map((k) => (k.col === 'expires' && f === 'closed' ? { ...k, col: 'state' } : k.col === 'state' && f !== 'closed' ? { ...k, col: 'expires' } : k));
    paintRadios();
    paintFoot();
    paintRows();
    if (user) host.onFilter?.(f);
  }

  paintRadios();
  paintPrefs(false);
  return {
    table, detach() { laidOut = ''; }, stop() { table.stop(); }, focusOutbid,
    render(m) {
      model = m;
      bannerText.textContent = m.notGranted > 0 ? S30.notGranted(plural(m.notGranted, 'character')) : '';
      paintFoot();
      paintRows();
    },
    filter: () => filter,
    setFilter: (f) => setFilter(f),
    shownLines: () => shown,
  };
}
