// The reprocess panel (S53), ported from design/board-m4-reprocess-2026-11-14.html frames S53-1 to S53-7; test/design-m4-reprocess.test.ts compares them.
//
//   aside.as-detail.as-rp[aria-label=Reprocessing]        a child of the shell's .as-body, after .as-main (a full-width sheet in the narrow layout, by CSS)
//     .as-detail-h   Back (.as-btn.sm.as-back, narrow only by CSS), h2 "Reprocessing" + small.as-help.as-rp-sub (the subtitle), Close reprocessing (.as-ib.as-detail-x)
//     .as-rp-b       table.as-tbl[aria-label=Materials] (Material, Quantity, Unit price [data-n], Value; the values are .as-v[data-ps] cells), p.as-rp-tot (two bold figures),
//                    p.as-cov, or, with no material, div.as-empty.as-rp-e (h3.as-empty-t + p); then for each of the two left-out kinds that has items a p.as-rp-n
//                    (span + Show which / Hide [aria-expanded]) and, open, dl.as-dl.as-rp-w (dt the type, dd the reason); last p.as-help.as-rp-y with Change…
//
// The panel draws a model and keeps nothing else: the page computes it (logic/reprocess.ts) and calls `update` again after a price or a yield changed. Materials are sorted by
// value, largest first (a material with no value last). The cells are the Items grid's: the compact figure, `~` before an estimate, the full figure as the tooltip, and the
// hub reason first when the page has one (`tip`). Keys: Esc closes the panel (the key is stopped so the shell does not also move the focus to the grid) and the focus returns to
// the opener. The focus starts on Close reprocessing, or on Back in the narrow sheet; an update puts it back on the control that had it (Show which, Hide, Change…, Close).
import { el, icon, type DocLike } from './dom.js';
import { fmtInt, fmtIsk, fmtIskFull, fmtUnitIsk, fmtUnitIskFull } from '../logic/format.js';
import { priceValue } from './price-mark.js';
import { S06, S23COV, S53 } from '../strings.js';
import { roundOne, type Yields } from '../logic/reprocess-presets.js';
import type { PriceState } from '../logic/prices.js';

/** One material line: the price state of the basis in force, the unit price and the value (NaN when it has none), and the hub reason for its tooltip, or null. */
export interface MaterialRow { name: string; quantity: number; state: PriceState; unit: number; value: number; tip: string | null }
export interface ReprocessModel {
  /** `3 selected items`, or the node's name with `everything inside, <n> items` (strings.ts S53.subtitleItems / subtitleNode). */
  subtitle: string;
  materials: readonly MaterialRow[];
  materialsValue: number;
  itemsValue: number;
  /** Types with no materials, and the types below one batch with the units in stock and the units of one batch. */
  noMaterials: readonly { name: string; /** Other types reprocess into it (a mineral): the reason says so. */ isMaterial?: boolean }[];
  belowBatch: readonly { name: string; quantity: number; portion: number }[];
  yields: Yields;
  /** No yield was saved: the yield line says `Best-case defaults.`. */
  bestCase: boolean;
}
export interface ReprocessHost {
  /** `Change…`: the page opens the yield dialog. */
  onChange?(): void;
  /** The panel left the DOM (Close, Back or Esc). */
  onClose?(): void;
}
export interface ReprocessOpts {
  /** The shell's `.as-body`: the panel is appended to it. */
  body: any;
  host?: ReprocessHost;
  narrow?: boolean;
}
export interface ReprocessPanel {
  readonly isOpen: boolean;
  /** Shows the panel for `model`; the focus returns to the element that had it now when the panel closes. */
  open(model: ReprocessModel): void;
  /** Draws a new model in place (prices or yield changed); the open lists stay open and the focus stays on its control. */
  update(model: ReprocessModel): void;
  /** Puts the focus on `Change…` (the yield dialog closed). */
  focusChange(): void;
  /** Closes the panel; the focus returns to the opener unless `restoreFocus` is false (another panel takes it). */
  close(restoreFocus?: boolean): void;
  setNarrow(on: boolean): void;
}

/** The yield as the line writes it: one decimal, as the board draws it (`90.6`, `0`). */
const num = (x: number): string => (x === 0 ? '0' : roundOne(x).toFixed(1));

