// A small fake DOM for the view tests (modelled on plugins/aichat/test/fakedom.ts). Elements have classList, attributes, dataset, style, children, text,
// listeners with bubbling dispatch, focus, tabindex and a tiny selector engine (tag, .class, [attr], [attr="v"], descendant, comma). Setting innerHTML,
// outerHTML or calling insertAdjacentHTML THROWS, so a view that builds markup from a string fails its test.
// Everything drawn is recorded in RECORD (every class, attribute with value, inline style property, tag): boards.ts `drawnOffBoards` compares it with the boards.
type Listener = (e: FakeEvent) => void;
export interface FakeEvent {
  type: string; target: FakeNode; currentTarget: FakeNode | null; key?: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean;
  isComposing?: boolean; defaultPrevented: boolean; propagationStopped: boolean; bubbles: boolean; preventDefault(): void; stopPropagation(): void;
  [extra: string]: unknown;
}
export type EventInit = Partial<Omit<FakeEvent, 'type' | 'target' | 'currentTarget' | 'defaultPrevented' | 'propagationStopped' | 'preventDefault' | 'stopPropagation'>>;

export interface Recorder { classes: Set<string>; attrs: Map<string, Set<string>>; styleProps: Set<string>; tags: Set<string> }
export const RECORD: Recorder = { classes: new Set(), attrs: new Map(), styleProps: new Set(), tags: new Set() };
export function resetRecord(): void { RECORD.classes.clear(); RECORD.attrs.clear(); RECORD.styleProps.clear(); RECORD.tags.clear(); }
function recordAttr(k: string, v: string): void {
  if (k === 'class') { for (const c of v.split(/\s+/)) if (c !== '') RECORD.classes.add(c); return; }
  const set = RECORD.attrs.get(k) ?? new Set<string>();
  set.add(v);
  RECORD.attrs.set(k, set);
}
import { SCOPE_OFFENCES, hookScopeExit, scopeOfAttr, scopeOfText } from './scope.js';
hookScopeExit();
const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

// ---- selectors --------------------------------------------------------------------------------------------------------------------------------------------
interface Simple { tag: string | null; classes: string[]; attrs: Array<[string, string | null]> }
function parseSimple(s: string): Simple {
  const out: Simple = { tag: null, classes: [], attrs: [] };
  const re = /^([a-zA-Z][a-zA-Z0-9]*)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z:-]+)(?:="([^"]*)")?\]/y;
  let m: RegExpExecArray | null;
  let pos = 0;
  while (pos < s.length && (re.lastIndex = pos, m = re.exec(s)) !== null) {
    if (m[1] !== undefined) out.tag = m[1].toLowerCase();
    else if (m[2] !== undefined) out.classes.push(m[2]);
    else out.attrs.push([m[3], m[4] ?? null]);
    pos = re.lastIndex;
  }
  if (pos !== s.length) throw new Error(`fake DOM: unsupported selector part "${s}"`);
  return out;
}
function matchesSimple(n: FakeNode, s: Simple): boolean {
  if (s.tag !== null && n.tagName !== s.tag) return false;
  const cl = n.classNames();
  if (!s.classes.every((c) => cl.includes(c))) return false;
  return s.attrs.every(([k, v]) => (v === null ? n.hasAttribute(k) : n.getAttribute(k) === v));
}
type Step = { simple: Simple; combinator: ' ' | '>' | null };
function parseChain(alt: string): Step[] {
  const out: Step[] = [];
  let comb: ' ' | '>' | null = null;
  for (const tok of alt.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/)) {
    if (tok === '>') { comb = '>'; continue; }
    out.push({ simple: parseSimple(tok), combinator: out.length === 0 ? null : (comb ?? ' ') });
    comb = null;
  }
  return out;
}
function matchesFrom(n: FakeNode, steps: Step[], i: number): boolean {
  if (!matchesSimple(n, steps[i].simple)) return false;
  if (i === 0) return true;
  const comb = steps[i].combinator;
  for (let a = n.parentNode; a !== null; a = a.parentNode) {
    if (a.nodeType === 1 && matchesFrom(a, steps, i - 1)) return true;
    if (comb === '>') return false;
  }
  return false;
}
function matchesSelector(n: FakeNode, sel: string): boolean {
  return sel.split(',').some((alt) => matchesFrom(n, parseChain(alt), parseChain(alt).length - 1));
}

