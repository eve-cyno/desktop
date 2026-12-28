// What the overlay page draws. The page keeps one element per row key and changes text and attributes in place: no innerHTML, no
// rebuild per message, no timer, no animation frame. While the page is hidden it draws nothing and keeps the last message; it draws
// once, with that message, when shown. A shape change (rows or no rows, normal or compact density, which empty message) builds the frame
// again; those changes are rare and the row elements are kept across them.
import type { Grip, OverlayRow, Scheme, ToMain } from '../logic/bus.js';
import { compactCycle, compactNote } from '../logic/compact.js';
import type { RowState } from '../logic/rows.js';
import type { Density, RateUnit } from '../logic/settings.js';

const SVG = 'http://www.w3.org/2000/svg';
const ICON: Readonly<Record<RowState, string>> = {
  mining: '#mo-i-mine', learning: '#mo-i-learn', stalled: '#mo-i-stall', stopped: '#mo-i-stop', full: '#mo-i-full', nodata: '#mo-i-none',
};
const EMPTY = {
  nolog: { label: 'Mining overlay, log not found', head: 'No game log found', note: 'Start EVE and log in. The overlay reads the log of your own client on this PC.' },
  none: { label: 'Mining overlay, empty', head: 'No character is mining', note: 'A row appears when a game log shows a mining cycle.' },
} as const;

export interface Config { density: Density; unit: RateUnit; scheme: Scheme; opacity: number }
export interface Model { logFound: boolean; rows: readonly OverlayRow[] }
/** What the page hands the view: the latest config and rows. */
export interface Draw { config: Config; model: Model | null }

interface RowEls {
  el: HTMLElement; use: Element; word: HTMLElement; label: HTMLElement; cyc: Text; cycT: HTMLElement; cycBar: HTMLElement; hint: HTMLElement | null;
  rate: Text; unit: HTMLElement; holdT: HTMLElement; pct: HTMLElement; note: HTMLElement; holdBar: HTMLElement; holdI: HTMLElement; cycI: HTMLElement;
  /** What is drawn now, so an equal value writes nothing. */
  last: Map<string, string | null>;
}

export class OverlayView {
  private config: Config = { density: 'normal', unit: 'h', scheme: 'dark', opacity: 100 };
  private model: Model | null = null;
  private vars: Record<string, string> | null = null;
  private hidden = false;
  private dirty = true;
  private frame = '';
  private rowsByKey = new Map<string, RowEls>();
  private head: { count: Text; cols: HTMLElement | null; unit: HTMLElement | null; list: HTMLElement | null; empty: { b: HTMLElement; span: HTMLElement } | null } | null = null;
  private lastTheme: Map<string, string> = new Map();
  private lastRoot: Map<string, string | null> = new Map();
  private alpha = '';
  /** Move mode (the bus `move` message) and the side of the width grip. */
  private move: { on: boolean; grip: Grip } = { on: false, grip: 'left' };
  /** The edit frame (as on the board), made on the first move on and kept; it sits before the header while move mode is on. */
  private edit: { mv: HTMLElement; wg: HTMLElement; done: HTMLElement; last: Map<string, string | null> } | null = null;
  /** The drag in progress: the pointer, what it drags and the last screen point. */
  private active: { id: number; what: 'move' | 'width'; sx: number; sy: number } | null = null;

  constructor(private readonly doc: Document, private readonly root: HTMLElement, private readonly pageVisible: () => boolean,
    private readonly post: (m: ToMain) => void = () => undefined) {}

  /** The config message. */
  setConfig(c: Config): void { this.config = c; this.dirty = true; this.flush(); }
  /** The rows message. */
  setRows(m: Model): void { this.model = m; this.dirty = true; this.flush(); }
  /** The theme variables. */
  setTheme(v: Record<string, string>): void { this.vars = v; this.dirty = true; this.flush(); }
  /** The bus `state` message: the main page says the overlay is hidden. */
  setHidden(h: boolean): void { this.hidden = h; if (!h) this.flush(); }
  /** The bus `move` message: shows or hides the edit frame. Move off drops a drag in progress without posting. */
  setMove(on: boolean, grip: Grip): void {
    if (!on) this.active = null;
    if (this.move.on === on && this.move.grip === grip) return;
    this.move = { on, grip };
    this.dirty = true;
    this.flush();
  }

  /** Draws when visible and something changed since the last draw. Call it when the page becomes visible. */
  flush(): void {
    if (!this.dirty || this.hidden || !this.pageVisible()) return;
    this.dirty = false;
    this.draw();
  }

