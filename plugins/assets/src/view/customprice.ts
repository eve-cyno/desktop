// Custom prices, ported from design/board-worth-2026-11-03.html: the editor and the list.
//
// Editor:  .as-scrim > .as-dlg[role=dialog aria-modal aria-labelledby=<p>-t]
//   .as-dlg-h   h2 "Custom price: <type>", Close (.as-ib)
//   .as-dlg-b   [blueprints: .as-inl > span.as-dim "Applies to:" + .as-seg[role=radiogroup] > button[role=radio] Originals | Copies],
//               Price per item (ISK) field (label.as-field; div.as-field > label[for] + input + p.as-err while in error), p.as-help (ESI line), p.as-help (note)
//   .as-dlg-f   [Remove custom price (.as-btn.danger.as-push, only when the shown variant has a price)], Cancel, Save (.as-btn.primary)
// List:    .as-scrim > .as-dlg[data-w=wide role=dialog aria-modal aria-labelledby=<p>-t | aria-label]
//   .as-dlg-h   h2 "Custom prices", Close; .as-dlg-b  table.as-tbl (Item, Applies to, Price, Set, actions: Edit, Remove) or p.as-help when there are none
//
// The price is a plain number of 0 or more; the error sits under the field (aria-invalid, aria-describedby) and the focus goes back to the field. Both dialogs trap Tab,
// close on Esc (the key is stopped so the shell does not also move the focus) and return the focus to the opener. The editor takes the focus in the price, or on the
// chosen radio for a blueprint; the list takes it on the first Edit (the Close button when there is none). The view writes nothing: the page does (`onSave`, `onRemove`).
import { el, clear, icon, type DocLike } from './dom.js';
import { S25 } from '../strings.js';
import { header, type TimeBasis } from '../logic/format.js';

export type PriceVariant = 'item' | 'copy';
const VARIANTS: readonly PriceVariant[] = ['item', 'copy'];

/** The number the user typed, or null when it is not a plain number of 0 or more. */
export function parsePrice(text: string): number | null {
  const t = text.trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Tab stays inside `dlg`: Tab on the last control goes to the first, Shift+Tab on the first to the last. Radios that are not the tab stop are skipped. */
function trap(d: any, scrim: any, dlg: any, onEsc: () => void): void {
  const focusables = (): any[] => {
    const out: any[] = [];
    const walk = (n: any): void => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        const tag = String(c.tagName).toLowerCase();
        if ((tag === 'button' || tag === 'input') && !c.hasAttribute('disabled') && c.getAttribute('tabindex') !== '-1') out.push(c);
        walk(c);
      }
    };
    walk(dlg);
    return out;
  };
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); onEsc(); return; }
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (list.length === 0) return;
    const at = list.indexOf(d.activeElement);
    const next = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at < 0 || at === list.length - 1 ? 0 : at + 1);
    e.preventDefault?.();
    list[next].focus();
  });
}

// ---- the editor -----------------------------------------------------------------------------------------------------------------
export interface CustomPriceOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  /** Prefix of the element ids (`cp` gives `cp-t`, `cp-at`, `cp-in`, `cp-e`). */
  idPrefix?: string;
  /** The type name in the title. */
  typeName: string;
  /** A blueprint: the dialog asks which variant the price applies to. */
  blueprint: boolean;
  /** The variant shown first (the item's own: `copy` for a blueprint copy). Ignored when not a blueprint. */
  variant: PriceVariant;
  /** The custom price stored for a variant, or undefined. Fills the field and decides whether Remove shows. */
  existing(variant: PriceVariant): number | undefined;
  /** The ESI line under the field: `ESI average: 2.9 k ISK` or `ESI has no price for this item.` */
  esiLine: string;
  onSave(v: { variant: PriceVariant; isk: number }): void;
  onRemove?(variant: PriceVariant): void;
  /** Called after the dialog left the DOM (Save, Remove, Cancel, Close and Esc all end here). */
  onClose?(): void;
}
export interface CustomPriceDialog {
  root: any; input: any; isOpen: boolean;
  /** The variant the dialog shows now. */
  variant(): PriceVariant;
  close(): void;
}

