// The Wallet tab: the balances of the characters in scope with a total row `All`, and under the Journal and
// Transactions sub-tabs a page-side table each (view/table.ts: pooled rows, so an 18 000-row journal draws a window of at most 80 row elements). The view owns the
// sub-tab and the sorts; the page gives it the lines and the time basis. Read-only. A journal `ref_type` is written out (`player_trading` becomes `Player trading`).
//
//   .as-main[role=tabpanel]            (the shell's panel; the view fills it)
//     .as-split
//       .as-side > .as-side-h + table.as-tbl     Balances: Character, Balance, Updated; tfoot tr.as-tot = `All`, the sum, a dash
//       .as-pane
//         .as-stabs[role=tablist] > button.as-stab[role=tab]*          Journal, Transactions (arrows, Home and End move)
//         .as-pane[role=tabpanel]
//           .as-viewbar, .as-filters                                    with the page's filter bars: the count `<n> of <m> entries` (`transactions`)
//                                                                       while a filter is on, else `+ Filter` and `Load`; the chips while a filter is on
//           .as-grid | .as-empty                                        the table of the sub-tab, or `No wallet entries yet.`
//           .as-foot > p.as-note                                        `... since <time>.` (absent when the page has no time)
import { el, icon, clear, type DocLike } from './dom.js';
import { createNoMatch } from './empty.js';
import type { TabFilterUi } from './filterbar.js';
import { createTable, nextSort, sortRows, dashCell, intCell, iskCell, textCell, tipCell, timeCell, withPic, type Table, type TCell, type TCol, type TSort } from './table.js';
import { timeEl } from './time.js';
import { header, fmtIsk, fmtIskFull, inSentence, writtenOut, type TimeOpts } from '../logic/format.js';
import { S06, S30, S32, S38 } from '../strings.js';

export type WalletTab = 'journal' | 'transactions';
export const WALLET_TABS: readonly WalletTab[] = ['journal', 'transactions'];

/** One character's wallet balance (division 1). */
export interface BalanceLine {
  owner: string; balance: number; asOf: number;
  /** When the owner's data is from, for a character that needs re-authorising; null for a healthy one. */
  ownerSince: number | null;
  /** A corporation wallet division (the corporation's place in the scope menu, then the division 1 to 7); these lines follow the characters, in that order. */
  corp?: { rank: number; division: number };
}
/** One journal entry, ready to show. `refType` is ESI's word. A missing value is null. */
export interface JournalLine { id: number; owner: string; at: number; refType: string; amount: number | null; balance: number | null; description: string | null; reason: string | null }
/** One wallet transaction. `place` and `client` are null when unknown or unnamed. */
export interface TxnLine { id: number; owner: string; at: number; item: string; typeId?: number; variant?: import('../logic/pictures.js').PicVariant; quantity: number; unitPrice: number; buy: boolean; place: string | null; client: string | null }
export interface WalletModel {
  balances: readonly BalanceLine[];
  /** A corporation is in scope, so the first column of the balances is `Owner` (the Journal and Transactions keep `Character`). */
  corpHeader?: boolean;
  journal: readonly JournalLine[];
  transactions: readonly TxnLine[];
  /** The time the note says Assets has read the journal since; null = no note. */
  since: number | null;
  time: TimeOpts;
  /** The lines that pass the page's filter of each sub-tab; null or absent: no filter. */
  passJournal?: ReadonlySet<JournalLine> | null;
  passTransactions?: ReadonlySet<TxnLine> | null;
}
export interface WalletHost {
  announce?(text: string): void;
  onCopy?(text: string, rows: number): void;
  /** The sub-tab changed (the page may keep it). */
  onTab?(t: WalletTab): void;
  /** The page's filter bar of each sub-tab: without it the view has no filter bar. */
  filters?: Readonly<Record<WalletTab, TabFilterUi>>;
}
export interface WalletView {
  render(m: WalletModel): void;
  tab(): WalletTab;
  setTab(t: WalletTab): void;
  /** The panel's contents were cleared by the shell (another tab opened): the next render puts the view back. */
  detach(): void;
  /** The page is torn down: both tables stop watching their viewports. */
  stop(): void;
  journal: Table;
  transactions: Table;
  /** The rows each sheet shows, in its order (the CSV of This view). */
  shownJournal(): readonly JournalLine[];
  shownTransactions(): readonly TxnLine[];
}