export class FakeNode {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attrs = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  data = '';
  value = '';
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 0;
  clientTop = 0;
  clientLeft = 0;
  readonly style: { setProperty(k: string, v: string): void; removeProperty(k: string): void; getPropertyValue(k: string): string; props: Map<string, string> };
  readonly classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): boolean; contains(c: string): boolean; readonly length: number };
  readonly dataset: Record<string, string | undefined>;
  constructor(readonly doc: FakeDocument, readonly tagName: string, readonly ns: string | null = null) {
    // assert.equal prints operands with depth 1000 and the test runner structured-clones them: the links to the document, the parent, the children, the
    // listeners and the helpers must not be enumerable, or one failing check walks the whole tree.
    for (const k of ['doc', 'parentNode', 'childNodes', 'listeners']) Object.defineProperty(this, k, { enumerable: false });
    RECORD.tags.add(tagName);
    const props = new Map<string, string>();
    this.style = {
      props,
      setProperty: (k, v) => { RECORD.styleProps.add(k); props.set(k, v); },
      removeProperty: (k) => { props.delete(k); },
      getPropertyValue: (k) => props.get(k) ?? '',
    };
    const self = this;
    this.classList = {
      add: (...c) => { self.setClasses([...self.classNames(), ...c.filter((x) => !self.classNames().includes(x))]); },
      remove: (...c) => { self.setClasses(self.classNames().filter((x) => !c.includes(x))); },
      toggle: (c, force) => { const has = self.classNames().includes(c); const want = force ?? !has; if (want) this.classList.add(c); else this.classList.remove(c); return want; },
      contains: (c) => self.classNames().includes(c),
      get length() { return self.classNames().length; },
    };
    this.dataset = new Proxy({}, {
      get: (_t, p) => (typeof p === 'string' ? (self.getAttribute(`data-${kebab(p)}`) ?? undefined) : undefined),
      set: (_t, p, v) => { if (typeof p === 'string') self.setAttribute(`data-${kebab(p)}`, String(v)); return true; },
      deleteProperty: (_t, p) => { if (typeof p === 'string') self.removeAttribute(`data-${kebab(p)}`); return true; },
    }) as Record<string, string | undefined>;
    for (const k of ['style', 'classList', 'dataset']) Object.defineProperty(this, k, { enumerable: false });
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    if (this.nodeType === 3) return `#text ${JSON.stringify(this.data.slice(0, 30))}`;
    const c = this.getAttribute('class');
    return `<${this.tagName}${c === null ? '' : ` class="${c}"`}>`;
  }

  classNames(): string[] { return (this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean); }
  private setClasses(c: string[]): void { if (c.length === 0) this.attrs.delete('class'); else this.setAttribute('class', c.join(' ')); }
  get className(): string { return this.attrs.get('class') ?? ''; }
  set className(v: string) { this.setAttribute('class', v); }
  get id(): string { return this.attrs.get('id') ?? ''; }
  set id(v: string) { this.setAttribute('id', v); }
  get tabIndex(): number { const t = this.attrs.get('tabindex'); return t === undefined ? -1 : Number(t); }
  set tabIndex(v: number) { this.setAttribute('tabindex', String(v)); }
  get hidden(): boolean { return this.hasAttribute('hidden'); }
  set hidden(v: boolean) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled(): boolean { return this.hasAttribute('disabled'); }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get ownerDocument(): FakeDocument { return this.doc; }
  get parentElement(): FakeNode | null { return this.parentNode; }
  get children(): FakeNode[] { return this.childNodes.filter((c) => c.nodeType === 1); }
  get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null; }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  get nextSibling(): FakeNode | null { const p = this.parentNode; return p === null ? null : (p.childNodes[p.childNodes.indexOf(this) + 1] ?? null); }
  get previousSibling(): FakeNode | null { const p = this.parentNode; return p === null ? null : (p.childNodes[p.childNodes.indexOf(this) - 1] ?? null); }

  appendChild<T extends FakeNode>(n: T): T { return this.insertBefore(n, null); }
  append(...kids: Array<FakeNode | string>): void { for (const k of kids) this.appendChild(typeof k === 'string' ? this.doc.createTextNode(k) : k); }
  insertBefore<T extends FakeNode>(n: T, ref: FakeNode | null): T {
    n.parentNode?.removeChild(n);
    const i = ref === null ? this.childNodes.length : this.childNodes.indexOf(ref);
    this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, n);
    n.parentNode = this;
    return n;
  }
  removeChild<T extends FakeNode>(n: T): T {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = null; if (this.doc.activeElement !== null && n.contains(this.doc.activeElement)) this.doc.activeElement = this.doc.body; }   // a browser moves the focus to the body
    return n;
  }
  remove(): void { this.parentNode?.removeChild(this); }
  replaceChildren(...kids: Array<FakeNode | string>): void {
    for (const c of [...this.childNodes]) this.removeChild(c);
    this.append(...kids);
  }
  contains(n: FakeNode | null): boolean { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }

  setAttribute(k: string, v: string): void { const s = String(v); this.attrs.set(k, s); recordAttr(k, s); SCOPE_OFFENCES.push(...scopeOfAttr(k, s)); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  removeAttribute(k: string): void { this.attrs.delete(k); }

  addEventListener(t: string, f: Listener): void { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]); }
  removeEventListener(t: string, f: Listener): void { this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== f)); }
  /** Dispatches an event at this node and bubbles it to the ancestors and the document (unless a listener stops it). Returns the event (`defaultPrevented`). */
  dispatch(type: string, init: EventInit = {}): FakeEvent {
    const e: FakeEvent = {
      type, target: this, currentTarget: null, bubbles: true, isTrusted: true, defaultPrevented: false, propagationStopped: false,
      preventDefault() { e.defaultPrevented = true; }, stopPropagation() { e.propagationStopped = true; }, ...init,
    };
    for (let n: FakeNode | null = this; n !== null && !e.propagationStopped; n = n.parentNode) {
      e.currentTarget = n;
      for (const f of n.listeners.get(type) ?? []) f(e);
      if (!e.bubbles) break;
    }
    if (!e.propagationStopped && e.bubbles) { e.currentTarget = null; for (const f of this.doc.listeners.get(type) ?? []) f(e); }
    return e;
  }
  /** Alias kept for tests written against the aichat fake. */
  fire(type: string, init: EventInit = {}): FakeEvent { return this.dispatch(type, init); }
  key(key: string, init: EventInit = {}): FakeEvent { return this.dispatch('keydown', { key, ...init }); }
  /** Like HTMLElement.click() in a browser: the event is NOT trusted. A test of a user's click uses dispatch('click'). */
  click(): void { if (!this.hasAttribute('disabled')) this.dispatch('click', { isTrusted: false }); }

  focus(): void {
    if (this.hasAttribute('disabled')) return;
    const prev = this.doc.activeElement;
    if (prev === this) return;
    prev?.dispatch('blur', { bubbles: false });
    this.doc.activeElement = this;
    this.doc.focusLog.push(this);
    this.dispatch('focus', { bubbles: false, relatedTarget: prev });
  }
  blur(): void { if (this.doc.activeElement === this) { this.doc.activeElement = null; this.dispatch('blur', { bubbles: false }); } }
  select(): void { this.doc.selection = this; }
  /** Layout is not simulated; the calls are logged (`doc.scrolled`). */
  scrollIntoView(opts?: unknown): void { this.doc.scrolled.push({ node: this, opts }); }
  /** Adds to scrollTop (the call is logged in `doc.scrollBys`); takes `({ top })` or `(x, y)`. */
  scrollBy(a: number | { top?: number; left?: number }, b?: number): void {
    const dy = typeof a === 'number' ? (b ?? 0) : (a.top ?? 0);
    this.doc.scrollBys.push({ node: this, dy });
    this.scrollTop += dy;
  }
  getBoundingClientRect(): { x: number; y: number; width: number; height: number; top: number; left: number; right: number; bottom: number } {
    return { x: 0, y: 0, width: this.clientWidth, height: this.clientHeight, top: 0, left: 0, right: this.clientWidth, bottom: this.clientHeight };
  }

  /** Descendants in document order. */
  descendants(): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelectorAll(sel: string): FakeNode[] { return this.descendants().filter((n) => matchesSelector(n, sel)); }
  querySelector(sel: string): FakeNode | null { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel: string): FakeNode | null { for (let n: FakeNode | null = this; n !== null; n = n.parentNode) if (n.nodeType === 1 && matchesSelector(n, sel)) return n; return null; }
  matches(sel: string): boolean { return matchesSelector(this, sel); }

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
  created: FakeNode[] = [];
  scrolled: Array<{ node: FakeNode; opts: unknown }> = [];
  scrollBys: Array<{ node: FakeNode; dy: number }> = [];
  readonly documentElement: FakeNode;
  readonly body: FakeNode;
  [Symbol.for('nodejs.util.inspect.custom')](): string { return '<fake document>'; }
  constructor() {
    for (const k of ['focusLog', 'created', 'scrolled', 'scrollBys', 'listeners', 'activeElement', 'selection', 'documentElement', 'body']) Object.defineProperty(this, k, { enumerable: false });
    this.documentElement = this.createElement('html');
    this.body = this.documentElement.appendChild(this.createElement('body'));
  }
  createElement(tag: string): FakeNode { const n = new FakeNode(this, tag.toLowerCase()); this.created.push(n); return n; }
  createElementNS(ns: string, tag: string): FakeNode { const n = new FakeNode(this, tag, ns); this.created.push(n); return n; }
  createTextNode(text: string): FakeNode { const n = new FakeNode(this, '#text'); n.nodeType = 3; n.data = text; SCOPE_OFFENCES.push(...scopeOfText(text)); return n; }
  addEventListener(t: string, f: Listener): void { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]); }
  removeEventListener(t: string, f: Listener): void { this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== f)); }
  querySelector(sel: string): FakeNode | null { return this.documentElement.querySelector(sel); }
  querySelectorAll(sel: string): FakeNode[] { return this.documentElement.querySelectorAll(sel); }
  write(): never { throw new Error('document.write is not allowed'); }
}

