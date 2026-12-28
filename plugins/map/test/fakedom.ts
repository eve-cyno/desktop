// The minimal fake DOM the map's page tests share (no jsdom in the tree): elements with attributes, children, text, events, focus and a stand-in for layout.
// `fire` calls the element's own listeners; `dispatch` bubbles to the parents and then to the document's (capture listeners of the document run first).
type Fn = (e: any) => void;
export interface Ev { defaultPrevented: boolean; propagationStopped: boolean; target: El | null; preventDefault(): void; stopPropagation(): void; [k: string]: any }
const mkEv = (e: Record<string, unknown>, target: El | null): Ev => {
  const ev: Ev = { defaultPrevented: false, propagationStopped: false, target, ...e, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { ev.propagationStopped = true; } };
  return ev;
};
export class Rect { constructor(public left = 0, public top = 0, public width = 0, public height = 0) {} get right(): number { return this.left + this.width; } get bottom(): number { return this.top + this.height; } }
export class El {
  attrs = new Map<string, string>(); kids: El[] = []; parent: El | null = null; text = ''; clientWidth = 0; clientHeight = 0; hidden = false; id = ''; scrollTop = 0; isConnected = true;
  style: Record<string, string> = {}; rect = new Rect(); private on = new Map<string, Fn[]>();
  constructor(public tag: string, public ownerDocument: Doc) {}
  get className(): string { return this.attrs.get('class') ?? ''; } set className(v: string) { this.attrs.set('class', v); }
  hasClass(c: string): boolean { return this.className.split(/\s+/).includes(c); }
  /** The size the page's layout would give this element: the document's `measure`. */
  get offsetWidth(): number { return this.ownerDocument.measure(this).w; } get offsetHeight(): number { return this.ownerDocument.measure(this).h; }
  getBoundingClientRect(): Rect { return this.rect; }
  scrollIntoView(): void { /* no layout here */ }
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); } getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; } removeAttribute(k: string): void { this.attrs.delete(k); } hasAttribute(k: string): boolean { return this.attrs.has(k); }
  addEventListener(t: string, f: Fn): void { this.on.set(t, [...(this.on.get(t) ?? []), f]); }
  removeEventListener(t: string, f: Fn): void { this.on.set(t, (this.on.get(t) ?? []).filter(x => x !== f)); }
  fire(t: string, e: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    const ev = mkEv(e, this);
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
  append(...k: (El | string)[]): void { for (const x of k) { const c = typeof x === 'string' ? Object.assign(new El('#text', this.ownerDocument), { text: x }) : x; c.parent = this; this.kids.push(c); } }
  insertBefore(c: El, ref: El | null): El { if (!ref) { this.append(c); return c; } c.parent = this; this.kids.splice(this.kids.indexOf(ref), 0, c); return c; }
  appendChild(c: El): El { this.append(c); return c; }
  replaceChildren(...k: El[]): void { this.kids = []; this.append(...k); }
  remove(): void { if (this.parent) this.parent.kids = this.parent.kids.filter(x => x !== this); this.parent = null; }
  contains(n: El | null): boolean { for (let x = n; x; x = x.parent) if (x === this) return true; return false; }
  get textContent(): string { return this.text + this.kids.map(k => k.textContent).join(''); }
  set textContent(v: string) { this.kids = []; this.text = String(v); }
  set innerHTML(_v: string) { throw new Error('innerHTML is never used for a name'); }
  get children(): El[] { return this.kids.filter(k => k.tag !== '#text'); } get firstElementChild(): El | null { return this.children[0] ?? null; }
  get previousElementSibling(): El | null { const c = this.parent?.children ?? []; return c[c.indexOf(this) - 1] ?? null; }
  replaceWith(n: El): void { const p = this.parent; if (!p) return; n.parent = p; p.kids[p.kids.indexOf(this)] = n; this.parent = null; }
  after(n: El): void { const p = this.parent; if (p) { n.remove(); n.parent = p; p.kids.splice(p.kids.indexOf(this) + 1, 0, n); } }
  toggleAttribute(k: string, on?: boolean): void { const v = on ?? !this.attrs.has(k); if (v) this.attrs.set(k, ''); else this.attrs.delete(k); }
  focus(): void { this.ownerDocument.activeElement = this; }
  all(): El[] { return this.kids.flatMap(k => [k, ...k.all()]); }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): El[] {
    const cls = /^\.([\w-]+)$/.exec(sel); if (cls) return this.all().filter(k => k.hasClass(cls[1]));
    const tag = /^[a-z]+$/.exec(sel); if (tag) return this.all().filter(k => k.tag === sel);
    const m = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(sel); if (!m) throw new Error(`fake selector ${sel}`);
    return this.all().filter(k => (m[2] === undefined ? k.attrs.has(m[1]) : k.attrs.get(m[1]) === m[2]));
  }
}
export interface Doc {
  activeElement: El | null; createElementNS(ns: string, tag: string): El; createElement(tag: string): El;
  measure(el: El): { w: number; h: number }; run(t: string, ev: Ev, capture: boolean): void;
  addEventListener(t: string, f: Fn, capture?: boolean): void; removeEventListener(t: string, f: Fn, capture?: boolean): void; fire(t: string, e?: Record<string, unknown>): Ev;
  defaultView: { addEventListener(t: string, f: Fn): void; removeEventListener(t: string, f: Fn): void; fire(t: string, e?: Record<string, unknown>): Ev };
}
/** A document of its own: a test that needs another size or its own listeners makes one. */
export function makeDoc(): Doc {
  const on = new Map<string, { f: Fn; capture: boolean }[]>(), win = new Map<string, Fn[]>();
  const d: Doc = {
    activeElement: null, createElementNS: (_ns, tag) => new El(tag, d), createElement: tag => new El(tag, d), measure: () => ({ w: 0, h: 0 }),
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
