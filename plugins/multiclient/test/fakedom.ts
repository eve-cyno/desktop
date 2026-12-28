// A small fake DOM for the settings view tests: the view's HTML is parsed into a tree, so closest(), querySelector(All) and the member/group lookups behave as in a
// browser for the selectors the view uses (tag, [attr], [attr="v"], :not([attr]), comma lists, the descendant combinator). No jsdom; no cycles are kept in assertion output.
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export class FEl {
  children: FEl[] = [];
  text = '';
  className = '';
  value = '';
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  constructor(public tag: string, public attrs: Record<string, string> = {}, public parent: FEl | null = null) { if (parent !== null) parent.children.push(this); }
  get parentElement(): FEl | null { return this.parent; }
  get disabled(): boolean { return Object.hasOwn(this.attrs, 'disabled'); }
  get lastElementChild(): FEl | null { return this.children[this.children.length - 1] ?? null; }
  get nextElementSibling(): FEl | null { const s = this.parent?.children ?? []; return s[s.indexOf(this) + 1] ?? null; }
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.text = v; this.children = []; }
  getAttribute(n: string): string | null { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; }
  setAttribute(n: string, v: string): void { this.attrs[n] = v; }
  removeAttribute(n: string): void { delete this.attrs[n]; }
  contains(o: FEl | null): boolean { for (let c = o; c !== null; c = c.parent) if (c === this) return true; return false; }
  closest(sel: string): FEl | null { for (let c: FEl | null = this; c !== null; c = c.parent) if (matches(c, sel)) return c; return null; }
  querySelectorAll(sel: string): FEl[] { const out: FEl[] = []; const walk = (e: FEl): void => { for (const c of e.children) { if (matches(c, sel)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(sel: string): FEl | null { return this.querySelectorAll(sel)[0] ?? null; }
  focus(): void { focused.push(this); }
  remove(): void { if (this.parent !== null) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  private put(o: FEl, at: number): void { o.remove(); o.parent = this.parent; this.parent?.children.splice(at, 0, o); }
  after(o: FEl): void { this.put(o, (this.parent?.children.indexOf(this) ?? 0) + 1); }
  before(o: FEl): void { this.put(o, this.parent?.children.indexOf(this) ?? 0); }
  append(o: FEl): void { o.remove(); o.parent = this; this.children.push(o); }
  /** Rows are 10 px high, in document order of the parent. */
  getBoundingClientRect(): { top: number; height: number } { return { top: (this.parent?.children.indexOf(this) ?? 0) * 10, height: 10 }; }
}
export const focused: FEl[] = [];

function compound(e: FEl, c: string): boolean {
  const m = /^([a-z0-9]+)?((?:\[[^\]]+\])*)((?::[a-z-]+(?:\(\[[a-z-]+\]\))?)*)$/.exec(c);
  if (m === null) return false;
  if (m[1] !== undefined && m[1] !== e.tag) return false;
  for (const a of m[2].matchAll(/\[([a-zA-Z-]+)(?:="([^"]*)")?\]/g)) if (!Object.hasOwn(e.attrs, a[1]) || (a[2] !== undefined && e.attrs[a[1]] !== a[2])) return false;
  for (const p of m[3].matchAll(/:([a-z-]+)(?:\(\[([a-z-]+)\]\))?/g)) {
    if (p[1] === 'not' && p[2] !== undefined) { if (Object.hasOwn(e.attrs, p[2])) return false; } else return false; // no other pseudo class is supported
  }
  return true;
}
function matches(e: FEl, sel: string): boolean {
  return sel.split(',').some((s) => {
    const parts = s.trim().split(/\s+/);
    if (!compound(e, parts[parts.length - 1])) return false;
    let at: FEl | null = e.parent;
    for (let i = parts.length - 2; i >= 0; i--) { while (at !== null && !compound(at, parts[i])) at = at.parent; if (at === null) return false; at = at.parent; }
    return true;
  });
}

const VOID = new Set(['input', 'use', 'path', 'circle', 'rect', 'br']);
/** Parses the view's markup (no comments, no CDATA) into `host`. Attribute values are taken literally (entities stay as written). */
export function parseHtml(html: string, host: FEl): void {
  host.children = [];
  let cur = host;
  for (const m of html.matchAll(/<\/([a-zA-Z0-9]+)>|<([a-zA-Z0-9]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/)?>|([^<]+)/g)) {
    if (m[5] !== undefined) { cur.text += m[5]; continue; }
    if (m[1] !== undefined) { if (cur.parent !== null && cur.tag === m[1]) cur = cur.parent; continue; }
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? '').matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    const e = new FEl(m[2], attrs, cur);
    if (e.tag === 'input' && attrs.value !== undefined) e.value = attrs.value;
    if (m[4] === undefined && !VOID.has(m[2])) cur = e;
  }
}

/** A view root: assigning innerHTML parses it. */
export class FRoot extends FEl {
  writes = 0;
  on: Record<string, (e: Any) => void> = {};
  addEventListener(t: string, f: (e: Any) => void): void { this.on[t] = f; }
  private html = '';
  constructor() { super('div'); }
  set innerHTML(v: string) { this.html = v; this.writes++; parseHtml(v, this); }
  get innerHTML(): string { return this.html; }
  style = { setProperty() {} };
}
