// A copy of the map's minimal fake DOM, with text nodes and the few queries the camps view tests need; the map's page tests share the original (no jsdom in the tree): elements with attributes, children, text, events, focus and a stand-in for layout.
// `fire` calls the element's own listeners; `dispatch` bubbles to the parents and then to the document's (capture listeners of the document run first).
type Fn = (e: any) => void;
export interface Ev { defaultPrevented: boolean; propagationStopped: boolean; target: El | null; preventDefault(): void; stopPropagation(): void; [k: string]: any }
const mkEv = (e: Record<string, unknown>, target: El | null): Ev => {
  const ev: Ev = { defaultPrevented: false, propagationStopped: false, target, ...e, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { ev.propagationStopped = true; } };
  return ev;
};
export class Rect { constructor(public left = 0, public top = 0, public width = 0, public height = 0) {} get right(): number { return this.left + this.width; } get bottom(): number { return this.top + this.height; } }
export class El {
  attrs = new Map<string, string>(); kids: El[] = []; parent: El | null = null; text = ''; clientWidth = 0; clientHeight = 0; hidden = false; id = ''; docRoot = false; scrollTop = 0; isConnected = true; value = ''; checked = false; placeholder = ''; type = '';
  style: Record<string, string> = {}; rect = new Rect(); private on = new Map<string, Fn[]>();
  /** The caret of a text input; null until set. */
  selectionStart: number | null = null; selectionEnd: number | null = null;
  setSelectionRange(start: number, end: number): void { this.selectionStart = start; this.selectionEnd = end; }
  select(): void { this.setSelectionRange(0, this.value.length); }
  constructor(public tag: string, public ownerDocument: Doc) {}
  get className(): string { return this.attrs.get('class') ?? ''; } set className(v: string) { this.attrs.set('class', v); }
  hasClass(c: string): boolean { return this.className.split(/\s+/).includes(c); }
  /** The size the page's layout would give this element: the document's `measure`. */
  get offsetWidth(): number { return this.ownerDocument.measure(this).w; } get offsetHeight(): number { return this.ownerDocument.measure(this).h; }
  getBoundingClientRect(): Rect { return this.rect; }
  scrollIntoView(): void { /* no layout here */ }
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); } getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; } removeAttribute(k: string): void { this.attrs.delete(k); } hasAttribute(k: string): boolean { return this.attrs.has(k); }
  toggleAttribute(k: string, force?: boolean): boolean { const on = force ?? !this.attrs.has(k); if (on) this.attrs.set(k, ''); else this.attrs.delete(k); return on; }
  addEventListener(t: string, f: Fn): void { this.on.set(t, [...(this.on.get(t) ?? []), f]); }
  removeEventListener(t: string, f: Fn): void { this.on.set(t, (this.on.get(t) ?? []).filter(x => x !== f)); }
  fire(t: string, e: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    const ev = mkEv(e, this);
    if (t === 'input') this.edited = true; else if (t === 'change') this.edited = false;
    for (const f of this.on.get(t) ?? []) f(ev);
    return ev;
  }
  /** Like the browser: this element, then each parent, then the document, unless a listener stops it. */
  dispatch(t: string, e: Record<string, unknown> = {}): Ev {
    const ev = mkEv(e, this);
    this.ownerDocument.run(t, ev, true);
    for (let n: El | null = this; n && !ev.propagationStopped; n = n.parent) for (const f of n.on.get(t) ?? []) f(ev);
    if (!ev.propagationStopped) this.ownerDocument.run(t, ev, false);
    return ev;
  }
  /** Text was typed (`input`) since the last `change`. */
  edited = false;
  /** Like Chromium: removing the focused node, or an ancestor of it, from the tree moves focus to the body (here: nothing is focused), and a field with typed text fires `change` before its `blur`. */
  private lose(c: El): void {
    const at = this.ownerDocument.activeElement;
    if (at === null || !c.contains(at)) return;
    this.ownerDocument.activeElement = null;
    if (at.edited) at.fire('change', {});
    at.fire('blur', {});
  }
  /** Nodes that are no longer children. */
  private drop(old: El[], _keep: El[]): void { for (const c of old) { this.lose(c); c.resetScroll(); c.parent = null; } }
  append(...k: El[]): void { for (const c of k) { if (c.parent !== null) c.remove(); c.parent = this; this.kids.push(c); } }
  appendChild(c: El): El { this.append(c); return c; }
  replaceChildren(...k: El[]): void { const old = this.kids; this.kids = []; this.drop(old, []); this.append(...k); }   // like the DOM: every old child is removed first, a re-inserted one included
  remove(): void { if (this.parent) { this.lose(this); this.resetScroll(); this.parent.kids = this.parent.kids.filter(x => x !== this); } this.parent = null; }
  insertBefore(c: El, ref: El | null): El { if (c.parent) c.remove(); const i = ref === null ? -1 : this.kids.indexOf(ref); c.parent = this; if (i < 0) this.kids.push(c); else this.kids.splice(i, 0, c); return c; }
  /** Like Chromium: a node taken out of the tree loses its scroll position (and so do its descendants). */
  private resetScroll(): void { this.scrollTop = 0; for (const k of this.kids) k.resetScroll(); }
  get childNodes(): El[] { return [...this.kids]; }
  get tagName(): string { return this.tag.toUpperCase(); }
  contains(n: El | null): boolean { for (let x = n; x; x = x.parent) if (x === this) return true; return false; }
  get textContent(): string { return this.text + this.kids.map(k => k.textContent).join(''); }
  set textContent(v: string) { const old = this.kids; this.kids = []; this.drop(old, []); this.text = String(v); }
  set innerHTML(_v: string) { throw new Error('innerHTML is never used for a name'); }
  /** Like the browser: focusing a node that is not in the document does nothing. The document is any tree whose top node a test marked with `mount`. */
  focus(): void { let top: El = this; while (top.parent !== null) top = top.parent; if (top.docRoot) this.ownerDocument.activeElement = this; }
  get firstChild(): El | null { return this.kids[0] ?? null; }
  get parentNode(): El | null { return this.parent; }
  get nextSibling(): El | null { return this.parent === null ? null : this.parent.kids[this.parent.kids.indexOf(this) + 1] ?? null; }
  all(): El[] { return this.kids.flatMap(k => [k, ...k.all()]); }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): El[] {
    const m = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(sel); if (!m) throw new Error(`fake selector ${sel}`);
    return this.all().filter(k => (m[2] === undefined ? k.attrs.has(m[1]) : k.attrs.get(m[1]) === m[2]));
  }
}
export interface Doc {
  activeElement: El | null; createElementNS(ns: string, tag: string): El; createElement(tag: string): El; createTextNode(text: string): El;
  measure(el: El): { w: number; h: number }; run(t: string, ev: Ev, capture: boolean): void;
  addEventListener(t: string, f: Fn, capture?: boolean): void; removeEventListener(t: string, f: Fn, capture?: boolean): void; fire(t: string, e?: Record<string, unknown>): Ev;
  defaultView: { addEventListener(t: string, f: Fn): void; removeEventListener(t: string, f: Fn): void; fire(t: string, e?: Record<string, unknown>): Ev };
}
/** A document of its own: a test that needs another size or its own listeners makes one. */
export function makeDoc(): Doc {
  const on = new Map<string, { f: Fn; capture: boolean }[]>(), win = new Map<string, Fn[]>();
  const d: Doc = {
    activeElement: null, createElementNS: (_ns, tag) => new El(tag, d), createElement: tag => new El(tag, d), createTextNode: text => { const t = new El('#text', d); t.text = text; return t; }, measure: () => ({ w: 0, h: 0 }),
    run(t, ev, capture) { for (const l of [...(on.get(t) ?? [])]) if (l.capture === capture) l.f(ev); },
    addEventListener(t, f, capture = false) { on.set(t, [...(on.get(t) ?? []), { f, capture }]); },
    removeEventListener(t, f, capture = false) { on.set(t, (on.get(t) ?? []).filter(l => l.f !== f || l.capture !== capture)); },
    /** Capture listeners first (they may stop the event), then the bubbling ones. */
    fire(t, e = {}) { const ev = mkEv(e, null); d.run(t, ev, true); if (!ev.propagationStopped) d.run(t, ev, false); return ev; },
    defaultView: {
      addEventListener: (t, f) => { win.set(t, [...(win.get(t) ?? []), f]); }, removeEventListener: (t, f) => { win.set(t, (win.get(t) ?? []).filter(x => x !== f)); },
      fire: (t, e = {}) => { const ev = mkEv(e, null); for (const f of [...(win.get(t) ?? [])]) f(ev); return ev; },
    },
  };
  return d;
}
export const doc: Doc = makeDoc();
/** Marks a test's root as the document, so nodes under it can take the focus (a tree the code built and has not attached yet cannot). */
export function mount<T extends El>(e: T): T { e.docRoot = true; return e; }
/**
 * The browser's focus move out of a text input, closer to Chromium than a bare `change` with the input still focused: a Tab keydown when
 * `tab` is given; the focus cleared (Chromium clears the focused element before the blur path, where a text input's `change` runs);
 * `change` unless `change` is false (no edit, no `change`); `blur`; then `to` takes the focus only if no handler set one and it can (a
 * disabled node cannot, and `focus` itself refuses a node not in the document). `to` null: the focus stays on the body (a click on a node
 * that takes no focus).
 */
export function moveFocus(from: El, to: El | null, o: { tab?: 'next' | 'prev'; change?: boolean } = {}): void {
  const d = from.ownerDocument;
  if (o.tab !== undefined) from.fire('keydown', { key: 'Tab', shiftKey: o.tab === 'prev' });
  d.activeElement = null;
  if (o.change ?? true) from.fire('change', {});
  from.fire('blur', {});
  if (d.activeElement === null && to !== null && !to.hasAttribute('disabled')) to.focus();
}