  // ---- drawing --------------------------------------------------------------------------------------------------------------------

  private el(tag: string, cls: string, t?: string): HTMLElement {
    const e = this.doc.createElement(tag);
    e.setAttribute('class', cls);
    if (t !== undefined) e.setAttribute('data-t', t);
    return e;
  }
  private span(cls: string, text: string, t?: string): HTMLElement { const e = this.el('span', cls, t); e.appendChild(this.doc.createTextNode(text)); return e; }

  private attr(e: Element, last: Map<string, string | null>, name: string, v: string | null): void {
    const key = `@${name}`;
    if (last.has(key) && last.get(key) === v) return;
    last.set(key, v);
    if (v === null) e.removeAttribute(name); else e.setAttribute(name, v);
  }
  private text(n: Text, last: Map<string, string | null>, key: string, v: string): void {
    if (last.get(key) === v) return;
    last.set(key, v);
    n.data = v;
  }

  private draw(): void {
    const { density, unit, scheme } = this.config;
    if (this.vars !== null) for (const [k, v] of Object.entries(this.vars)) if (this.lastTheme.get(k) !== v) { this.lastTheme.set(k, v); this.doc.documentElement.style.setProperty(k, v); }
    const rows = this.model?.rows ?? [];
    const kind = rows.length > 0 ? 'list' : this.model === null || !this.model.logFound ? 'nolog' : 'none';
    this.attr(this.root, this.lastRoot, 'data-scheme', scheme);
    this.attr(this.root, this.lastRoot, 'data-density', density === 'compact' ? 'compact' : null);
    this.attr(this.root, this.lastRoot, 'aria-label', kind !== 'list' ? EMPTY[kind].label : density === 'compact' ? 'Mining overlay, compact' : 'Mining overlay');
    const alpha = `${this.config.opacity}%`;
    if (alpha !== this.alpha) { this.alpha = alpha; this.root.style.setProperty('--mo-alpha', alpha); }
    const frame = `${kind}|${density}`;
    if (frame !== this.frame) this.build(frame, kind, density);
    this.syncMove();
    const h = this.head!;
    this.setCount(h.count, String(rows.length));
    if (kind !== 'list') {
      if (h.empty !== null) { this.setText(h.empty.b, EMPTY[kind].head); this.setText(h.empty.span, EMPTY[kind].note); }
      for (const [k, v] of this.rowsByKey) { v.el.remove(); this.rowsByKey.delete(k); }
      return;
    }
    if (h.unit !== null) this.setText(h.unit, unit === 'min' ? 'm³/min' : 'm³/h');
    this.syncRows(rows, h.list!, density, unit);
  }

  // ---- move mode ------------------------------------------------------------------------------------------------------------------

  /** Puts the edit frame first in the root (move on) or takes it out (move off); an unchanged state writes nothing. */
  private syncMove(): void {
    const { on, grip } = this.move;
    this.attr(this.root, this.lastRoot, 'data-move', on ? '1' : null);
    if (!on) {
      if (this.edit !== null) for (const e of [this.edit.mv, this.edit.wg]) if (e.parentNode !== null) e.remove();
      return;
    }
    const ed = this.edit ?? this.makeEdit();
    if (this.root.firstChild !== ed.mv) this.root.insertBefore(ed.mv, this.root.firstChild);
    if (ed.mv.nextSibling !== ed.wg) this.root.insertBefore(ed.wg, ed.mv.nextSibling);
    this.attr(ed.wg, ed.last, 'data-edge', grip);
  }

  private makeEdit(): NonNullable<OverlayView['edit']> {
    const mv = this.el('div', 'mo-mv', 'move-bar');
    mv.appendChild(this.span('mo-mvl', 'Drag to move'));
    const btn = this.el('button', 'mo-done', 'done');
    btn.setAttribute('type', 'button');
    btn.appendChild(this.doc.createTextNode('Done'));
    mv.appendChild(btn);
    const wg = this.el('div', 'mo-wg');
    wg.setAttribute('data-t', 'width-grip');
    wg.setAttribute('aria-hidden', 'true');
    btn.addEventListener('click', () => { this.post({ t: 'done' }); });
    this.grab(mv, 'move', btn);
    this.grab(wg, 'width', null);
    this.edit = { mv, wg, done: btn, last: new Map() };
    return this.edit;
  }

