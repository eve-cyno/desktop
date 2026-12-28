// Board helper: reads an approved design board, finds its frames, and compares a rendered view with a frame.
// Boards are minified HTML, so a small tolerant parser is enough (no dependency). Nothing here touches the network or the host.
//
//   const board = loadBoard('first-run');                    // design/board-first-run-2026-11-03.html
//   const [wide] = framesOf(board, '<state id>');                    // frames whose caption carries the state id, in board order
//   const f = frameByCaption(board, 'Search open');           // one frame by caption text; throws on none or on several
//   f.root                                                    // the frame's `.as` element (a BNode)
//   findAll(f.root, 'as-btn')                                 // BNodes carrying a class
//
// Shape check (class sets, ids, nesting): tag, sorted classes without `bd-*` (board-only), `id` value, role and aria-* attributes WITH their values
// (`aria-expanded=true`; the names alone let a wrong value pass), and the child elements. Text is left out of the shape and compared with textsOf().
// A test that has a documented reason not to compare the value of an attribute passes `valuesExcept` (the name still counts) and lists the reason.
//   const want = shapeOfBoard(findAll(f.root, 'as-intro')[0]);
//   const got  = shapeOfFake(view.root);                      // a FakeNode from test/fakes/dom.ts
//   assert.deepEqual(diffShapes(want, got), []);              // [] or one readable line per difference
// Never pass a FakeNode to assert.equal: compare shapes, label() or toJSON().
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FakeNode } from '../fakes/dom.js';

export type BoardName = 'shell' | 'first-run' | 'list' | 'large' | 'tree' | 'sync' | 'scope' | 'worth' | 'filters' | 'history' | 'business' | 'data' | 'ot3' | 'ot3-2' | 'm3-corp' | 'm4-prices' | 'm4-orders' | 'm4-blueprints' | 'm4-reprocess' | 'm3-sharing' | 'assets-icons';
/** A parsed element, or a text node (`tag === '#text'`, `text` set). */
export type BNode = { tag: string; attrs: Record<string, string>; kids: BNode[]; text?: string };
export type Frame = { board: string; caption: string; state: string | null; index: number; root: BNode };
export type Board = { name: string; file: string; frames: Frame[] };
export type Shape = { tag: string; cls: string[]; id?: string; attrs: string[]; kids: Shape[] };
export type ShapeOpts = {
  /** Classes dropped from every shape (default: board-only `bd-*`, and `as-hs`: every table of the page scrolls sideways below its floors, most boards draw it at one width without the class; divergence.md, 2026-12-27). */
  dropClasses?: RegExp;
  /** Attribute names that count (default: role and aria-*). */
  attrNames?: RegExp;
  /** Attribute names whose VALUE is not compared (default: none; the name still counts). Every use is explained in the test that passes it. */
  valuesExcept?: RegExp;
  /** Compare id values (default true). Wide and narrow frames of one state may differ in ids. */
  ids?: boolean;
};

// ---- parser ---------------------------------------------------------------------------------------------------------------------
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style']);
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', rsaquo: '›', laquo: '«', raquo: '»', ndash: '–', mdash: '—', times: '×' };

export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function parseHtml(html: string): BNode {
  const root: BNode = { tag: '#root', attrs: {}, kids: [] };
  const stack: BNode[] = [root];
  const top = () => stack[stack.length - 1];
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/gi;
  let last = 0, m: RegExpExecArray | null;
  const pushText = (t: string) => { if (t !== '') top().kids.push({ tag: '#text', attrs: {}, kids: [], text: decode(t) }); };
  while ((m = re.exec(html))) {
    pushText(html.slice(last, m.index));
    last = re.lastIndex;
    if (m[1]) { // close tag: pop to the nearest open element of that name (tolerates unclosed <p> and <li>)
      const name = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === name) { stack.length = i; break; }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs: Record<string, string> = {};
      for (const a of m[3].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1]] = decode(a[2] ?? a[3] ?? a[4] ?? '');
      const node: BNode = { tag, attrs, kids: [] };
      top().kids.push(node);
      if (m[4] || VOID.has(tag)) continue;
      if (RAW.has(tag)) { // raw text up to the matching close tag
        const end = html.toLowerCase().indexOf(`</${tag}`, last);
        const stop = end < 0 ? html.length : end;
        node.kids.push({ tag: '#text', attrs: {}, kids: [], text: html.slice(last, stop) });
        const close = html.indexOf('>', stop);
        last = re.lastIndex = close < 0 ? html.length : close + 1;
        continue;
      }
      stack.push(node);
    }
  }
  pushText(html.slice(last));
  return root;
}

