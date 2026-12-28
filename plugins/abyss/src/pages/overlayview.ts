// What the overlay page draws. The page keeps one element per NPC type id and changes text and attributes in place: no innerHTML, no
// rebuild per message, no timer, no animation frame. Every text is a text node (the model text never becomes markup). While the page is
// hidden it draws nothing and keeps the last message; it draws once, with that message, when shown. The page draws on input only.
import type { Grip, Scheme, ToMain } from '../logic/bus.js';
import type { Density } from '../logic/settings.js';
import type { HudModel, HudRow } from '../logic/view.js';

const SVG = 'http://www.w3.org/2000/svg';

export interface Config { density: Density; scheme: Scheme; opacity: number }

interface RowEls {
  el: HTMLElement; use: Element; word: Text; name: HTMLElement; nameText: Text; hint: HTMLElement | null; count: HTMLElement; countText: Text;
  of: { el: HTMLElement; text: Text } | null; chips: HTMLElement; adv: HTMLElement; dm: Text; wk: Text; rp: { el: HTMLElement; text: Text } | null;
}

interface Pieces {
  hd: HTMLElement; room: HTMLElement; roomText: Text; roomTag: Text; tier: HTMLElement; tierText: Text;
  wx: HTMLElement; wxText: Text; part: HTMLElement; partText: Text;
  list: HTMLElement; empty: HTMLElement; emptyTitle: Text; emptyBody: Text;
}

export class OverlayView {
  private config: Config = { density: 'normal', scheme: 'dark', opacity: 100 };
  private model: HudModel | null = null;
  private vars: Record<string, string> | null = null;
  private hidden = false;
  private dirty = true;
  private pieces: Pieces | null = null;
  private rowsById = new Map<number, RowEls>();
  private lastTheme: Map<string, string> = new Map();
  private alpha = '';
  /** Move mode (the bus `move` message) and the side of the width grip. */
  private move: { on: boolean; grip: Grip } = { on: false, grip: 'left' };
  /** The edit frame (as on the board), made on the first move on and kept; it sits before the header while move mode is on. */
  private edit: { mv: HTMLElement; wg: HTMLElement } | null = null;
  /** The drag in progress: the pointer, what it drags and the last screen point. */
  private active: { id: number; what: 'move' | 'width'; sx: number; sy: number } | null = null;

  constructor(private readonly doc: Document, private readonly root: HTMLElement, private readonly pageVisible: () => boolean,
    private readonly post: (m: ToMain) => void = () => undefined) {}

  /** The config message. */
  setConfig(c: Config): void { this.config = c; this.dirty = true; this.flush(); }
  /** The hud message. */
  setModel(m: HudModel): void { this.model = m; this.dirty = true; this.flush(); }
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

  // ---- small writers: an equal value writes nothing -------------------------------------------------------------------------------