// ---- columns ------------------------------------------------------------------------------------------------------------------------
type JKey = keyof typeof S32.journalColumns;
type TKey = keyof typeof S32.txnColumns;
const J_ORDER: readonly JKey[] = ['time', 'character', 'type', 'amount', 'balance', 'description', 'reason'];
const T_ORDER: readonly TKey[] = ['time', 'character', 'item', 'quantity', 'unitPrice', 'total', 'kind', 'place', 'client'];
// Every floor holds its heading with the sort mark; a sheet narrower than its floors scrolls sideways (minWidthOf). The Journal fits a page of 1228 px (the main window at its default size) beside a
// scrollbar; Transactions scrolls even at 1280 px.
const J_TRACKS: Record<JKey, string> = { time: '96px', character: 'minmax(99px,.9fr)', type: 'minmax(136px,1.1fr)', amount: '92px', balance: '92px', description: 'minmax(100px,1.7fr)', reason: 'minmax(64px,.7fr)' };
const T_TRACKS: Record<TKey, string> = {
  time: '96px', character: 'minmax(104px,.9fr)', item: 'minmax(132px,1.3fr)', quantity: '84px', unitPrice: '92px', total: '84px', kind: '48px', place: 'minmax(110px,1.6fr)', client: 'minmax(88px,.9fr)',
};
const J_NUM: ReadonlySet<string> = new Set(['amount', 'balance']);
const T_NUM: ReadonlySet<string> = new Set(['quantity', 'unitPrice', 'total']);
const J_KEEP: ReadonlySet<string> = new Set(['time', 'amount']);
const T_KEEP: ReadonlySet<string> = new Set(['time', 'item', 'total']);
export const journalColumns = (t: TimeOpts): TCol[] => J_ORDER.map((k) => ({ id: k, label: k === 'time' ? header(S32.journalColumns[k], t.basis) : S32.journalColumns[k], num: J_NUM.has(k), keep: J_KEEP.has(k), track: J_TRACKS[k] }));
export const txnColumns = (t: TimeOpts): TCol[] => T_ORDER.map((k) => ({ id: k, label: k === 'time' ? header(S32.txnColumns[k], t.basis) : S32.txnColumns[k], num: T_NUM.has(k), keep: T_KEEP.has(k), icon: k === 'item', track: T_TRACKS[k] }));
/** The default sort of both sub-tabs: newest first. */
export const WALLET_SORT: TSort[] = [{ col: 'time', dir: 'desc' }];

const journalValue = (k: JKey, j: JournalLine): string | number | null => {
  switch (k) {
    case 'time': return j.at; case 'character': return j.owner; case 'type': return writtenOut(j.refType); case 'amount': return j.amount; case 'balance': return j.balance;
    case 'description': return j.description; case 'reason': return j.reason;
  }
};
const txnTotal = (x: TxnLine): number => x.quantity * x.unitPrice;
const txnKind = (x: TxnLine): string => (x.buy ? S30.kind.buy : S30.kind.sell);
const txnValue = (k: TKey, x: TxnLine): string | number | null => {
  switch (k) {
    case 'time': return x.at; case 'character': return x.owner; case 'item': return x.item; case 'quantity': return x.quantity; case 'unitPrice': return x.unitPrice; case 'total': return txnTotal(x);
    case 'kind': return txnKind(x); case 'place': return x.place; case 'client': return x.client;
  }
};
/** The characters by name, then the corporation divisions by corporation and division. */
const balanceOrder = (x: BalanceLine, y: BalanceLine): number => (x.corp === undefined ? (y.corp === undefined ? x.owner.localeCompare(y.owner) : -1)
  : y.corp === undefined ? 1 : x.corp.rank - y.corp.rank || x.corp.division - y.corp.division);
const tieOf = (a: { id: number; owner: string }, b: { id: number; owner: string }): number => a.id - b.id || a.owner.localeCompare(b.owner);
export const sortJournal = (rows: readonly JournalLine[], keys: readonly TSort[]): JournalLine[] => sortRows(rows, keys, (c, j) => journalValue(c as JKey, j), tieOf);
export const sortTransactions = (rows: readonly TxnLine[], keys: readonly TSort[]): TxnLine[] => sortRows(rows, keys, (c, x) => txnValue(c as TKey, x), tieOf);

/** A signed ISK figure: `+4.0 M`, `−97.1 k` (U+2212), the full figure with the sign in the title; zero has no sign. */
export function signedIsk(n: number | null): TCell {
  if (n === null) return dashCell();
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return { text: `${sign}${fmtIsk(Math.abs(n))}`, title: `${sign}${fmtIskFull(Math.abs(n))}` };
}
const optText = (s: string | null): TCell => (s === null || s === '' ? dashCell() : tipCell(s));
export function journalCells(j: JournalLine, t: TimeOpts): TCell[] {
  return [timeCell(j.at, t), tipCell(j.owner), tipCell(writtenOut(j.refType)), signedIsk(j.amount), iskCell(j.balance), optText(j.description), optText(j.reason)];
}
export function txnCells(x: TxnLine, t: TimeOpts): TCell[] {
  return [timeCell(x.at, t), tipCell(x.owner), withPic(tipCell(x.item), x.typeId, x.variant), intCell(x.quantity), iskCell(x.unitPrice), iskCell(txnTotal(x)), textCell(txnKind(x)), optText(x.place), optText(x.client)];
}