// ---- boards and frames ------------------------------------------------------------------------------------------------------------
const designDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'design'); // build/test/helpers -> plugin root
const cache = new Map<string, Board>();
const hasClass = (n: BNode, c: string) => (n.attrs.class ?? '').split(/\s+/).includes(c);
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const walk = (n: BNode, f: (x: BNode) => void): void => { f(n); for (const k of n.kids) walk(k, f); };

/** Loads `design/board-<name>-<date>.html` (the one file whose name matches). */
export function loadBoard(name: BoardName): Board {
  const hit = cache.get(name);
  if (hit) return hit;
  const files = readdirSync(designDir).filter((f) => new RegExp(`^board-${name}-\\d{4}-\\d{2}-\\d{2}\\.html$`).test(f));
  if (files.length !== 1) throw new Error(`boards: expected one board-${name}-<date>.html in design/, found ${files.length}`);
  const tree = parseHtml(readFileSync(join(designDir, files[0]), 'utf8'));
  const frames: Frame[] = [];
  walk(tree, (cell) => {
    if (!hasClass(cell, 'bd-cell')) return;
    const cap = cell.kids.find((k) => hasClass(k, 'bd-cap'));
    const frame = findAll(cell, 'bd-frame')[0]; // usually a direct child; `bd-with` wraps it where the board draws a tooltip beside it
    const root = frame?.kids.find((k) => k.tag !== '#text');
    if (!cap || !frame || !root) return;
    // the caption minus the theme label (`· dark`)
    const caption = cap.kids.filter((k) => !hasClass(k, 'bd-thm')).map(rawText).join('').replace(/\s*·\s*$/, '').trim();
    frames.push({ board: name, caption, state: /\bS\d{2}\b/.exec(caption)?.[0] ?? null, index: frames.length, root });
  });
  const board = { name, file: files[0], frames };
  cache.set(name, board);
  return board;
}

/** The frames whose caption names the state id, in board order. */
export const framesOf = (b: Board, state: string): Frame[] => b.frames.filter((f) => f.state === state);

/** The one frame whose caption contains `text`; throws when none or several match. */
export function frameByCaption(b: Board, text: string): Frame {
  const hits = b.frames.filter((f) => f.caption.includes(text));
  if (hits.length === 0) throw new Error(`boards: no frame in board-${b.name} with caption containing ${JSON.stringify(text)}`);
  if (hits.length > 1) throw new Error(`boards: ${hits.length} frames match ${JSON.stringify(text)} in board-${b.name}: ${hits.map((h) => h.caption.slice(0, 40)).join(' | ')}`);
  return hits[0];
}

/** Every descendant (and the node itself) that carries class `cls`, in document order. */
export function findAll(n: BNode, cls: string): BNode[] {
  const out: BNode[] = [];
  walk(n, (x) => { if (hasClass(x, cls)) out.push(x); });
  return out;
}

// ---- shapes ---------------------------------------------------------------------------------------------------------------------
type Src = { tag: string; attrNames: string[]; get(k: string): string | null; kids: Src[] };
/** `name=value` for the attributes that count; the bare name where the value is excepted. */
const attrEntries = (s: Src, names: RegExp, except: RegExp | undefined): string[] =>
  s.attrNames.filter((a) => names.test(a)).sort().map((a) => (except?.test(a) ? a : `${a}=${s.get(a) ?? ''}`));