/** A fresh document with a mounted root div (class `fm` is the view's to set). */
export function makeDom(): { doc: FakeDocument; root: FakeNode } {
  const doc = new FakeDocument();
  const root = doc.body.appendChild(doc.createElement('div'));
  return { doc, root };
}

// ---- queries: by class, role and accessible name (the boards have no data-t hooks) -----------------------------------------------------------------------
export const byClass = (root: FakeNode, cls: string): FakeNode[] => root.descendants().filter((n) => n.classNames().includes(cls));
export const byRole = (root: FakeNode, role: string): FakeNode[] => root.descendants().filter((n) => n.getAttribute('role') === role);
/** The accessible name: aria-label, else the text content. */
export const nameOf = (n: FakeNode): string => n.getAttribute('aria-label') ?? n.textContent.trim();
export const byName = (root: FakeNode, name: string | RegExp, role?: string): FakeNode[] =>
  root.descendants().filter((n) => (role === undefined || n.getAttribute('role') === role || n.tagName === role) && (typeof name === 'string' ? nameOf(n) === name : name.test(nameOf(n))));
export function one(nodes: FakeNode[], what = 'node'): FakeNode {
  if (nodes.length !== 1) throw new Error(`expected one ${what}, found ${nodes.length}`);
  return nodes[0];
}
/** Elements that take Tab focus: tabindex >= 0, buttons, inputs, textareas, selects, not disabled, not hidden. */
export function focusables(root: FakeNode): FakeNode[] {
  return root.descendants().filter((n) => !n.hasAttribute('disabled') && !n.hasAttribute('hidden') && (n.tabIndex >= 0 || ['button', 'input', 'textarea', 'select'].includes(n.tagName)) && n.getAttribute('tabindex') !== '-1');
}
