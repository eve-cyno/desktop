// The Contracts tab: the contracts the characters in scope issued, in a page-side table of fourteen columns (view/table.ts,
// scrolls sideways; under 480 px it shows Type, Status and Title and does not scroll) with a filter (Outstanding, Finished, All) and the 30-day note. The view owns the filter and the sort; the page gives it the rows and the time basis.
// Read-only. Opening a row (Enter, double click) shows its items in the details panel (aside.as-detail, a child of the shell's .as-body after .as-main; a full-width sheet in
// the narrow layout, by CSS): the contract title as heading, `Loading items…` while the read is none, You give and You ask for, or the error line
// (also for a gone contract). The page reads the items and calls `setDetail`; the view owns the panel. Types and statuses are written out; a word this view does not know is shown as sent.
//
//   .as-main[role=tabpanel]            (the shell's panel; the view fills it)
//     .as-stabs[role=tablist] > button.as-stab[role=tab]*   Characters, Corporation (only when the model has a Corporation list; the selected tab has aria-controls)
//     .as-pane[role=tabpanel aria-labelledby]   holds everything below when the row is there; without the row the parts sit in .as-main
//     .as-viewbar > .as-seg[role=radiogroup] > button[role=radio]*
//     .as-grid.as-hs | .as-empty       the table, or the empty text when no contract passes the filter
//     .as-foot > p.as-note*            the 30-day note, then (only while an expired outstanding contract is listed) the delete-it-in-the-game line
import { el, icon, clear, type DocLike } from './dom.js';
import { NARROW_PX } from './layout.js';
import { picFor } from './icons.js';
import type { PicVariant } from '../logic/pictures.js';
import { createTable, nextSort, sortRows, dashCell, tipCell, iskCell, ownerCell, relCell, textCell, timeCell, type Table, type TCell, type TCol, type TSort } from './table.js';
import { header, fmtInt, fmtIn, fmtIskFull, fmtVolume, writtenOut, type TimeOpts } from '../logic/format.js';
import { S12, S33, S33_CORP, S33_M2, reasonText } from '../strings.js';
import { shownPrice } from '../logic/contract-price.js';

export type ContractsFilter = 'outstanding' | 'finished' | 'all';
export const CONTRACT_FILTERS: readonly ContractsFilter[] = ['outstanding', 'finished', 'all'];
/** ESI's statuses of a contract that is still open. */
const OPEN: ReadonlySet<string> = new Set(['outstanding', 'in_progress']);

/** One contract, ready to show. `type` and `status` are ESI's words. A missing value is null. */
export interface ContractLine {
  id: number; type: string; status: string; title: string | null; issuer: string; assignee: string | null;
  price: number | null; /** An auction's buyout (what Worth counts when it is above 0); optional, null = none. */ buyout?: number | null; reward: number | null; collateral: number | null; volume: number | null;
  issuedAt: number | null; expiresAt: number | null; from: string | null; to: string | null; owner: string;
  /** When the owner's data is from, for a character that needs re-authorising; null for a healthy one. */
  ownerSince: number | null;
}
/** One item of an opened contract. `copy`: ESI's raw quantity says it is a blueprint copy. */
export interface ItemLine { name: string; quantity: number; copy: boolean; /** the type and kind of picture; absent: no picture */ typeId?: number; variant?: PicVariant }
/** What the panel shows: `none` is not read yet (loading), `error` is asked again later, `gone` is not listed by ESI any more. `give` is what the character whose read is shown hands over, `ask` what it asks for or receives (the page swaps the issuer's sides for an assignee). */
export interface ContractDetail { id: number; title: string; state: 'none' | 'ok' | 'error' | 'gone'; note: string | null; give: readonly ItemLine[]; ask: readonly ItemLine[] }
/** The sub-tabs: the characters' own contracts, and the contracts a corporation issued that sit on a listed character's list. */
export type ContractsSub = 'characters' | 'corporation';
export const CONTRACT_SUBS: readonly ContractsSub[] = ['characters', 'corporation'];
/** `corp` is the Corporation list; a model without it draws no sub-tab row (the Characters list alone). */
export interface ContractsModel { rows: readonly ContractLine[]; corp?: readonly ContractLine[]; time: TimeOpts }
export interface ContractsHost {
  announce?(text: string): void;
  onCopy?(text: string, rows: number): void;
  /** The filter changed (the page may keep it). */
  onFilter?(f: ContractsFilter): void;
  /** A sub-tab was chosen by the user (the page may keep it). */
  onSub?(s: ContractsSub): void;
  /** A row was opened (the panel is up, loading): the page reads its items and calls `setDetail`. */
  onOpen?(c: ContractLine): void;
  /** The panel was closed by the user (Back, Close details, Esc). */
  onCloseDetail?(): void;
}
export interface ContractsView {
  render(m: ContractsModel): void;
  filter(): ContractsFilter;
  setFilter(f: ContractsFilter): void;
  /** The open sub-tab; the filter (Show) is shared by both. */
  sub(): ContractsSub;
  setSub(s: ContractsSub): void;
  /** Draws the panel of the contract that is open (ignored when none is open or another one is). */
  setDetail(d: ContractDetail): void;
  /** The id of the contract whose panel is open, or null. */
  detailId(): number | null;
  /** The panel's contents were cleared by the shell (another tab opened): the next render puts the view back. */
  detach(): void;
  /** The page is torn down: the table stops watching its viewport. */
  stop(): void;
  table: Table;
  /** The rows the table shows, in its order (the CSV of This view). */
  shownLines(): readonly ContractLine[];
}

