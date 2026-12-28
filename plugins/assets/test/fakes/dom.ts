// Copy of plugins/aichat/test/fakedom.ts without the chat-only DRAWN sets. A small fake DOM for the view tests: elements with attributes, children, text, listeners, focus and values. Parsing markup is not here on purpose:
// setting innerHTML, outerHTML or calling insertAdjacentHTML throws, so a view that builds markup from a string fails its test.
type Listener = (e: FakeEvent) => void;
export type FakeEvent = { type: string; target: FakeNode; key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number; defaultPrevented: boolean; preventDefault(): void };

export class FakeNode {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attrs = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  data = '';
  // plain properties the view reads or writes
  value = '';
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 0;
  offsetHeight = 0;
  selected = false;
  /** Set when the node was taken out of its parent, cleared when it is put back. A node under a detached ancestor is detached too (`isDetached`). */
  detached = false;
  constructor(readonly doc: FakeDocument, readonly tagName: string, readonly ns: string | null = null) {
    // assert.equal prints its operands with customInspect off and depth 1000, and the node test runner structured-clones them: the links to the
    // document, the parent, the children and the listeners must not be enumerable, or one failing check walks the whole tree (and the document's list of every node).
    for (const k of ['doc', 'parentNode', 'childNodes', 'listeners']) Object.defineProperty(this, k, { enumerable: false });
  }

  /** One short line for util.inspect, so a failing assert never dumps the whole tree and the document behind `doc`. */
  [Symbol.for('nodejs.util.inspect.custom')](): string { return this.label(); }
  label(): string {
    if (this.nodeType === 3) return `#text ${JSON.stringify(this.data.slice(0, 30))}`;
    const t = this.getAttribute('data-t'), c = this.getAttribute('class');
    return `<${this.tagName}${t === null ? '' : ` data-t="${t}"`}${c === null ? '' : ` class="${c.slice(0, 60)}"`}>`;
  }

  /** Non-cyclic JSON: JSON.stringify of a node (or of a structure holding one) never walks parent, children or document. */
  toJSON(): string { return this.label(); }

  get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null; }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }

  appendChild<T extends FakeNode>(n: T): T { return this.insertBefore(n, null); }
  insertBefore<T extends FakeNode>(n: T, ref: FakeNode | null): T {
    n.parentNode?.removeChild(n);
    const i = ref === null ? this.childNodes.length : this.childNodes.indexOf(ref);
    this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, n);
    n.parentNode = this;
    n.detached = false;
    return n;
  }
  removeChild<T extends FakeNode>(n: T): T {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = null; n.detached = true; if (this.doc.activeElement === n || n.contains(this.doc.activeElement)) this.doc.activeElement = null; }
    return n;
  }
  /** True when this node, or an ancestor, was removed from its parent and not put back. A real browser does not focus such an element. */
  isDetached(): boolean { for (let x: FakeNode | null = this; x; x = x.parentNode) if (x.detached) return true; return false; }
  remove(): void { this.parentNode?.removeChild(this); }
  replaceChildren(...kids: FakeNode[]): void { for (const c of [...this.childNodes]) this.removeChild(c); for (const k of kids) this.appendChild(k); }
  contains(n: FakeNode | null): boolean { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  removeAttribute(k: string): void { this.attrs.delete(k); }

  addEventListener(t: string, f: Listener): void { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]); }
  /** Runs the listeners of `type` on this element (and not on its ancestors). Returns the event so a test can read `defaultPrevented`. */
  fire(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const e: FakeEvent = { type, target: this, defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, ...init };
    for (const f of this.listeners.get(type) ?? []) f(e);
    return e;
  }
  click(): void { if (!this.hasAttribute('disabled')) this.fire('click'); }

  focus(): void { if (!this.hasAttribute('disabled') && !this.isDetached()) { this.doc.activeElement = this; this.doc.focusLog.push(this); } }
  select(): void { this.doc.selection = this; }

  get textContent(): string { return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.replaceChildren(...(v === '' ? [] : [this.doc.createTextNode(v)])); }

  set innerHTML(_v: string) { throw new Error('innerHTML is not allowed'); }
  get innerHTML(): string { throw new Error('innerHTML is not allowed'); }
  set outerHTML(_v: string) { throw new Error('outerHTML is not allowed'); }
  insertAdjacentHTML(): never { throw new Error('insertAdjacentHTML is not allowed'); }
}

export class FakeDocument {
  activeElement: FakeNode | null = null;
  focusLog: FakeNode[] = [];
  selection: FakeNode | null = null;
  visibilityState = 'visible';
  listeners = new Map<string, Listener[]>();
  copied: string[] = [];
  /** What execCommand('copy') answers; when true it records the selected text. */
  copyWorks = true;
  created: FakeNode[] = [];
  [Symbol.for('nodejs.util.inspect.custom')](): string { return '<fake document>'; }
  constructor() { for (const k of ['focusLog', 'created', 'copied', 'listeners', 'activeElement', 'selection']) Object.defineProperty(this, k, { enumerable: false }); }

  createElement(tag: string): FakeNode { const n = new FakeNode(this, tag.toLowerCase()); this.created.push(n); return n; }
  createElementNS(ns: string, tag: string): FakeNode { const n = new FakeNode(this, tag, ns); this.created.push(n); return n; }
  createTextNode(text: string): FakeNode { const n = new FakeNode(this, '#text'); n.nodeType = 3; n.data = text; return n; }
  addEventListener(t: string, f: Listener): void { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]); }
  fire(type: string): void { for (const f of this.listeners.get(type) ?? []) f({ type, target: null as unknown as FakeNode, defaultPrevented: false, preventDefault() {} }); }
  execCommand(cmd: string): boolean {
    if (cmd !== 'copy' || !this.copyWorks) return false;
    this.copied.push(this.selection?.value ?? '');
    return true;
  }
  write(): never { throw new Error('document.write is not allowed'); }
}

export function makeDom(): { doc: FakeDocument; root: FakeNode; win: { listeners: Map<string, Listener[]>; addEventListener(t: string, f: Listener): void; fire(t: string): void } } {
  const doc = new FakeDocument();
  const root = doc.createElement('div');
  const listeners = new Map<string, Listener[]>();
  const win = {
    listeners,
    addEventListener(t: string, f: Listener) { listeners.set(t, [...(listeners.get(t) ?? []), f]); },
    fire(t: string) { for (const f of listeners.get(t) ?? []) f({ type: t, target: root, defaultPrevented: false, preventDefault() {} }); },
  };
  return { doc, root, win };
}

// ---- queries (by data-t or class) -----------------------------------------------------------------------------------------------
export function all(root: FakeNode, hook: string): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (n: FakeNode): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; if (c.getAttribute('data-t') === hook) out.push(c); walk(c); } };
  walk(root);
  return out;
}
export const one = (root: FakeNode, hook: string): FakeNode => {
  const r = all(root, hook);
  if (r.length !== 1) throw new Error(`expected one ${hook}, found ${r.length}`);
  return r[0];
};
export const maybe = (root: FakeNode, hook: string): FakeNode | null => all(root, hook)[0] ?? null;
/** Every element of the tree (text nodes left out). */
export function elements(root: FakeNode): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (n: FakeNode): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; out.push(c); walk(c); } };
  walk(root);
  return out;
}
/** Every element under `root` that carries class `cls`. */
export const byClass = (root: FakeNode, cls: string): FakeNode[] => elements(root).filter((n) => classesOf(n).includes(cls));
export const classesOf = (n: FakeNode): string[] => (n.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
