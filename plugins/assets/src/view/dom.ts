// The DOM kit of the views: build elements on a Document, write data only as text nodes. No innerHTML, outerHTML or markup parsing anywhere
// in src/view (a test asserts it); `el` refuses those two attribute names so data can never reach them by accident.
//
//   el(doc, 'button', { type: 'button', class: ['as-btn', 'primary'], disabled: busy, onclick: go }, ['Start first sync'])
//   icon(doc, 'user')            // <svg class="as-ico" aria-hidden="true"><use href="#as-i-user"/></svg>, the sprite of static/main.html
//   clear(node)                  // remove every child
//
// Attribute values: string and number are written as text; `true` writes an empty attribute (`disabled`); `false`, `null` and `undefined` skip it;
// `class` may be a string or an array (falsy entries dropped); a key starting with `on` and a function value adds a listener (`onclick` -> `click`).
// Children: nodes are appended; strings become text nodes; `null`, `undefined` and `false` are skipped; arrays are flattened one level.
// The kit takes any document with createElement, createElementNS and createTextNode, so the fake DOM and the real one both fit.

export type Attr = string | number | boolean | null | undefined | ((e: any) => void) | Array<string | false | null | undefined>;
export type Attrs = Record<string, Attr>;

type NodeLike = { setAttribute(k: string, v: string): void; appendChild(n: any): any; addEventListener(t: string, f: (e: any) => void): void };
export type DocLike = { createElement(tag: string): any; createElementNS(ns: string, tag: string): any; createTextNode(text: string): any };
export type Child = object | string | null | undefined | false;

export const SVG_NS = 'http://www.w3.org/2000/svg';
const FORBIDDEN = new Set(['innerhtml', 'outerhtml']);

function fill(n: NodeLike, attrs: Attrs, children: ReadonlyArray<Child | ReadonlyArray<Child>>, doc: DocLike): void {
  for (const [k, v] of Object.entries(attrs)) {
    if (FORBIDDEN.has(k.toLowerCase())) throw new Error(`dom: ${k} is not allowed; write data as text`);
    if (v === false || v === null || v === undefined) continue;
    if (typeof v === 'function') { if (!k.startsWith('on')) throw new Error(`dom: ${k} takes a string, not a function`); n.addEventListener(k.slice(2), v); continue; }
    if (v === true) n.setAttribute(k, '');
    else if (Array.isArray(v)) { const c = v.filter(Boolean).join(' '); if (c) n.setAttribute(k, c); }
    else n.setAttribute(k, String(v));
  }
  const add = (c: Child): void => { if (c === null || c === undefined || c === false) return; n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); };
  for (const c of children) { if (Array.isArray(c)) c.forEach(add); else add(c as Child); }
}

/** Creates an element. `doc.createElement` returns the document's own node type, which `el` passes through. */
export function el<D extends DocLike>(doc: D, tag: string, attrs: Attrs = {}, children: ReadonlyArray<Child | ReadonlyArray<Child>> = []): ReturnType<D['createElement']> {
  const n = doc.createElement(tag);
  fill(n, attrs, children, doc);
  return n;
}

/** Creates an SVG element (same rules as `el`). */
export function svgEl<D extends DocLike>(doc: D, tag: string, attrs: Attrs = {}, children: ReadonlyArray<Child | ReadonlyArray<Child>> = []): ReturnType<D['createElementNS']> {
  const n = doc.createElementNS(SVG_NS, tag);
  fill(n, attrs, children, doc);
  return n;
}

/** The sprite icon of the boards: `<svg class="as-ico" aria-hidden="true"><use href="#as-i-<name>"/></svg>`. `cls` replaces `as-ico` where a board uses another. */
export function icon<D extends DocLike>(doc: D, name: string, cls = 'as-ico'): ReturnType<D['createElementNS']> {
  return svgEl(doc, 'svg', { class: cls, 'aria-hidden': 'true' }, [svgEl(doc, 'use', { href: `#as-i-${name}` })]);
}

/** Removes every child of `n`. */
export function clear(n: { childNodes: ArrayLike<any>; removeChild(c: any): any }): void {
  while (n.childNodes.length > 0) n.removeChild(n.childNodes[n.childNodes.length - 1]);
}

/**
 * Closes a popup menu when the user leaves it without a pick: Tab (the focus goes back to the opener and Tab goes on from there), a pointerdown
 * outside `node` and outside `keep` (the opener, whose own click toggles the menu), or a focusout towards an element outside both. `dismiss(true)` asks
 * the menu to put the focus back on its opener; that is only asked while the focus is still inside the menu. Returns the stop function to call on close.
 */
export function dismissOnLeave(doc: object, node: any, keep: readonly any[], isOpen: () => boolean, dismiss: (focusOpener: boolean) => void): () => void {
  const d = doc as { activeElement?: any; addEventListener?(t: string, f: (e: any) => void, capture?: boolean): void; removeEventListener?(t: string, f: (e: any) => void, capture?: boolean): void };
  let live = true; // a stopped helper stays silent even where the document keeps the listener
  const inside = (n: any): boolean => !!n && (node.contains?.(n) === true || keep.some((k) => k === n || k.contains?.(n) === true));
  node.addEventListener('keydown', (e: any) => { if (e.key === 'Tab' && live && isOpen()) dismiss(true); });
  node.addEventListener('focusout', (e: any) => { if (live && isOpen() && e.relatedTarget && !inside(e.relatedTarget)) dismiss(false); });
  const onPress = (e: any): void => { if (live && isOpen() && !inside(e.target)) dismiss(node.contains?.(d.activeElement) === true); };
  d.addEventListener?.('pointerdown', onPress, true);
  return () => { live = false; d.removeEventListener?.('pointerdown', onPress, true); };
}