type ColKey = keyof typeof S33.columns;
const ORDER: readonly ColKey[] = ['type', 'status', 'title', 'issuer', 'assignee', 'price', 'reward', 'collateral', 'volume', 'issued', 'expires', 'from', 'to', 'owner'];
// Narrower than the design (1700 px) on purpose (Type, Status, Collateral and Volume are wide enough for their own text at 1280 px): at 1280 px EXPIRES, FROM, TO and OWNER sat behind a sideways scroll and Owner is the column two characters need.
// The row also pays 12 px of gap between the 14 columns and 12 px of padding on each side: the minimum width below is the tracks (1295 px, Issued wide enough for `Issued (UTC)` with the sort mark, Title, From and To at about 18 characters and Issuer and Assignee at about 14) plus those 180 px. Below it the table scrolls sideways.
const TRACKS: Record<ColKey, string> = {
  type: '92px', status: '84px', title: 'minmax(126px,1fr)', issuer: 'minmax(98px,.8fr)', assignee: 'minmax(98px,.8fr)', price: '64px', reward: '64px', collateral: '91px', volume: '80px', issued: '106px',
  expires: '72px', from: 'minmax(126px,1fr)', to: 'minmax(126px,1fr)', owner: '68px',
};
const NUM: ReadonlySet<string> = new Set(['price', 'reward', 'collateral', 'volume']);
/** The columns the narrow layout (container under 480 px) keeps: Type, Status and Title; the rest is in the details pane. */
const KEEP: ReadonlySet<string> = new Set(['type', 'status', 'title']);
/** The narrow tracks (`--as-cols-n`), in the order of the kept columns: Type and Status as wide as on the wide table, Title takes the rest. */
export const CONTRACTS_NARROW_TRACKS = `${TRACKS.type} ${TRACKS.status} minmax(0,1fr)`;
export const contractColumns = (t: TimeOpts): TCol[] => ORDER.map((k) => ({ id: k, label: k === 'issued' ? header(S33.columns[k], t.basis) : S33.columns[k], num: NUM.has(k), keep: KEEP.has(k), track: TRACKS[k] }));
/** The default sort: newest first. */
export const CONTRACTS_SORT: TSort[] = [{ col: 'issued', dir: 'desc' }];

const typeName = (t: string): string => (Object.prototype.hasOwnProperty.call(S33.type, t) ? S33.type[t as keyof typeof S33.type] : S33.type.unknown);
/** The heading of an opened contract: its title, or its type when it has none. */
export const contractTitle = (c: Pick<ContractLine, 'title' | 'type'>): string => c.title ?? typeName(c.type);
export const statusName = (s: string): string => writtenOut(s);
/** Open = outstanding or in progress. An expired `outstanding` contract stays open: ESI keeps it outstanding and it holds its items until the issuer deletes it in the game. */
export const isOutstanding = (c: ContractLine, _now: number): boolean => OPEN.has(c.status);
/** An `outstanding` contract past its expiry reads Expired. An in-progress one runs on days-to-complete from acceptance, so its date_expired does not end it. */
const isExpired = (c: ContractLine, now: number): boolean => c.status === 'outstanding' && c.expiresAt !== null && c.expiresAt <= now;
const statusOf = (c: ContractLine, now: number): string => (isExpired(c, now) ? S33.expiredStatus : statusName(c.status));

