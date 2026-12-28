// The Stockpiles tab: the list of stockpiles beside one stockpile's table (Item, Target, Have, Missing,
// State), its summary line and its buttons. The view holds no counting rule and writes nothing: the page gives it lines (logic/stockpile.ts made them) and hears of
// the clicks. The scope button is hidden on this tab: the stockpile's own Characters field decides.
//
//   .as-split
//     .as-side   .as-side-h "Stockpiles" + `+ New stockpile`; ul.as-plist > li > button.as-pli[aria-current]
//     .as-pane   .as-viewbar (+ Add item, Copy shopping list, Export CSV, Edit stockpile, Delete stockpile); p.as-sum; the table or .as-empty
//                (no stockpile at all: .as-empty alone)
//
// The target cell: F2 or a double click turns it into `input.as-input.as-cedit`; Enter saves (a number of 0 or more, else the cell stays open and the page shows the
// message), Esc cancels, the focus goes back to the cell. While a cell is open a new model waits (it would draw the cell again under the user's hands).
import { el, icon, clear, type DocLike } from './dom.js';
import { createTable, nextSort, sortRows, tipCell, intCell, withPic, type Table, type TCell, type TCol, type TSort } from './table.js';
import { S34 } from '../strings.js';
import type { StockRow } from '../logic/stockpile.js';

export interface StockLine extends StockRow { name: string; variant?: import('../logic/pictures.js').PicVariant }
export type AlsoCount = 'jobs' | 'sell' | 'buy';
export interface StockSummary {
  /** The place names (empty: every place). */
  places: readonly string[];
  /** All characters, or the stockpile's own list: how many are listed now and how many of the saved ones are gone. */
  characters: { all: true } | { all: false; n: number; removed: number };
  multiplier: number;
  nearPct: number;
  also: readonly AlsoCount[];
}
export interface StockpilesModel {
  stockpiles: ReadonlyArray<{ id: number; name: string }>;
  /** The shown stockpile's id; null with no stockpile. */
  selected: number | null;
  summary: StockSummary | null;
  lines: readonly StockLine[];
}
export interface StockpilesHost {
  onSelect(id: number): void;
  onNew(): void;
  onAddItem(): void;
  onEdit(): void;
  onDelete(): void;
  /** Copy shopping list: runs inside the click. */
  onCopyList(): void;
  onExportCsv(): void;
  /** A target typed and accepted (a whole number of 0 or more). */
  onTarget(typeId: number, target: number): void;
  /** The edit shows (`text`) or clears (null) a message in the status line. */
  onTargetMessage(text: string | null): void;
  /** Ctrl+C in the table. */
  onCopy?(text: string, rows: number): void;
  announce?(text: string): void;
}
export interface StockpilesView {
  root: any;
  table: Table;
  setModel(m: StockpilesModel): void;
  /** The lines in the table's order. */
  shownLines(): readonly StockLine[];
  /** The type id of the row being edited, or null. */
  editing(): number | null;
  /** The panel's contents were cleared by the shell: the next model puts the view back. */
  detach(): void;
  stop(): void;
  /** An export is running: the in-pane Export CSV is disabled until it ends (and always while there are no lines). */
  setExporting(on: boolean): void;
  /** The buttons the page focuses or reads. */
  copyBtn: any;
  exportBtn: any;
}

type ColKey = 'item' | 'target' | 'have' | 'missing' | 'state';
const ORDER: readonly ColKey[] = ['item', 'target', 'have', 'missing', 'state'];
const TRACKS: Record<ColKey, string> = { item: 'minmax(150px,2fr)', target: '104px', have: '96px', missing: '96px', state: 'minmax(100px,1.1fr)' };
const KEEP: ReadonlySet<ColKey> = new Set(['item', 'target', 'missing']);
const NUM: ReadonlySet<ColKey> = new Set(['target', 'have', 'missing']);
export const STOCK_COLUMNS: readonly TCol[] = ORDER.map((k) => ({ id: k, label: S34.columns[k], num: NUM.has(k), keep: KEEP.has(k), icon: k === 'item', track: TRACKS[k] }));
/** The default sort: the most missing first. */
export const STOCK_SORT: TSort[] = [{ col: 'missing', dir: 'desc' }];

const STATE_ORDER = { below: 0, near: 1, at: 2 } as const;
const MARK = { below: { tone: 'bad', icon: 'below' }, near: { tone: 'warn', icon: 'near' }, at: { tone: 'ok', icon: 'check' } } as const;

function valueOf(k: ColKey, l: StockLine): string | number {
  switch (k) { case 'item': return l.name; case 'target': return l.target; case 'have': return l.have; case 'missing': return l.missing; case 'state': return STATE_ORDER[l.state]; }
}
export const sortStock = (rows: readonly StockLine[], keys: readonly TSort[]): StockLine[] => sortRows(rows, keys, (c, l) => valueOf(c as ColKey, l), () => 0); // equal keys keep the order the page gave (by name)