export function openCustomPrice<D extends DocLike>(doc: D, o: CustomPriceOpts): CustomPriceDialog {
  const d = doc as any;
  const P = o.idPrefix ?? 'cp';
  const id = (s: string): string => `${P}-${s}`;
  const opener = d.activeElement ?? null;
  let variant: PriceVariant = o.blueprint ? o.variant : 'item';

  const textOf = (v: PriceVariant): string => { const x = o.existing(v); return x === undefined ? '' : String(x); };
  const input = el(doc, 'input', { class: 'as-input', inputmode: 'decimal' });
  input.value = textOf(variant);

  // ---- the price field (two forms, as the name field of the place dialog)
  let err = false;
  const field = (): any => err
    ? el(doc, 'div', { class: 'as-field' }, [el(doc, 'label', { class: 'as-lab', for: id('in') }, [S25.price]), input, el(doc, 'p', { class: 'as-err', id: id('e') }, [S25.errPrice])])
    : el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [S25.price]), input]);
  function paintInput(): void {
    if (err) { input.setAttribute('id', id('in')); input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id('e')); }
    else { input.removeAttribute('id'); input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }
  }
  let fieldEl = field();
  function setError(on: boolean): void {
    if (on === err) return;
    err = on;
    paintInput();
    const next = field();
    body.insertBefore(next, fieldEl);
    body.removeChild(fieldEl);
    fieldEl = next;
  }
  input.addEventListener('input', () => setError(false));
  input.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') { e.preventDefault?.(); save(); } });

  // ---- Applies to (blueprints only): a radiogroup of two; arrows move and choose, the chosen one is the tab stop
  const radios = VARIANTS.map((v) => el(doc, 'button', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', onclick: () => choose(v, true) }, [v === 'item' ? S25.originals : S25.copies]));
  function paintRadios(): void {
    radios.forEach((r, i) => { const on = VARIANTS[i] === variant; r.setAttribute('aria-checked', on ? 'true' : 'false'); r.setAttribute('tabindex', on ? '0' : '-1'); });
  }
  function choose(v: PriceVariant, focus: boolean): void {
    if (v !== variant) {
      variant = v;
      input.value = textOf(v);
      setError(false);
      paintRemove();
    }
    paintRadios();
    if (focus) radios[VARIANTS.indexOf(v)]!.focus();
  }
  radios.forEach((r, i) => r.addEventListener('keydown', (e: any) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault?.();
    choose(VARIANTS[(i + step + VARIANTS.length) % VARIANTS.length]!, true);
  }));
  paintRadios();
  const applies = o.blueprint
    ? el(doc, 'div', { class: 'as-inl' }, [el(doc, 'span', { class: 'as-dim', id: id('at') }, [S25.appliesTo]), el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-labelledby': id('at') }, radios)])
    : null;

  // ---- frame
  const close = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S25.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const head = el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: id('t') }, [S25.title(o.typeName)]), close]);
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [applies, fieldEl, el(doc, 'p', { class: 'as-help' }, [o.esiLine]), el(doc, 'p', { class: 'as-help' }, [S25.note])]);
  const cancel = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => api.close() }, [S25.cancel]);
  const saveBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => save() }, [S25.save]);
  const remove = el(doc, 'button', { type: 'button', class: 'as-btn danger as-push', onclick: () => { const v = variant; o.onRemove?.(v); api.close(); } }, [S25.remove]);
  const foot = el(doc, 'div', { class: 'as-dlg-f' }, []);
  function paintRemove(): void {
    const has = o.existing(variant) !== undefined;
    const shown = remove.parentNode === foot;
    if (has && !shown) foot.insertBefore(remove, cancel);
    else if (!has && shown) foot.removeChild(remove);
  }
  foot.appendChild(cancel); foot.appendChild(saveBtn);
  paintRemove();
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id('t') }, [head, body, foot]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  trap(d, scrim, dlg, () => api.close());

  function save(): void {
    const isk = parsePrice(input.value);
    if (isk === null) { setError(true); input.focus(); return; }
    o.onSave({ variant, isk });
    api.close();
  }

  o.host.insertBefore(scrim, o.before ?? null);
  (o.blueprint ? radios[VARIANTS.indexOf(variant)]! : input).focus();

  const api: CustomPriceDialog = {
    root: scrim, input, isOpen: true, variant: () => variant,
    close() {
      if (!api.isOpen) return;
      api.isOpen = false;
      scrim.remove();
      opener?.focus?.();
      o.onClose?.();
    },
  };
  return api;
}