  private el(tag: string, cls: string | null, t?: string): HTMLElement {
    const e = this.doc.createElement(tag);
    if (cls !== null) e.setAttribute('class', cls);
    if (t !== undefined) e.setAttribute('data-t', t);
    return e;
  }
  private txt(parent: Element, v = ''): Text { const n = this.doc.createTextNode(v); parent.appendChild(n); return n; }
  private span(cls: string | null, t?: string, text?: string): { el: HTMLElement; text: Text } {
    const e = this.el('span', cls, t);
    return { el: e, text: this.txt(e, text) };
  }
  private icon(href: string): { svg: Element; use: Element } {
    const svg = this.doc.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'ab-ico'); svg.setAttribute('aria-hidden', 'true');
    const use = this.doc.createElementNS(SVG, 'use');
    use.setAttribute('href', href);
    svg.appendChild(use);
    return { svg, use };
  }
  private attr(e: Element, name: string, v: string | null): void {
    if (e.getAttribute(name) === v) return;
    if (v === null) e.removeAttribute(name); else e.setAttribute(name, v);
  }
  private put(n: Text, v: string): void { if (n.data !== v) n.data = v; }

  // ---- the frame ------------------------------------------------------------------------------------------------------------------

  private build(): Pieces {
    const hd = this.el('div', 'ab-hd', 'header');
    hd.appendChild(this.icon('#ab-i-vortex').svg);
    hd.appendChild(this.span('ab-ttl', undefined, 'Abyss').el);
    const room = this.el('span', 'ab-room', 'room');
    const roomText = this.txt(room);
    const tag = this.span('ab-tag', 'room-mode');
    room.appendChild(tag.el);
    const tier = this.span('ab-tw', 'tier-chip');
    hd.appendChild(tier.el);
    const wx = this.el('div', 'ab-wx', 'weather-line');
    wx.appendChild(this.icon('#ab-i-wx').svg);
    const wxS = this.span(null);
    wx.appendChild(wxS.el);
    const part = this.el('div', 'ab-part', 'partial');
    part.setAttribute('role', 'status');
    part.appendChild(this.icon('#ab-i-warn').svg);
    const partS = this.span(null);
    part.appendChild(partS.el);
    const list = this.el('div', 'ab-list', 'list');
    list.setAttribute('role', 'list');
    const empty = this.el('div', 'ab-empty', 'empty');
    const b = this.el('b', null), s = this.el('span', null);
    empty.appendChild(b); empty.appendChild(s);
    return { hd, room, roomText, roomTag: tag.text, tier: tier.el, tierText: tier.text, wx, wxText: wxS.text, part, partText: partS.text, list, empty, emptyTitle: this.txt(b), emptyBody: this.txt(s) };
  }

  private draw(): void {
    const { density, scheme } = this.config;
    if (this.vars !== null) for (const [k, v] of Object.entries(this.vars)) if (this.lastTheme.get(k) !== v) { this.lastTheme.set(k, v); this.doc.documentElement.style.setProperty(k, v); }
    this.attr(this.root, 'role', 'group');
    this.attr(this.root, 'aria-label', 'Abyss overlay');
    this.attr(this.root, 'data-scheme', scheme);
    this.attr(this.root, 'data-density', density);
    const alpha = `${String(this.config.opacity)}%`;
    if (alpha !== this.alpha) { this.alpha = alpha; this.root.style.setProperty('--ab-alpha', alpha); }
    this.attr(this.root, 'data-move', this.move.on ? '1' : null);
    const m = this.model;
    if (m === null) return;
    const p = (this.pieces ??= this.build());
    this.attr(this.root, 'data-state', m.state);
    this.attr(this.root, 'data-partial', m.partial !== null ? '1' : null);

    // header: icon, title, the room (when there is one), the tier chip last
    this.put(p.tierText, m.tierChip.text);
    this.attr(p.tier, 'data-set', m.tierChip.set ? '1' : '0');
    if (m.room !== null) {
      this.put(p.roomText, `Room ${String(m.room.n)}`);
      this.put(p.roomTag, m.room.mode);
      this.attr(p.room, 'data-mode', m.room.mode);
      if (p.room.parentNode === null) p.hd.insertBefore(p.room, p.tier);
    } else if (p.room.parentNode !== null) p.room.remove();
    if (m.weatherLine !== null) this.put(p.wxText, m.weatherLine);
    if (m.partial !== null) this.put(p.partText, m.partial);
    if (m.empty !== null) { this.put(p.emptyTitle, m.empty.title); this.put(p.emptyBody, m.empty.body); }

    // the order of the parts: header, weather line, partial strip, then the list or the empty message
    const want: HTMLElement[] = [];
    if (this.move.on) { const ed = this.edit ?? this.makeEdit(); this.attr(ed.wg, 'data-edge', this.move.grip); want.push(ed.mv, ed.wg); }
    want.push(p.hd);
    if (m.weatherLine !== null) want.push(p.wx);
    if (m.partial !== null) want.push(p.part);
    want.push(m.rows.length > 0 ? p.list : p.empty);
    const have = Array.from(this.root.children);
    if (have.length !== want.length || want.some((e, i) => have[i] !== e)) {
      while (this.root.firstChild !== null) this.root.removeChild(this.root.firstChild);
      for (const e of want) this.root.appendChild(e);
    }
    this.syncRows(m.rows, p.list);
  }

  // ---- move mode ------------------------------------------------------------------------------------------------------------------

  private makeEdit(): NonNullable<OverlayView['edit']> {
    const mv = this.el('div', 'ab-mv', 'move-bar');
    mv.appendChild(this.span('ab-mvl', undefined, 'Drag to move').el);
    const btn = this.el('button', 'ab-done', 'done');
    btn.setAttribute('type', 'button');
    btn.appendChild(this.doc.createTextNode('Done'));
    mv.appendChild(btn);
    const wg = this.el('div', 'ab-wg', 'width-grip');
    wg.setAttribute('aria-hidden', 'true');
    btn.addEventListener('click', () => { this.post({ t: 'done' }); });
    this.grab(mv, 'move', btn);
    this.grab(wg, 'width', null);
    this.edit = { mv, wg };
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

  private syncRows(rows: readonly HudRow[], list: HTMLElement): void {
    const keep = new Set<number>();
    for (const r of rows) keep.add(r.typeId);
    for (const [k, v] of this.rowsById) if (!keep.has(k)) { v.el.remove(); this.rowsById.delete(k); }
    let at: Node | null = list.firstChild;
    for (const r of rows) {
      let v = this.rowsById.get(r.typeId);
      if (v === undefined) { v = this.makeRow(); this.rowsById.set(r.typeId, v); }
      if (at !== v.el) list.insertBefore(v.el, at);
      else at = at.nextSibling;
      this.updateRow(v, r);
    }
  }

  private makeRow(): RowEls {
    const row = this.el('div', 'ab-row', 'row');
    row.setAttribute('role', 'listitem');
    const bd = this.el('span', 'ab-bd', 'band');
    const ic = this.icon('');
    const word = this.span('ab-bd-w');
    bd.appendChild(ic.svg); bd.appendChild(word.el);
    const name = this.el('span', 'ab-nm', 'name');
    const nameText = this.txt(name);
    const count = this.el('span', 'ab-n', 'count');
    const countText = this.txt(count);
    const sub = this.el('span', 'ab-sub');
    const chips = this.el('span', 'ab-fx', 'chips');
    const adv = this.el('span', 'ab-adv', 'advice');
    const dm = this.span('ab-dm', 'damage'), wk = this.span('ab-wk', 'weak');
    adv.appendChild(dm.el); adv.appendChild(wk.el);
    sub.appendChild(chips); sub.appendChild(adv);
    for (const c of [bd, name, count, sub]) row.appendChild(c);
    return { el: row, use: ic.use, word: word.text, name, nameText, hint: null, count, countText, of: null, chips, adv, dm: dm.text, wk: wk.text, rp: null };
  }

  private updateRow(v: RowEls, r: HudRow): void {
    this.attr(v.el, 'data-state', r.state);
    this.attr(v.el, 'data-band', r.band.key);
    this.attr(v.el, 'data-type', String(r.typeId));
    this.attr(v.use, 'href', `#ab-i-${r.band.key}`);
    this.put(v.word, r.band.word);
    this.put(v.nameText, r.name);
    if (r.state === 'quiet' && v.hint === null) { const h = this.span('ab-hint', 'quiet-hint', 'quiet'); v.hint = h.el; v.name.appendChild(h.el); }
    else if (r.state !== 'quiet' && v.hint !== null) { v.hint.remove(); v.hint = null; }
    this.put(v.countText, `x${String(r.count.shown)}`);
    if (r.count.shown < r.count.max) {
      if (v.of === null) { v.of = this.span('ab-of'); v.count.appendChild(v.of.el); }
      this.put(v.of.text, ` of ${String(r.count.max)}`);
    } else if (v.of !== null) { v.of.el.remove(); v.of = null; }
    this.syncChips(v.chips, r.chips);
    this.put(v.dm, r.damage);
    this.put(v.wk, r.weak.text);
    if (r.ramp !== null) {
      if (v.rp === null) { v.rp = this.span('ab-rp', 'ramp'); v.adv.appendChild(v.rp.el); }
      this.put(v.rp.text, r.ramp);
    } else if (v.rp !== null) { v.rp.el.remove(); v.rp = null; }
  }

  /** One chip element per chip, by position; an extra element leaves, a missing one is added. */
  private syncChips(box: HTMLElement, chips: HudRow['chips']): void {
    const have = Array.from(box.children) as HTMLElement[];
    chips.forEach((c, i) => {
      let e = have[i];
      if (e === undefined) { e = this.el('span', 'ab-ew'); e.appendChild(this.doc.createTextNode('')); box.appendChild(e); }
      this.attr(e, 'data-k', c.k);
      this.attr(e, 'title', c.title);
      this.put(e.firstChild as Text, c.label);
    });
    for (let i = have.length - 1; i >= chips.length; i--) have[i]!.remove();
  }
}