function valueOf(k: ColKey, c: ContractLine, now: number): string | number | null {
  switch (k) {
    case 'type': return typeName(c.type); case 'status': return statusOf(c, now); case 'title': return c.title; case 'issuer': return c.issuer; case 'assignee': return c.assignee;
    case 'price': return shownPrice(c); case 'reward': return c.reward; case 'collateral': return c.collateral; case 'volume': return c.volume; case 'issued': return c.issuedAt;
    case 'expires': return c.expiresAt; case 'from': return c.from; case 'to': return c.to; case 'owner': return c.owner;
  }
}
export const sortContracts = (rows: readonly ContractLine[], keys: readonly TSort[], now: number): ContractLine[] => sortRows(rows, keys, (c, r) => valueOf(c as ColKey, r, now), (a, b) => a.id - b.id);

/** Price: an outstanding auction with a buyout shows it, the buyout and the starting bid in the title. A finished auction shows the ESI price, its starting bid: the plugin does not read bids, so no sale price. A finished item exchange has a fixed price, shown plain. */
function priceCell(c: ContractLine): TCell {
  const p = shownPrice(c);
  const cell = iskCell(p);
  if (p !== c.price && p !== null && c.price !== null) cell.title = S33.auctionPrice(fmtIskFull(p), fmtIskFull(c.price));
  else if (p !== null && p > 0 && !OPEN.has(c.status) && c.type === 'auction') cell.title = `${fmtIskFull(p)} · ${S33.startingBidNotSale}`;
  return cell;
}
const optText = (s: string | null): TCell => (s === null || s === '' ? dashCell() : tipCell(s));
/** Reward and collateral: ESI sends 0 where a contract has none; that is a dash. */
const optIsk = (n: number | null): TCell => (n === null || n === 0 ? dashCell() : iskCell(n));
/** In Expires, an in-progress contract shows a dash: its date_expired is the offer's, and the time left to deliver is not in the line. */
export function cellsOf(c: ContractLine, t: TimeOpts): TCell[] {
  return [
    textCell(typeName(c.type)), textCell(statusOf(c, t.now)), optText(c.title), tipCell(c.issuer), optText(c.assignee), priceCell(c), optIsk(c.reward), optIsk(c.collateral),
    c.volume === null ? dashCell() : textCell(fmtVolume(c.volume)), timeCell(c.issuedAt, t),
    c.expiresAt === null || c.status === 'in_progress' ? dashCell() : relCell(c.expiresAt <= t.now ? S33.expired : fmtIn(c.expiresAt, t.now), c.expiresAt, t), optText(c.from), optText(c.to), ownerCell(c.owner, c.ownerSince, t),
  ];
}