  /** The pointer handlers of one drag handle: a button-0 down starts a drag, moves follow it, and up, cancel or a lost capture end it once. */
  private grab(el: HTMLElement, what: 'move' | 'width', skip: HTMLElement | null): void {
    const at = (e: PointerEvent, last: number, k: 'screenX' | 'screenY'): number => { const v = e[k]; return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : last; };
    el.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 || !this.move.on || (skip !== null && e.target === skip)) return;
      try { el.setPointerCapture(e.pointerId); } catch { /* no capture: the drag still follows the moves this element sees */ }
      this.active = { id: e.pointerId, what, sx: at(e, 0, 'screenX'), sy: at(e, 0, 'screenY') };
      this.post({ t: 'drag', phase: 'start', what, sx: this.active.sx, sy: this.active.sy });
    });
    el.addEventListener('pointermove', (e: PointerEvent) => {
      const a = this.active;
      if (a === null || a.what !== what || a.id !== e.pointerId) return;
      a.sx = at(e, a.sx, 'screenX'); a.sy = at(e, a.sy, 'screenY');
      this.post({ t: 'drag', phase: 'move', what, sx: a.sx, sy: a.sy });
    });
    const end = (e: PointerEvent): void => {
      const a = this.active;
      if (a === null || a.what !== what || a.id !== e.pointerId) return;
      this.active = null;
      this.post({ t: 'drag', phase: 'end', what, sx: at(e, a.sx, 'screenX'), sy: at(e, a.sy, 'screenY') });
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(type, end);
  }

  private countLast = '';
  private setCount(n: Text, v: string): void { if (this.countLast !== v) { this.countLast = v; n.data = v; } }
  private textLast = new WeakMap<Element, string>();
  private setText(e: HTMLElement, v: string): void {
    if (this.textLast.get(e) === v) return;
    this.textLast.set(e, v);
    const t = e.firstChild;
    if (t !== null) (t as Text).data = v; else e.appendChild(this.doc.createTextNode(v));
  }

  /** The frame: header, then the column heading, the list and the footer (normal density), or the one empty message. */
  private build(frame: string, kind: 'list' | 'nolog' | 'none', density: Density): void {
    this.frame = frame;
    while (this.root.firstChild !== null) this.root.removeChild(this.root.firstChild);
    this.countLast = '';
    const hd = this.el('div', 'mo-hd', 'header');
    hd.appendChild(this.span('mo-ttl', 'Mining'));
    const cnt = this.span('mo-cnt', '', 'count');
    hd.appendChild(cnt);
    this.root.appendChild(hd);
    const head: NonNullable<OverlayView['head']> = { count: cnt.firstChild as Text, cols: null, unit: null, list: null, empty: null };
    if (kind !== 'list') {
      const empty = this.el('div', 'mo-empty', 'empty');
      const b = this.el('b', ''), span = this.el('span', '');
      b.removeAttribute('class'); span.removeAttribute('class');
      empty.appendChild(b); empty.appendChild(span);
      this.root.appendChild(empty);
      head.empty = { b, span };
    } else {
      if (density !== 'compact') {
        const cols = this.el('div', 'mo-cols', 'columns');
        for (const w of ['State', 'Character', 'Last cycle']) cols.appendChild(this.span('', w));
        head.unit = this.span('', '');
        cols.appendChild(head.unit);
        cols.appendChild(this.span('', 'Hold, est.'));
        head.cols = cols;
        this.root.appendChild(cols);
      }
      const list = this.el('div', 'mo-list', 'list');
      list.setAttribute('role', 'list');
      this.root.appendChild(list);
      head.list = list;
      if (density !== 'compact') this.root.appendChild(this.span('mo-ft', 'Estimate: skills and rigs are not applied.', 'footer'));
    }
    this.head = head;
    this.textLast = new WeakMap();
    // The row elements are kept across a frame change; the cached text of the shared nodes stays valid.
  }

  private syncRows(rows: readonly OverlayRow[], list: HTMLElement, density: Density, unit: RateUnit): void {
    const keep = new Set<string>();
    for (const r of rows) keep.add(r.key);
    for (const [k, v] of this.rowsByKey) if (!keep.has(k)) { v.el.remove(); this.rowsByKey.delete(k); }
    let at: Node | null = list.firstChild;
    for (const r of rows) {
      let v = this.rowsByKey.get(r.key);
      if (v === undefined) { v = this.makeRow(); this.rowsByKey.set(r.key, v); }
      if (at !== v.el) list.insertBefore(v.el, at);
      else at = at.nextSibling;
      this.updateRow(v, r, density, unit);
    }
  }

  private makeRow(): RowEls {
    const row = this.el('div', 'mo-row', 'row');
    row.setAttribute('role', 'listitem');
    const st = this.el('span', 'mo-st', 'state');
    const svg = this.doc.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'mo-ico'); svg.setAttribute('aria-hidden', 'true');
    const use = this.doc.createElementNS(SVG, 'use');
    svg.appendChild(use);
    const word = this.span('mo-st-w', '');
    st.appendChild(svg); st.appendChild(word);
    const label = this.span('mo-nm', '', 'label');
    const cyc = this.el('span', 'mo-cyc', 'cycle');
    const cycT = this.span('mo-cyc-t', '');
    const cycBar = this.el('span', 'mo-cyc-b');
    cycBar.setAttribute('aria-hidden', 'true');
    const cycI = this.doc.createElement('i');
    cycBar.appendChild(cycI);
    cyc.appendChild(cycT); cyc.appendChild(cycBar);
    const rate = this.el('span', 'mo-rate', 'rate');
    const rateText = this.doc.createTextNode('');
    const unit = this.span('mo-u', '');
    rate.appendChild(rateText); rate.appendChild(unit);
    const hold = this.el('span', 'mo-hold', 'hold-text');
    const holdT = this.el('span', 'mo-hold-t');
    const pct = this.doc.createElement('b');
    pct.appendChild(this.doc.createTextNode(''));
    const note = this.span('', '');
    note.removeAttribute('class');
    holdT.appendChild(pct); holdT.appendChild(note);
    const holdBar = this.el('span', 'mo-hold-b', 'hold-bar');
    holdBar.setAttribute('aria-hidden', 'true');
    const holdI = this.doc.createElement('i');
    holdBar.appendChild(holdI);
    hold.appendChild(holdT); hold.appendChild(holdBar);
    for (const c of [st, label, cyc, rate, hold]) row.appendChild(c);
    return { el: row, use, word, label, cyc: cycT.firstChild as Text, cycT, cycBar, hint: null, rate: rateText, unit, holdT, pct, note, holdBar, holdI, cycI, last: new Map() };
  }

  private updateRow(v: RowEls, r: OverlayRow, density: Density, unit: RateUnit): void {
    const L = v.last, compact = density === 'compact';
    this.attr(v.el, L, 'data-state', r.state);
    this.attr(v.el, L, 'data-hull', r.hull ? null : '0');
    this.attr(v.use, L, 'href', ICON[r.state]);
    this.noteText(v.word, L, 'word', r.word);
    this.noteText(v.label, L, 'label', r.label);
    this.text(v.cyc, L, 'cycle', compact ? compactCycle(r.state, r.cycle) : r.cycle);
    if (r.late && v.hint === null) { v.hint = this.span('mo-hint', 'late', 'late'); v.cycT.appendChild(v.hint); }
    else if (!r.late && v.hint !== null) { v.hint.remove(); v.hint = null; }
    this.bar(v.cycI, L, 'cycP', r.cycleP);
    this.text(v.rate, L, 'rate', r.rate);
    this.noteText(v.unit, L, 'unit', unit === 'min' ? 'm³/min' : 'm³/h');
    const hasPct = r.holdPct !== '';
    if (hasPct && v.pct.parentNode === null) v.holdT.insertBefore(v.pct, v.note);
    else if (!hasPct && v.pct.parentNode !== null) v.holdT.removeChild(v.pct);
    if (hasPct) this.text(v.pct.firstChild as Text, L, 'pct', r.holdPct);
    this.noteText(v.note, L, 'note', compact ? compactNote(r.holdNote) : r.holdNote);
    this.attr(v.holdBar, L, 'data-est', r.est ? '1' : null);
    this.bar(v.holdI, L, 'holdP', r.holdP);
  }

  private noteText(e: HTMLElement, last: Map<string, string | null>, key: string, v: string): void {
    if (last.get(key) === v) return;
    last.set(key, v);
    const t = e.firstChild;
    if (t !== null) (t as Text).data = v; else e.appendChild(this.doc.createTextNode(v));
  }
  private bar(i: HTMLElement, last: Map<string, string | null>, key: string, p: number): void {
    const v = `${p}%`;
    if (last.get(key) === v) return;
    last.set(key, v);
    i.style.setProperty('--mo-p', v);
  }
}