/** The cell of a priced material, as the Items grid words it (worker/format-rows.ts `money`): `text`, and the tooltip. A unit price below 1,000 ISK keeps up to two decimals (fmtUnitIsk). */
function cell(state: PriceState, amount: number, unit: boolean): { text: string; title: string | null } {
  if (state === 'pending') return { text: '', title: null };
  if (state === 'missing' || !Number.isFinite(amount)) return { text: S06.cell.none, title: null };
  const short = unit ? fmtUnitIsk(amount) : fmtIsk(amount);
  return { text: state === 'estimated' ? `~${short}` : short, title: unit ? fmtUnitIskFull(amount) : fmtIskFull(amount) };
}

/** The coverage line (7.4, cumulative): the priced count, then ` · n without a price`, ` · n stale`, ` · n estimated`, each while its count is above 0. */
export function coverageOf(rows: readonly MaterialRow[]): string {
  const pending = rows.filter((r) => r.state === 'pending').length;
  if (pending > 0) return S23COV.pending;
  const count = (s: PriceState): number => rows.filter((r) => r.state === s).length;
  const priced = rows.filter((r) => r.state !== 'missing').length;
  const base = S53.priced(fmtInt(priced), fmtInt(rows.length));
  const missing = count('missing'), stale = count('stale'), est = count('estimated');
  return [base, ...(missing > 0 ? [S23COV.withoutPrice(fmtInt(missing))] : []), ...(stale > 0 ? [S23COV.stale(fmtInt(stale))] : []), ...(est > 0 ? [S53.estimated(fmtInt(est))] : [])].join(' · ');
}