// ---- the list -------------------------------------------------------------------------------------------------------------------
export interface CustomPriceRow {
  typeId: number; variant: PriceVariant;
  name: string;
  /** `Originals`, `Copies` or the dash. */
  applies: string;
  /** `3.0 k ISK` and its tooltip `3,000 ISK`. */
  price: string; priceTitle: string;
  /** The time the price was set (`2 Nov 14:20`), its ISO 8601 UTC instant (`<time datetime>`) and the both-bases tooltip. */
  set: string; setIso: string; setTitle: string;
}
export interface CustomPriceListOpts {
  host: any;
  before?: any;
  idPrefix?: string;
  rows: readonly CustomPriceRow[];
  /** The time basis of the Set column; its header says `(UTC)` in the UTC basis. */
  basis?: TimeBasis;
  /** Opens the editor for the row (the list stays under it). */
  onEdit(row: CustomPriceRow): void;
  /** Removes at once, with no confirm (the user can set the price again). */
  onRemove(row: CustomPriceRow): void;
  onClose?(): void;
}
export interface CustomPriceList {
  root: any; isOpen: boolean;
  /** Draws the rows again in place. The focus stays on the same row's Edit, or moves to the Edit now at that place, or to Close. */
  update(rows: readonly CustomPriceRow[], basis?: TimeBasis): void;
  close(): void;
}

export function openCustomPriceList<D extends DocLike>(doc: D, o: CustomPriceListOpts): CustomPriceList {
  const d = doc as any;
  const P = o.idPrefix ?? 'cpl';
  const opener = d.activeElement ?? null;
  const T = S25.list;
  let rows = o.rows;
  let basis = o.basis ?? 'local';

  const close = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S25.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const h2 = el(doc, 'h2', {}, [T.title]);
  const head = el(doc, 'div', { class: 'as-dlg-h' }, [h2, close]);
  const body = el(doc, 'div', { class: 'as-dlg-b' }, []);
  const dlg = el(doc, 'div', { class: 'as-dlg', 'data-w': 'wide', role: 'dialog', 'aria-modal': 'true' }, [head, body]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  trap(d, scrim, dlg, () => api.close());

  let edits: any[] = [], removes: any[] = [];
  const keyOf = (r: CustomPriceRow | undefined): string => (r ? `${r.typeId}:${r.variant}` : '');
  function paint(): void {
    clear(body);
    edits = []; removes = [];
    if (rows.length === 0) {
      h2.removeAttribute('id'); dlg.removeAttribute('aria-labelledby'); dlg.setAttribute('aria-label', T.title);
      body.appendChild(el(doc, 'p', { class: 'as-help' }, [T.none]));
      return;
    }
    dlg.removeAttribute('aria-label'); h2.setAttribute('id', `${P}-t`); dlg.setAttribute('aria-labelledby', `${P}-t`);
    const th = (t: string, a: Record<string, string | boolean> = {}): any => el(doc, 'th', { scope: 'col', ...a }, [t]);
    const trs = rows.map((r) => {
      const edit = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => o.onEdit(r) }, [T.edit]);
      const rm = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => o.onRemove(r) }, [T.remove]);
      edits.push(edit); removes.push(rm);
      return el(doc, 'tr', {}, [
        el(doc, 'td', {}, [r.name]), el(doc, 'td', {}, [r.applies]), el(doc, 'td', { 'data-num': true, title: r.priceTitle }, [r.price]), el(doc, 'td', {}, [el(doc, 'time', { datetime: r.setIso, title: r.setTitle }, [r.set])]),
        el(doc, 'td', { class: 'as-tact' }, [edit, rm]),
      ]);
    });
    body.appendChild(el(doc, 'table', { class: 'as-tbl' }, [
      el(doc, 'thead', {}, [el(doc, 'tr', {}, [th(T.item), th(T.applies), th(T.price, { 'data-num': true }), th(header(T.set, basis)), el(doc, 'td', {}, [])])]),
      el(doc, 'tbody', {}, trs),
    ]));
  }
  paint();

  o.host.insertBefore(scrim, o.before ?? null);
  (edits[0] ?? close).focus();

  const api: CustomPriceList = {
    root: scrim, isOpen: true,
    update(next, nextBasis) {
      const act = d.activeElement;
      const inside = act !== null && dlg.contains?.(act) === true;
      let at = edits.indexOf(act);
      if (at < 0) at = removes.indexOf(act);
      const key = at >= 0 ? keyOf(rows[at]) : null;
      rows = next;
      if (nextBasis) basis = nextBasis;
      paint();
      if (!inside) return;
      if (edits.length === 0) { close.focus(); return; }
      if (at < 0) { if (act === close) close.focus(); return; }
      // the focus was on a row's button: the same row's Edit, or the Edit now at that place (the row is gone), or the last one
      const same = next.findIndex((r) => keyOf(r) === key);
      edits[same >= 0 ? same : Math.min(at, edits.length - 1)].focus();
    },
    close() {
      if (!api.isOpen) return;
      api.isOpen = false;
      scrim.remove();
      opener?.focus?.();
      o.onClose?.();
    },
  };
  return api;
}