// ---- the view -----------------------------------------------------------------------------------------------------------------------
interface Sheet<T> { table: Table; sort: TSort[]; shown: T[]; basis: TimeOpts['basis'] | null }

export function createWalletView<D extends DocLike>(doc: D, main: any, host: WalletHost = {}): WalletView {
  let model: WalletModel | null = null;
  let tab: WalletTab = 'journal';
  let laidOut = '';
  let attached = false;
  /** True while a filter hides every entry of the open sub-tab: the no-match block stands in for the table. */
  let noMatch = false;
  const NOW0: TimeOpts = { basis: 'local', now: 0, timeZone: 'UTC' };

  function sheet<T>(label: string, cols: (t: TimeOpts) => TCol[], numeric: ReadonlySet<string>, sorter: (rows: readonly T[], keys: readonly TSort[]) => T[]): Sheet<T> & { paint(rows: readonly T[], t: TimeOpts, cells: (x: T, t: TimeOpts) => TCell[]): void } {
    const s: Sheet<T> = { table: undefined as never, sort: [...WALLET_SORT], shown: [], basis: null };
    let last: { rows: readonly T[]; t: TimeOpts; cells: (x: T, t: TimeOpts) => TCell[] } | null = null;
    const paint = (rows: readonly T[], t: TimeOpts, cells: (x: T, t: TimeOpts) => TCell[]): void => {
      last = { rows, t, cells };
      s.shown = sorter(rows, s.sort);
      if (t.basis !== s.basis) { s.basis = t.basis; s.table.setColumns(cols(t)); }
      s.table.setSort(s.sort);
      s.table.setData(s.shown.length, (i) => cells(s.shown[i]!, t));
    };
    s.table = createTable(doc, {
      onSort(col, additive) { s.sort = nextSort(s.sort, col, additive, numeric.has(col) || col === 'time'); s.table.setSort(s.sort); if (last) paint(last.rows, last.t, last.cells); layout(); },
      onCopy: (text, rows) => host.onCopy?.(text, rows),
      announce: (m) => host.announce?.(m),
    }, { label, columns: cols(NOW0), sort: s.sort });
    return Object.assign(s, { paint });
  }
  const journal = sheet<JournalLine>(S32.tabs.journal, journalColumns, J_NUM, sortJournal);
  const txns = sheet<TxnLine>(S32.tabs.transactions, txnColumns, T_NUM, sortTransactions);

  // balances
  const sideH = el(doc, 'div', { class: 'as-side-h' }, [S32.balances]);
  const thead = el(doc, 'thead', {});
  const tbody = el(doc, 'tbody', {});
  const tfoot = el(doc, 'tfoot', {});
  const side = el(doc, 'div', { class: 'as-side' }, [sideH, el(doc, 'table', { class: 'as-tbl' }, [thead, tbody, tfoot])]);
  function paintBalances(m: WalletModel): void {
    const t = m.time;
    clear(thead); clear(tbody); clear(tfoot);
    thead.appendChild(el(doc, 'tr', {}, [
      el(doc, 'th', { scope: 'col' }, [m.corpHeader === true ? S32.balanceColumns.owner : S32.balanceColumns.character]), el(doc, 'th', { scope: 'col', 'data-num': true }, [S32.balanceColumns.balance]),
      el(doc, 'th', { scope: 'col' }, [header(S32.balanceColumns.updated, t.basis)]),
    ]));
    for (const b of [...m.balances].sort(balanceOrder)) {
      let name: any;
      if (b.ownerSince === null) name = el(doc, 'td', {}, [b.owner]);
      else {
        const when = inSentence(b.ownerSince, t);
        name = el(doc, 'td', { title: S38.ownerNote(when) }, [el(doc, 'span', { class: 'as-attn', 'aria-hidden': 'true' }, [S38.ownerMark]), b.owner, el(doc, 'span', { class: 'as-sr' }, [S38.ownerHidden(when)])]);
      }
      tbody.appendChild(el(doc, 'tr', {}, [name, el(doc, 'td', { 'data-num': true, title: fmtIskFull(b.balance) }, [fmtIsk(b.balance)]), el(doc, 'td', {}, [timeEl(doc, b.asOf, t)])]));
    }
    const sum = m.balances.reduce((s, b) => s + b.balance, 0);
    tfoot.appendChild(el(doc, 'tr', { class: 'as-tot' }, [
      el(doc, 'th', { scope: 'row', class: 'as-rh' }, [S32.total]), el(doc, 'td', { 'data-num': true, title: fmtIskFull(sum) }, [fmtIsk(sum)]), el(doc, 'td', {}, [S06.cell.none]),
    ]));
  }

  // sub-tabs
  const stabs = WALLET_TABS.map((k) => el(doc, 'button', { type: 'button', class: 'as-stab', role: 'tab', 'aria-selected': 'false', tabindex: '-1', onclick: () => setTab(k, true) }, [S32.tabs[k]]));
  const stabList = el(doc, 'div', { class: 'as-stabs', role: 'tablist', 'aria-label': S32.tabsLabel }, stabs);
  stabList.addEventListener('keydown', (e: any) => {
    const at = WALLET_TABS.indexOf(tab), n = WALLET_TABS.length;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % n : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (at + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(WALLET_TABS[to]!, true);
    stabs[to]!.focus();
  });
  const panel = el(doc, 'div', { class: 'as-pane', role: 'tabpanel', 'aria-label': S32.tabs.journal });
  const split = el(doc, 'div', { class: 'as-split' }, [side, el(doc, 'div', { class: 'as-pane' }, [stabList, panel])]);
  const empty = el(doc, 'div', { class: 'as-empty' }, [icon(doc, 'wallet'), el(doc, 'p', {}, [S32.empty])]);
  const note = el(doc, 'p', { class: 'as-note' });
  const foot = el(doc, 'div', { class: 'as-foot' }, [note]);

  function paintTabs(): void {
    WALLET_TABS.forEach((k, i) => { stabs[i]!.setAttribute('aria-selected', k === tab ? 'true' : 'false'); stabs[i]!.setAttribute('tabindex', k === tab ? '0' : '-1'); });
    panel.setAttribute('aria-label', S32.tabs[tab]);
  }
  function paintNote(m: WalletModel): void {
    clear(note);
    if (m.since === null) return;
    note.appendChild(doc.createTextNode(tab === 'transactions' ? S32.noteLeadTxn : S32.noteLead));
    note.appendChild(timeEl(doc, m.since, m.time));
    note.appendChild(doc.createTextNode(`${m.time.basis === 'utc' ? S32.noteUtc : ''}${S32.noteEnd}`));
  }
  function paintSheet(): void {
    const m = model;
    if (!m) return;
    const ui = host.filters?.[tab];
    if (tab === 'journal') {
      const pass = m.passJournal ?? null;
      journal.paint(pass ? m.journal.filter((x) => pass.has(x)) : m.journal, m.time, journalCells);
      noMatch = pass !== null && journal.shown.length === 0 && m.journal.length > 0;
      ui?.setCount(journal.shown.length, m.journal.length);
    } else {
      const pass = m.passTransactions ?? null;
      txns.paint(pass ? m.transactions.filter((x) => pass.has(x)) : m.transactions, m.time, txnCells);
      noMatch = pass !== null && txns.shown.length === 0 && m.transactions.length > 0;
      ui?.setCount(txns.shown.length, m.transactions.length);
    }
  }
  /** The children of the panel, in board order; rebuilt only when something appears or goes (a refresh must not move the table and lose its focus). */
  function layout(): void {
    const m = model;
    if (!m) return;
    const count = tab === 'journal' ? journal.shown.length : txns.shown.length;
    const ui = host.filters?.[tab];
    const chips = ui?.hasFilters === true;
    const kind = `${tab}${noMatch ? `m${ui!.activeCount}` : count === 0 ? 'e' : 't'}${m.since !== null ? 'n' : ''}${chips ? 'F' : ''}`;
    if (!attached) { clear(main); main.appendChild(split); attached = true; laidOut = ''; }
    if (kind === laidOut) return;
    laidOut = kind;
    clear(panel);
    if (ui) panel.appendChild(ui.viewbar);
    if (chips) panel.appendChild(ui!.filters);
    panel.appendChild(noMatch ? createNoMatch(doc, { filters: ui!.activeCount, search: false, onClearFilters: () => ui!.clearFilters() }).root : count === 0 ? empty : (tab === 'journal' ? journal : txns).table.root);
    if (m.since !== null) panel.appendChild(foot);
  }
  function setTab(t: WalletTab, user = false): void {
    if (t === tab && !user) return;
    tab = t;
    paintTabs();
    if (model) paintNote(model); // the note names what the tab holds (journal, transactions)
    paintSheet();
    layout();
    if (user) host.onTab?.(t);
  }

  paintTabs();
  return {
    journal: journal.table, transactions: txns.table, tab: () => tab, setTab: (t) => setTab(t),
    shownJournal: () => journal.shown, shownTransactions: () => txns.shown,
    detach() { attached = false; },
    stop() { journal.table.stop(); txns.table.stop(); },
    render(m) { model = m; paintBalances(m); paintNote(m); paintSheet(); layout(); },
  };
}