export function createReprocessPanel<D extends DocLike>(doc: D, o: ReprocessOpts): ReprocessPanel {
  const d = doc as any;
  let narrow = o.narrow === true;
  let panel: any = null, model: ReprocessModel | null = null, opener: any = null;
  const shown = { none: false, batch: false };
  let change: any = null, closeBtn: any = null, backBtn: any = null, showNone: any = null, showBatch: any = null;

  const sorted = (rows: readonly MaterialRow[]): MaterialRow[] => [...rows].sort((a, b) => (Number.isNaN(a.value) ? 1 : 0) - (Number.isNaN(b.value) ? 1 : 0) || (Number.isNaN(a.value) ? 0 : b.value - a.value) || a.name.localeCompare(b.name));

  function priceCell(r: MaterialRow, amount: number, unit = false): any {
    const c = cell(r.state, amount, unit);
    const v = priceValue(doc, r.state, c.text);
    const title = c.title === null ? null : r.tip === null ? c.title : `${r.tip}\n${c.title}`;
    if (title !== null) v.setAttribute('title', title);
    return v;
  }

  function table(m: ReprocessModel): any {
    const T = S53.table;
    const head = el(doc, 'thead', {}, [el(doc, 'tr', {}, [
      el(doc, 'th', { scope: 'col' }, [T.material]), el(doc, 'th', { scope: 'col', 'data-num': true }, [T.quantity]),
      el(doc, 'th', { scope: 'col', 'data-num': true, 'data-n': true }, [T.unitPrice]), el(doc, 'th', { scope: 'col', 'data-num': true }, [T.value]),
    ])]);
    const rows = sorted(m.materials).map((r) => el(doc, 'tr', {}, [
      el(doc, 'td', {}, [r.name]), el(doc, 'td', { 'data-num': true }, [fmtInt(r.quantity)]),
      el(doc, 'td', { 'data-num': true, 'data-n': true }, [priceCell(r, r.unit, true)]), el(doc, 'td', { 'data-num': true }, [priceCell(r, r.value)]),
    ]));
    return el(doc, 'table', { class: 'as-tbl', 'aria-label': T.label }, [head, el(doc, 'tbody', {}, rows)]);
  }

  /** A count line with its Show which / Hide, and the list under it while it is open. */
  function leftOut(kind: 'none' | 'batch', m: ReprocessModel): any[] {
    const n = kind === 'none' ? m.noMaterials.length : m.belowBatch.length;
    if (n === 0) return [];
    const open = shown[kind];
    const text = kind === 'none' ? S53.noMaterials(fmtInt(n), n === 1) : S53.belowBatch(fmtInt(n), n === 1);
    const btn = el(doc, 'button', {
      type: 'button', class: 'as-link', 'aria-expanded': String(open),
      onclick: () => { shown[kind] = !shown[kind]; paint(kind); },
    }, [open ? S53.hide : S53.show]);
    if (kind === 'none') showNone = btn; else showBatch = btn;
    const line = el(doc, 'p', { class: 'as-rp-n' }, [el(doc, 'span', {}, [text]), btn]);
    if (!open) return [line];
    const items = kind === 'none'
      ? m.noMaterials.flatMap((x) => [el(doc, 'dt', {}, [x.name]), el(doc, 'dd', {}, [x.isMaterial === true ? S53.reasonMaterial : S53.reasonNone])])
      : m.belowBatch.flatMap((x) => [el(doc, 'dt', {}, [x.name]), el(doc, 'dd', {}, [S53.reasonBatch(fmtInt(x.quantity), fmtInt(x.portion))])]);
    return [line, el(doc, 'dl', { class: 'as-dl as-rp-w' }, items)];
  }

  function build(m: ReprocessModel): any {
    showNone = showBatch = null;
    const T = S53.total;
    const main = m.materials.length === 0
      ? [el(doc, 'div', { class: 'as-empty as-rp-e' }, [el(doc, 'h3', { class: 'as-empty-t' }, [S53.empty.title]), el(doc, 'p', {}, [S53.empty.text])])]
      : [
        table(m),
        el(doc, 'p', { class: 'as-rp-tot' }, [T.materials, el(doc, 'b', {}, [`${fmtIsk(m.materialsValue)} ISK`]), T.items, el(doc, 'b', {}, [`${fmtIsk(m.itemsValue)} ISK`])]),
        el(doc, 'p', { class: 'as-cov' }, [coverageOf(m.materials)]),
      ];
    change = el(doc, 'button', { type: 'button', class: 'as-link', onclick: () => o.host?.onChange?.() }, [S53.change]);
    const y = m.yields;
    const yieldLine = el(doc, 'p', { class: 'as-help as-rp-y' }, [S53.yieldLine(num(y.ore), num(y.gas), num(y.other), num(y.tax)) + (m.bestCase ? S53.bestCase : '') + ' ', change]);
    backBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm as-back', onclick: () => close() }, [icon(doc, 'back'), S53.back]);
    closeBtn = el(doc, 'button', { type: 'button', class: 'as-ib as-detail-x', 'aria-label': S53.close, onclick: () => close() }, [icon(doc, 'close')]);
    const head = el(doc, 'div', { class: 'as-detail-h' }, [backBtn, el(doc, 'h2', {}, [S53.title, el(doc, 'small', { class: 'as-help as-rp-sub' }, [m.subtitle])]), closeBtn]);
    const a = el(doc, 'aside', { class: 'as-detail as-rp', 'aria-label': S53.title }, [head, el(doc, 'div', { class: 'as-rp-b' }, [...main, ...leftOut('none', m), ...leftOut('batch', m), yieldLine])]);
    a.addEventListener('keydown', (e: any) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault?.(); e.stopPropagation?.();
      close();
    });
    return a;
  }

  /** Which control of the panel on screen has the focus, by name. */
  function focused(): 'close' | 'back' | 'change' | 'none' | 'batch' | null {
    const act = d.activeElement;
    if (act == null || panel === null) return null;
    return act === closeBtn ? 'close' : act === backBtn ? 'back' : act === change ? 'change' : act === showNone ? 'none' : act === showBatch ? 'batch' : null;
  }
  function put(name: ReturnType<typeof focused>): void {
    const node = name === 'close' ? closeBtn : name === 'back' ? backBtn : name === 'change' ? change : name === 'none' ? showNone : name === 'batch' ? showBatch : null;
    (node ?? closeBtn)?.focus?.();
  }

  /** Draws the model again in place; `keep` names the control that gets the focus back (null: the focus is not in the panel, it stays where it is). */
  function paint(keep?: 'none' | 'batch'): void {
    if (panel === null || model === null) return;
    const name = keep ?? focused();
    const was = panel;
    panel = build(model);
    o.body.insertBefore(panel, was);
    was.remove();
    if (name !== null) put(name);
  }

  function close(restoreFocus = true): void {
    if (!panel) return;
    panel.remove();
    panel = null; model = null;
    const back = opener;
    opener = null;
    if (restoreFocus) back?.focus?.();
    o.host?.onClose?.();
  }

  return {
    get isOpen() { return panel !== null; },
    open(m) {
      if (!panel) { opener = d.activeElement ?? null; shown.none = shown.batch = false; }
      model = m;
      const was = panel;
      panel = build(m);
      if (was) { o.body.insertBefore(panel, was); was.remove(); } else o.body.appendChild(panel);
      put(narrow ? 'back' : 'close');
    },
    update(m) { model = m; paint(); },
    focusChange() { change?.focus?.(); },
    close,
    setNarrow(on) { narrow = on; },
  };
}