const fromB = (n: BNode): Src => ({ tag: n.tag, attrNames: Object.keys(n.attrs), get: (k) => n.attrs[k] ?? null, kids: n.kids.filter((k) => k.tag !== '#text').map(fromB) });
const fromF = (n: FakeNode): Src => ({
  tag: n.tagName.toLowerCase(), attrNames: [...n.attrs.keys()], get: (k) => n.getAttribute(k),
  kids: n.childNodes.filter((k) => k.nodeType === 1).map(fromF),
});

function shape(s: Src, o: ShapeOpts): Shape {
  const drop = o.dropClasses ?? /^(bd-.*|as-hs)$/, names = o.attrNames ?? /^(role|aria-.+)$/;
  const cls = [...new Set((s.get('class') ?? '').split(/\s+/).filter((c) => c && !drop.test(c)))].sort();
  const out: Shape = { tag: s.tag, cls, attrs: attrEntries(s, names, o.valuesExcept), kids: s.kids.map((k) => shape(k, o)) };
  const id = s.get('id');
  if (id !== null && o.ids !== false) out.id = id;
  return out;
}
export const shapeOfBoard = (n: BNode, o: ShapeOpts = {}): Shape => shape(fromB(n), o);
export const shapeOfFake = (n: FakeNode, o: ShapeOpts = {}): Shape => shape(fromF(n), o);
/** Every class used in a shape, sorted, unique. */
export function classSet(s: Shape): string[] {
  const set = new Set<string>();
  const go = (x: Shape): void => { x.cls.forEach((c) => set.add(c)); x.kids.forEach(go); };
  go(s);
  return [...set].sort();
}

/** Differences between an expected (board) shape and an actual (rendered) shape, one line each, with the element path; `[]` when equal. */
export function diffShapes(want: Shape, got: Shape, path = ''): string[] {
  const here = `${path}${path ? ' > ' : ''}${want.tag}${want.cls.length ? '.' + want.cls.join('.') : ''}`;
  const out: string[] = [];
  if (want.tag !== got.tag) return [`${here}: tag ${want.tag} expected, ${got.tag} rendered`];
  if (want.cls.join(' ') !== got.cls.join(' ')) out.push(`${here}: class "${want.cls.join(' ')}" expected, "${got.cls.join(' ')}" rendered`);
  if ((want.id ?? null) !== (got.id ?? null)) out.push(`${here}: id ${JSON.stringify(want.id ?? null)} expected, ${JSON.stringify(got.id ?? null)} rendered`);
  if (want.attrs.join(' ') !== got.attrs.join(' ')) out.push(`${here}: attributes [${want.attrs.join(' ')}] expected, [${got.attrs.join(' ')}] rendered`);
  if (want.kids.length !== got.kids.length) {
    out.push(`${here}: ${want.kids.length} children expected [${want.kids.map((k) => k.tag).join(' ')}], ${got.kids.length} rendered [${got.kids.map((k) => k.tag).join(' ')}]`);
  }
  for (let i = 0; i < Math.min(want.kids.length, got.kids.length); i++) out.push(...diffShapes(want.kids[i], got.kids[i], `${here}[${i}]`));
  return out;
}

// ---- text -----------------------------------------------------------------------------------------------------------------------
type TextSrc = BNode | FakeNode;
/** The text of a subtree as separate runs, in document order: adjacent text nodes merge, whitespace collapses, empty runs go. */
export function textsOf(n: TextSrc): string[] {
  const runs: string[] = [];
  let open = false; // the last run can still grow (the previous node was text)
  const add = (t: string): void => { if (open) runs[runs.length - 1] += t; else runs.push(t); open = true; };
  const visit = (x: TextSrc): void => {
    if ('tagName' in x) {
      if (x.nodeType === 3) return add(x.data);
      open = false;
      for (const c of x.childNodes) visit(c);
      open = false;
    } else if (x.tag === '#text') add(x.text ?? '');
    else { open = false; for (const c of x.kids) visit(c); open = false; }
  };
  visit(n);
  return runs.map((r) => r.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