/** The stored note of a failed items read (`ESI error 503`, or the codes `timeout`, `malformed answer`, `store error`) as the words of reasonText; never a raw code. */
function noteText(note: string | null): string {
  if (note === null || note === '') return 'ESI error';
  if (note === 'timeout') return reasonText('timeout', null);
  if (/^malformed/i.test(note)) return reasonText('internal', note);
  if (note === 'store error') return reasonText('store', null);
  return note;
}
export function createContractsView<D extends DocLike>(doc: D, main: any, host: ContractsHost = {}): ContractsView {
  let model: ContractsModel | null = null;
  let filter: ContractsFilter = 'outstanding';
  let sort: TSort[] = [...CONTRACTS_SORT];
  let shown: ContractLine[] = [];
  let laidOut = '';
  let sub: ContractsSub = 'characters';
  let colsBasis: TimeOpts['basis'] | null = null;

  const table = createTable(doc, {
    onSort(col, additive) { sort = nextSort(sort, col, additive, NUM.has(col) || col === 'issued' || col === 'expires'); table.setSort(sort); paintRows(); },
    onCopy: (text, rows) => host.onCopy?.(text, rows),
    announce: (t) => host.announce?.(t),
    onOpen: (i) => { const c = shown[i]; if (c) openDetail(c); },
  }, { label: S33.gridLabel, columns: contractColumns({ basis: 'local', now: 0, timeZone: 'UTC' }), sort, narrowTracks: CONTRACTS_NARROW_TRACKS });

  const radios = CONTRACT_FILTERS.map((f) => el(doc, 'button', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', onclick: () => setFilter(f, true) }, [S33.filters[f]]));
  const seg = el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-label': S33.viewLabel }, radios);
  seg.addEventListener('keydown', (e: any) => {
    const at = CONTRACT_FILTERS.indexOf(filter), n = CONTRACT_FILTERS.length;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % n : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (at + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setFilter(CONTRACT_FILTERS[to]!, true);
    radios[to]!.focus();
  });
  const viewbar = el(doc, 'div', { class: 'as-viewbar' }, [seg]);
  const stabs = CONTRACT_SUBS.map((k) => el(doc, 'button', { type: 'button', class: 'as-stab', role: 'tab', id: `as-ct-tab-${k}`, 'aria-selected': 'false', tabindex: '-1', onclick: () => setSub(k, true) }, [S33_CORP.tabs[k]]));
  const stabList = el(doc, 'div', { class: 'as-stabs', role: 'tablist', 'aria-label': S33_CORP.tabsLabel }, stabs);
  // with the sub-tab row, the Show bar, the list and the foot sit in the sub-tab's panel; without the row they sit in the shell's panel
  const subPanel = el(doc, 'div', { class: 'as-pane', role: 'tabpanel', id: 'as-ct-panel' });
  stabList.addEventListener('keydown', (e: any) => {
    const at = CONTRACT_SUBS.indexOf(sub), n = CONTRACT_SUBS.length;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % n : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (at + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setSub(CONTRACT_SUBS[to]!, true);
    stabs[to]!.focus();
  });
  const corpEmpty = el(doc, 'div', { class: 'as-empty' }, [el(doc, 'p', {}, [S33_CORP.empty])]);
  const corpFoot = el(doc, 'div', { class: 'as-foot' }, [el(doc, 'p', { class: 'as-note' }, [S33_CORP.note]), el(doc, 'p', { class: 'as-note' }, [S33.note])]);
  const empty = el(doc, 'div', { class: 'as-empty' }, [icon(doc, 'contracts'), el(doc, 'p', {}, [S33.empty])]);
  const expiredNote = el(doc, 'p', { class: 'as-note' }, [S33.expiredNote]);
  const foot = el(doc, 'div', { class: 'as-foot' }, [el(doc, 'p', { class: 'as-note' }, [S33.note])]);

  // ---- the items panel ------------------------------------------------------------------------------------------------------
  let panel: any = null, openId: number | null = null, opener: any = null, openLine: ContractLine | null = null;
  const itemList = (items: readonly ItemLine[]): any => el(doc, 'ul', { class: 'as-sect-l' }, items.map((it) => el(doc, 'li', {}, [
    el(doc, 'span', {}, it.copy ? [picFor(doc, it.typeId, it.variant), it.name, el(doc, 'small', {}, [S33_M2.copy])] : [picFor(doc, it.typeId, it.variant), it.name]), el(doc, 'span', {}, [fmtInt(it.quantity)]),
  ])));
  const itemSection = (head: string, items: readonly ItemLine[]): any => el(doc, 'section', {}, [el(doc, 'h4', { class: 'as-sect-h' }, [head]), itemList(items)]);
  function sectsOf(d: ContractDetail): any[] {
    if (d.state === 'none') return [el(doc, 'p', { class: 'as-st' }, [icon(doc, 'sync'), S33_M2.loading])];
    if (d.state === 'error' || d.state === 'gone') {
      const text = d.state === 'gone' ? (d.note === 'refused' || d.note === 'ESI error 403' ? S33_M2.refused : S33_M2.gone) : S33_M2.unreadable(noteText(d.note));
      return [el(doc, 'p', { class: 'as-st', 'data-tone': 'warn' }, [icon(doc, 'alert'), el(doc, 'span', {}, [text])])];
    }
    if (d.give.length === 0 && d.ask.length === 0) return [el(doc, 'p', { class: 'as-st' }, [S33_M2.empty])];
    return [...(d.give.length > 0 ? [itemSection(S33_M2.give, d.give)] : []), ...(d.ask.length > 0 ? [itemSection(S33_M2.ask, d.ask)] : [])];
  }
  /** The columns the narrow table does not keep, as a list: the column name (the table's own heading), then the text of the cell (its title when the cell is cut). */
  function fieldsOf(c: ContractLine, t: TimeOpts): any {
    const cells = cellsOf(c, t);
    const items: any[] = [];
    contractColumns(t).forEach((col, i) => {
      if (KEEP.has(col.id)) return;
      const cell = cells[i]!;
      // the cell's own drawing where it has one (the mark and hidden text of an owner that needs re-authorising, the <time> of Issued): below 480 px the Owner column is hidden, so the sheet carries them
      const dd = el(doc, 'dd', { title: cell.title ?? null }, cell.fill ? [] : [cell.text]);
      cell.fill?.(dd, doc);
      items.push(el(doc, 'dt', {}, [col.label]), dd);
    });
    return el(doc, 'dl', { class: 'as-cfields' }, items);
  }
  function buildPanel(d: ContractDetail): any {
    const back = el(doc, 'button', { type: 'button', class: 'as-btn sm as-back', onclick: () => closeDetail(true) }, [icon(doc, 'back'), S12.back]);
    const x = el(doc, 'button', { type: 'button', class: 'as-ib as-detail-x', 'aria-label': S12.close, onclick: () => closeDetail(true) }, [icon(doc, 'close')]);
    // narrow (container under 480 px): the table keeps Type, Status and Title, so the sheet lists the other eleven columns above the items; the wide panel is unchanged
    const bw = (main.parentNode as { clientWidth?: number } | null)?.clientWidth;
    const narrow = typeof bw === 'number' && bw > 0 && bw < NARROW_PX;
    const sects = el(doc, 'div', { class: 'as-sects' }, [...(narrow && openLine && model ? [fieldsOf(openLine, model.time)] : []), ...sectsOf(d)]);
    const a = el(doc, 'aside', { class: 'as-detail', 'aria-label': d.title }, [el(doc, 'div', { class: 'as-detail-h' }, [back, el(doc, 'h2', {}, [d.title]), x]), sects]);
    a.addEventListener('keydown', (e: any) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault?.(); e.stopPropagation?.();
      closeDetail(true);
    });
    return a;
  }
  function paintDetail(d: ContractDetail): void {
    const was = panel;
    const hadFocus = was?.contains?.((doc as any).activeElement) === true;
    panel = buildPanel(d);
    const body = main.parentNode;
    if (!body) return;
    if (was?.parentNode) { body.insertBefore(panel, was); was.remove(); } else body.appendChild(panel);
    // narrow (container under 480 px): the sheet hides Close details by CSS, so the focus goes to Back
    const narrow = typeof body.clientWidth === 'number' && body.clientWidth > 0 && body.clientWidth < NARROW_PX;
    if (!was || hadFocus) (narrow ? panel.childNodes[0].childNodes[0] : panel.childNodes[0].childNodes[2]).focus?.();
  }
  function openDetail(c: ContractLine): void {
    if (openId === null) opener = (doc as any).activeElement ?? null;
    openId = c.id; openLine = c;
    paintDetail({ id: c.id, title: contractTitle(c), state: 'none', note: null, give: [], ask: [] });
    host.onOpen?.(c);
  }
  function closeDetail(byUser: boolean): void {
    if (openId === null) return;
    panel?.remove();
    panel = null; openId = null; openLine = null;
    const back = opener;
    opener = null;
    if (byUser) { back?.focus?.(); host.onCloseDetail?.(); }
  }

  function paintRadios(): void {
    CONTRACT_FILTERS.forEach((f, i) => { radios[i]!.setAttribute('aria-checked', f === filter ? 'true' : 'false'); radios[i]!.setAttribute('tabindex', f === filter ? '0' : '-1'); });
  }
  function paintSubs(): void {
    CONTRACT_SUBS.forEach((k, i) => { stabs[i]!.setAttribute('aria-selected', k === sub ? 'true' : 'false'); stabs[i]!.setAttribute('tabindex', k === sub ? '0' : '-1'); if (k === sub) stabs[i]!.setAttribute('aria-controls', 'as-ct-panel'); else stabs[i]!.removeAttribute('aria-controls'); });
    subPanel.setAttribute('aria-labelledby', `as-ct-tab-${sub}`);
  }
  function paintRows(): void {
    const m = model;
    if (!m) return;
    const corp = sub === 'corporation' && m.corp !== undefined;
    const list = corp ? m.corp! : m.rows;
    const panelHadFocus = openId !== null && !list.some((c) => c.id === openId) && panel?.contains?.((doc as any).activeElement) === true;
    if (openId !== null && !list.some((c) => c.id === openId)) closeDetail(false);
    // the sheet shows the contract as the list has it now, not as it was when the row was opened (the page redraws the sheet every minute)
    if (openId !== null) openLine = list.find((c) => c.id === openId) ?? openLine;
    shown = sortContracts(list.filter((c) => filter === 'all' || isOutstanding(c, m.time.now) === (filter === 'outstanding')), sort, m.time.now);
    if (m.time.basis !== colsBasis) { colsBasis = m.time.basis; table.setColumns(contractColumns(m.time)); }
    table.setSort(sort);
    table.setData(shown.length, (i) => cellsOf(shown[i]!, m.time));
    paintFootNote(m.time.now);
    const refocus = (): void => { if (!panelHadFocus) return; if (shown.length > 0) table.focusCell(0, 0); else radios[CONTRACT_FILTERS.indexOf(filter)]?.focus?.(); }; // the panel that had the focus is gone with its contract: the grid, or the checked Show radio when no row is left
    const kind = `${corp ? 'c' : m.corp !== undefined ? 'p' : ''}${shown.length === 0 ? 'e' : 't'}`;
    if (kind === laidOut) { refocus(); return; }
    laidOut = kind;
    // the sub-tab row and the Show radios are kept nodes that the relayout takes out and puts back: a click on one keeps the focus on it
    const active = (doc as any).activeElement;
    const keepFocus = active && (stabList.contains?.(active) === true || viewbar.contains?.(active) === true) ? active : null;
    clear(main); clear(subPanel);
    if (m.corp !== undefined) { main.appendChild(stabList); main.appendChild(subPanel); }
    const into = m.corp !== undefined ? subPanel : main;
    into.appendChild(viewbar);
    into.appendChild(shown.length === 0 ? (corp ? corpEmpty : empty) : table.root);
    into.appendChild(corp ? corpFoot : foot);
    keepFocus?.focus?.();
    refocus();
  }
  function paintFootNote(now: number): void {
    const want = shown.some((c) => isExpired(c, now));
    const at = sub === 'corporation' && model?.corp !== undefined ? corpFoot : foot;
    if (expiredNote.parentNode && expiredNote.parentNode !== at) expiredNote.remove();
    if (want && !expiredNote.parentNode) at.appendChild(expiredNote);
    if (!want && expiredNote.parentNode) expiredNote.remove();
  }
  function setFilter(f: ContractsFilter, user = false): void {
    if (f === filter && !user) return;
    filter = f;
    paintRadios();
    paintRows();
    if (user) host.onFilter?.(f);
  }

  /** Another sub-tab: the panel of an open contract closes (the other list may not hold it), the sort and the filter stay. */
  function setSub(s: ContractsSub, user = false): void {
    if (s === sub && !user) return;
    const changed = s !== sub;
    sub = s;
    if (changed) closeDetail(false);
    paintSubs();
    paintRows();
    if (user) host.onSub?.(s);
  }

  paintRadios();
  paintSubs();
  return { table, sub: () => sub, setSub: (s) => setSub(s),
    detach() { laidOut = ''; closeDetail(false); },
    stop() { closeDetail(false); table.stop(); },
    setDetail(d) { if (openId === d.id) paintDetail(d); }, detailId: () => openId, render(m) { model = m; paintRows(); }, filter: () => filter, setFilter: (f) => setFilter(f), shownLines: () => shown };
}
