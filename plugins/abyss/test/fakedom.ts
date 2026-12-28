// A small fake DOM for the overlay view tests: elements and text nodes with the members the view uses, and a write counter on the document
// so a test can tell "no DOM write" from "a write". No jsdom, no parsing, and no cycles are kept in assertion output (parent is a getter).
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export class FDoc {
  writes = 0;
  visibilityState: 'visible' | 'hidden' = 'visible';
  activeElement: FEl | null = null;
  created = 0;
  readonly documentElement: FEl = new FEl(this, 'html');
  createElement(tag: string): FEl { return new FEl(this, tag); }
  createElementNS(_ns: string, tag: string): FEl { return new FEl(this, tag); }
  createTextNode(data: string): FText { this.created++; return new FText(this, data); }
  private handlers = new Map<string, Array<(e: unknown) => void>>();
  /** Document-level listeners (the third argument, capture, is accepted and ignored: one phase only). */
  addEventListener(type: string, fn: (e: unknown) => void, _capture?: boolean): void { const l = this.handlers.get(type) ?? []; l.push(fn); this.handlers.set(type, l); }
  /** Fires a document-level event; the returned object shows whether a handler called preventDefault or stopPropagation. */
  fireDoc(type: string, init: Record<string, unknown> = {}): FEvent {
    const e: FEvent = { type, target: this.documentElement, defaultPrevented: false, stopped: false, preventDefault(): void { e.defaultPrevented = true; }, stopPropagation(): void { e.stopped = true; }, ...init };
    for (const fn of this.handlers.get(type) ?? []) fn(e);
    return e;
  }
  /** The window: blur and focus listeners. */
  readonly defaultView = new FWin();
}

export interface FEvent { type: string; target: unknown; defaultPrevented: boolean; stopped: boolean; preventDefault(): void; stopPropagation(): void; [k: string]: unknown }

export class FWin {
  private handlers = new Map<string, Array<(e: unknown) => void>>();
  addEventListener(type: string, fn: (e: unknown) => void): void { const l = this.handlers.get(type) ?? []; l.push(fn); this.handlers.set(type, l); }
  fire(type: string): void { for (const fn of this.handlers.get(type) ?? []) fn({ type }); }
}

export class FText {
  private d: string;
  parent: FEl | null = null;
  constructor(private readonly doc: FDoc, data: string) { this.d = data; }
  get data(): string { return this.d; }
  set data(v: string) { this.doc.writes++; this.d = v; }
  get textContent(): string { return this.d; }
  get parentNode(): FEl | null { return this.parent; }
  get nextSibling(): FNode | null { const k = this.parent?.childNodes ?? []; return k[k.indexOf(this) + 1] ?? null; }
  remove(): void { this.parent?.removeChild(this); }
}

export type FNode = FEl | FText;

export class FEl {
  private kids: FNode[] = [];
  private att = new Map<string, string>();
  parent: FEl | null = null;
  /** The form properties the main page sets. */
  value = ''; checked = false; disabled = false;
  private props = new Map<string, string>();
  readonly style = { setProperty: (k: string, v: string): void => { this.doc.writes++; this.props.set(k, v); }, getPropertyValue: (k: string): string => this.props.get(k) ?? '' };
  constructor(private readonly doc: FDoc, readonly tag: string) { doc.created++; }
  get parentNode(): FEl | null { return this.parent; }
  get nextSibling(): FNode | null { const k = this.parent?.childNodes ?? []; return k[k.indexOf(this) + 1] ?? null; }
  get children(): FEl[] { return this.kids.filter((k): k is FEl => k instanceof FEl); }
  get childNodes(): FNode[] { return this.kids; }
  get firstChild(): FNode | null { return this.kids[0] ?? null; }
  get textContent(): string { return this.kids.map((k) => k.textContent).join(''); }
  set textContent(v: string) { this.doc.writes++; for (const k of this.kids) k.parent = null; this.kids = [new FText(this.doc, v)]; this.kids[0]!.parent = this; }
  getAttribute(n: string): string | null { return this.att.get(n) ?? null; }
  hasAttribute(n: string): boolean { return this.att.has(n); }
  setAttribute(n: string, v: string): void { this.doc.writes++; this.att.set(n, v); }
  removeAttribute(n: string): void { this.doc.writes++; this.att.delete(n); }
  set className(v: string) { this.setAttribute('class', v); }
  get className(): string { return this.att.get('class') ?? ''; }
  private detach(n: FNode): void { if (n.parent !== null) n.parent.removeChild(n); }
  appendChild<T extends FNode>(n: T): T { this.doc.writes++; this.detach(n); n.parent = this; this.kids.push(n); return n; }
  append(...ns: FNode[]): void { for (const n of ns) this.appendChild(n); }
  insertBefore<T extends FNode>(n: T, ref: FNode | null): T {
    this.doc.writes++; this.detach(n);
    const at = ref === null ? this.kids.length : this.kids.indexOf(ref);
    n.parent = this; this.kids.splice(at < 0 ? this.kids.length : at, 0, n); return n;
  }
  removeChild<T extends FNode>(n: T): T { this.doc.writes++; this.kids = this.kids.filter((k) => k !== n); n.parent = null; return n; }
  remove(): void { this.parent?.removeChild(this); }
  focus(): void { this.doc.activeElement = this; }
  private handlers = new Map<string, Array<(e: unknown) => void>>();
  addEventListener(type: string, fn: (e: unknown) => void): void { const l = this.handlers.get(type) ?? []; l.push(fn); this.handlers.set(type, l); }
  /** Runs the handlers of `type`, as the browser would on a click, input or change. */
  fire(type: string, init: Record<string, unknown> = {}): void { for (const fn of this.handlers.get(type) ?? []) fn({ type, target: this, ...init }); }
  /** Pointer capture: the pointer ids held, and a switch that makes the next capture throw (as a browser does for an unknown pointer). */
  captured = new Set<number>();
  captureThrows = false;
  setPointerCapture(id: number): void { if (this.captureThrows) throw new Error('NotFoundError'); this.captured.add(id); }
  releasePointerCapture(id: number): void { this.captured.delete(id); }
  hasPointerCapture(id: number): boolean { return this.captured.has(id); }
  /** Breadth-agnostic walk in document order. */
  all(): FEl[] { const out: FEl[] = []; const w = (e: FEl): void => { for (const c of e.children) { out.push(c); w(c); } }; w(this); return out; }
  /** Simple selectors joined by spaces (descendants): `[data-t="x"]`, `.class` or a tag name. */
  querySelectorAll(sel: string): FEl[] {
    const parts = sel.trim().split(/\s+/);
    const match = (e: FEl, p: string): boolean => {
      const t = /^\[data-t="([^"]+)"\]$/.exec(p), c = /^\.([a-z0-9-]+)$/.exec(p);
      return t !== null ? e.getAttribute('data-t') === t[1] : c !== null ? e.className.split(/\s+/).includes(c[1]!) : e.tag === p;
    };
    let scope: FEl[] = [this];
    for (const p of parts) {
      const next = new Set<FEl>();
      for (const s of scope) for (const e of s.all()) if (match(e, p)) next.add(e);
      scope = [...next];
    }
    return scope;
  }
  querySelector(sel: string): FEl | null { return this.querySelectorAll(sel)[0] ?? null; }
}

export const asDoc = (d: FDoc): Any => d;