/** The number the user typed in a target cell, or null when it is not a whole number of 0 or more. */
export function parseTarget(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/** The Item cell of a stockpile line: its name and the picture of its type and kind. */
export const stockNameCell = (l: StockLine): TCell => withPic(tipCell(l.name), l.typeId, l.variant);

export function createStockpilesView<D extends DocLike>(doc: D, host: StockpilesHost): StockpilesView {
  let model: StockpilesModel = { stockpiles: [], selected: null, summary: null, lines: [] };
  let pending: StockpilesModel | null = null;
  let sort: TSort[] = [...STOCK_SORT];
  let shown: StockLine[] = [];
  let laidOut = '';
  let exporting = false;
  let edit: { typeId: number; text: string; invalid: boolean; input: any } | null = null;

  // ---- the table
  const table = createTable(doc, {
    onSort(col, additive) { sort = nextSort(sort, col, additive, col !== 'item'); table.setSort(sort); paintRows(); },
    onCopy: (text, rows) => host.onCopy?.(text, rows),
    announce: (t) => host.announce?.(t),
    onEdit(index) { const l = shown[index]; if (l) startEdit(l.typeId); },
  }, { label: S34.list, columns: STOCK_COLUMNS, sort });

  function targetCell(l: StockLine): TCell {
    if (edit === null || edit.typeId !== l.typeId) return intCell(l.target);
    const e = edit;
    return {
      text: String(l.target),
      fill(cell) {
        if (e.input) { cell.appendChild(e.input); return; } // the same node over every redraw (a scroll, a click in the table): the typed text and the caret stay
        const input = el(doc, 'input', { class: 'as-input as-cedit', value: e.text, inputmode: 'numeric', 'aria-label': S34.targetLabel(l.name), 'aria-invalid': e.invalid ? 'true' : null });
        input.value = e.text;
        input.addEventListener('input', () => { e.text = input.value; if (e.invalid) { e.invalid = false; input.removeAttribute('aria-invalid'); host.onTargetMessage(null); } });
        input.addEventListener('keydown', (ev: any) => {
          if (ev.key === 'Enter') { ev.preventDefault?.(); ev.stopPropagation?.(); commit(); }
          else if (ev.key === 'Escape') { ev.preventDefault?.(); ev.stopPropagation?.(); finish(); }
        });
        e.input = input;
        cell.appendChild(input);
      },
    };
  }
  function stateCell(l: StockLine): TCell {
    const m = MARK[l.state], label = S34.states[l.state];
    return { text: label, fill(cell) { cell.appendChild(el(doc, 'span', { class: 'as-st', 'data-tone': m.tone }, [icon(doc, m.icon), label])); } };
  }
  const cellsOf = (l: StockLine): TCell[] => [stockNameCell(l), targetCell(l), intCell(l.have), intCell(l.missing), stateCell(l)];

  function startEdit(typeId: number): void {
    if (edit !== null) return;
    const l = shown.find((x) => x.typeId === typeId);
    if (!l) return;
    edit = { typeId, text: String(l.target), invalid: false, input: null };
    table.setData(shown.length, (i) => cellsOf(shown[i]!));
    edit.input?.focus?.();
    edit.input?.select?.();
  }
  /** Closes the editor and hands the focus back to the target cell; a model that came meanwhile is drawn now. */
  function finish(): void {
    if (edit === null) return;
    const e = edit;
    edit = null;
    if (e.invalid) host.onTargetMessage(null);
    const at = shown.findIndex((x) => x.typeId === e.typeId);
    const next = pending;
    pending = null;
    if (next !== null) setModel(next); else paintRows();
    const now = at < 0 ? -1 : shown.findIndex((x) => x.typeId === e.typeId);
    if (now >= 0) table.focusCell(now, 1);
  }
  function commit(): void {
    if (edit === null) return;
    const n = parseTarget(edit.text);
    if (n === null) {
      edit.invalid = true;
      edit.input?.setAttribute('aria-invalid', 'true');
      host.onTargetMessage(S34.targetError);
      return;
    }
    const typeId = edit.typeId;
    // the value shows at once; the page writes and reads again
    model = { ...model, lines: model.lines.map((l) => (l.typeId === typeId ? { ...l, target: n } : l)) };
    finish();
    host.onTarget(typeId, n);
  }

  // ---- the frame
  const newBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => host.onNew() }, [S34.newStockpile]);
  const sideH = el(doc, 'div', { class: 'as-side-h' }, [S34.list, newBtn]);
  const plist = el(doc, 'ul', { class: 'as-plist' });
  const side = el(doc, 'div', { class: 'as-side' }, [sideH]);
  const addBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => host.onAddItem() }, [S34.addItem]);
  const copyBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { if (copyBtn.getAttribute('aria-disabled') !== 'true') host.onCopyList(); } }, [icon(doc, 'copy'), S34.copyList]);
  const exportBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { if (exportBtn.getAttribute('aria-disabled') !== 'true') host.onExportCsv(); } }, [icon(doc, 'export'), S34.exportCsv]);
  const editBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => host.onEdit() }, [icon(doc, 'pencil'), S34.edit]);
  const delBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm danger', onclick: () => host.onDelete() }, [S34.del]);
  const viewbar = el(doc, 'div', { class: 'as-viewbar' }, [addBtn, copyBtn, exportBtn, editBtn, delBtn]);
  const sum = el(doc, 'p', { class: 'as-sum' });
  const emptyAll = el(doc, 'div', { class: 'as-empty' }, [icon(doc, 'stockpiles'), el(doc, 'p', {}, [S34.empty])]);
  const emptyItems = el(doc, 'div', { class: 'as-empty' }, [icon(doc, 'stockpiles'), el(doc, 'p', {}, [S34.noItems])]);
  const pane = el(doc, 'div', { class: 'as-pane' });
  const root = el(doc, 'div', { class: 'as-split' }, [side, pane]);

  function paintList(): void {
    const had = (doc as any).activeElement;
    let refocus: any = null;
    clear(plist);
    for (const s of model.stockpiles) {
      const b = el(doc, 'button', { type: 'button', class: 'as-pli', 'aria-current': s.id === model.selected ? 'true' : null, onclick: () => { if (s.id !== model.selected) host.onSelect(s.id); } }, [s.name]);
      if (had && had.__stockId === s.id) refocus = b;
      b.__stockId = s.id;
      plist.appendChild(el(doc, 'li', {}, [b]));
    }
    if (model.stockpiles.length === 0) { if (plist.parentNode === side) side.removeChild(plist); } else if (plist.parentNode !== side) side.appendChild(plist);
    refocus?.focus?.();
  }
  /** `Places: <b>A</b>, <b>B</b>` and the other summary spans. */
  function paintSum(): void {
    clear(sum);
    const s = model.summary;
    if (s === null) return;
    const list = (names: readonly string[]): any[] => names.flatMap((n, i) => (i === 0 ? [el(doc, 'b', {}, [n])] : [', ', el(doc, 'b', {}, [n])]));
    const chars = s.characters.all
      ? [S34.sum.characters, el(doc, 'b', {}, [S34.sum.allCharacters])]
      : [S34.sum.characters, el(doc, 'b', {}, [String(s.characters.n)]), s.characters.removed > 0 ? S34.sum.removed(s.characters.removed) : null];
    sum.appendChild(el(doc, 'span', {}, [S34.sum.places, ...list(s.places.length === 0 ? [S34.sum.allPlaces] : s.places)]));
    sum.appendChild(el(doc, 'span', {}, chars));
    sum.appendChild(el(doc, 'span', {}, [S34.sum.multiplier, el(doc, 'b', {}, [String(s.multiplier)])]));
    sum.appendChild(el(doc, 'span', {}, [S34.sum.near, el(doc, 'b', {}, [S34.sum.nearValue(s.nearPct)])]));
    sum.appendChild(el(doc, 'span', {}, [S34.sum.also, ...list(s.also.length === 0 ? [S34.sum.alsoNone] : s.also.map((a) => S34.sum.alsoChoices[a]))]));
  }
  function paintExport(): void {
    if (exporting || shown.length === 0) exportBtn.setAttribute('aria-disabled', 'true'); else exportBtn.removeAttribute('aria-disabled');
  }
  function paintRows(): void {
    shown = sortStock(model.lines, sort);
    paintExport();
    table.setSort(sort);
    table.setData(shown.length, (i) => cellsOf(shown[i]!));
    const missing = shown.some((l) => l.missing > 0);
    if (missing) { copyBtn.removeAttribute('aria-disabled'); copyBtn.removeAttribute('title'); } else { copyBtn.setAttribute('aria-disabled', 'true'); copyBtn.setAttribute('title', S34.copyDisabled); }
    const kind = model.selected === null ? 'none' : shown.length === 0 ? 'empty' : 'table';
    if (kind === laidOut) return;
    laidOut = kind;
    const had = (doc as any).activeElement;
    clear(pane);
    if (kind === 'none') pane.appendChild(emptyAll);
    else { pane.appendChild(viewbar); pane.appendChild(sum); pane.appendChild(kind === 'empty' ? emptyItems : table.root); }
    if (had && had.__stockId === undefined && viewbar.contains?.(had)) {
      if (kind === 'none') newBtn.focus?.(); // the bar that had the focus is gone with the last stockpile
      else had.focus?.();
    }
  }
  function setModel(m: StockpilesModel): void {
    if (edit !== null && m.selected === model.selected) { pending = m; return; }
    if (edit !== null) { const e = edit; edit = null; if (e.invalid) host.onTargetMessage(null); }
    pending = null;
    model = m;
    table.root.setAttribute('aria-label', m.stockpiles.find((s) => s.id === m.selected)?.name ?? S34.list);
    paintList();
    paintSum();
    paintRows();
  }

  return {
    root, table, copyBtn, exportBtn, setModel, setExporting(on) { exporting = on; paintExport(); }, shownLines: () => shown, editing: () => edit?.typeId ?? null,
    detach() { laidOut = ''; if (edit !== null) { const e = edit; edit = null; if (e.invalid) host.onTargetMessage(null); } }, stop() { table.stop(); },
  };
}
