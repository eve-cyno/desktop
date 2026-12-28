// The element helper every view builds markup with. Text goes in through textContent only (never a markup string); classes through the class list;
// attributes only from the whitelist below, which is the boards' attribute set (design.test.ts checks the lists against the boards); inline style only
// the custom properties the boards set from data. Takes the document as a parameter so tests can pass the fake DOM.
// The board conformity checks throw in the build the tests run; the shipped build (buildflags.strictBoards off) logs each name once and draws (offBoard).
// The safety rules (image sources, ids, dir, event and URL attributes, active tags, non-custom styles, svg attributes) throw in every build.

import { buildflags } from '../buildflags.js';
import { t } from '../logic/strings.js';

const CLASS_OK = /^(?:fm(?:-[a-z0-9]+)*|is-[a-z0-9-]+|has-[a-z0-9-]+)$/;
/** The one bare class of the boards: `n` right-aligns a number cell (table td and th). */
const CELL_CLASS = 'n';
const CELL_TAGS: ReadonlySet<string> = new Set(['td', 'th']);
/** The ids a view writes: the Fly as listbox, target of aria-controls, and the four of the Ask field (board-l7-ask-dock): the field, its context line, its counter and the clarifying question, and `dp-err`, the error line of the custom damage split, target of aria-describedby. */
export const ID_PATTERN = /^(?:fa-l\d+|fm-ask-in|fm-ask-ctx|fm-ask-n|fm-ask-q|dp-err)$/;

/** Plain attributes of the boards' markup a view may write (id, style, href and the svg drawing attributes are separate). */
export const ATTR_NAMES: ReadonlySet<string> = new Set([
  'role', 'type', 'value', 'dir', 'colspan', 'placeholder', 'title', 'name', 'checked', 'disabled', 'readonly', 'maxlength', 'spellcheck', 'rows',
  'tabindex', 'aria-label', 'aria-pressed', 'aria-hidden', 'aria-expanded', 'aria-haspopup', 'aria-selected', 'aria-multiselectable', 'aria-level', 'aria-controls',
  'aria-disabled', 'aria-invalid', 'aria-setsize', 'aria-posinset', 'aria-checked', 'aria-busy', 'aria-modal', 'aria-required', 'aria-live', 'aria-sort',
  'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-describedby', 'for', 'min', 'max', 'step', 'inputmode',
  'alt', 'loading', 'decoding', 'referrerpolicy',
]);
/**
 * THE switch for the addendum board (board-library-menus-2026-11-04.html: menus, folders and tags, the Also in N list, the hull picker, the Demo flag). true since
 * the full hull picker was chosen: its elements, its CSS group `menus` and data-flag="demo" are ported. scripts/css-from-boards.mjs, test/boards.ts and
 * test/design.test.ts read it from here (README, "The addendum switch").
 */
export const ADDENDUM_APPROVED = true;
/** The data attributes of the boards with the values they take there (markup and CSS selectors); design.test.ts checks this table against the boards. */
export const DATA_VALUES: Readonly<Record<string, readonly string[]>> = {
  'data-density': ['normal', 'compact'],
  'data-dir': ['better', 'worse', 'same'],
  'data-dmg': ['em', 'th', 'ki', 'ex'],
  'data-faction': ['amarr', 'angel', 'bloodraider', 'caldari', 'default', 'edencom', 'gallente', 'guristas', 'minmatar', 'mordu', 'ore', 'pirate', 'serpentis', 'sansha', 'sistersofeve', 'special', 'triglavian'],
  'data-flag': ADDENDUM_APPROVED ? ['nm', 'est', 'demo'] : ['nm', 'est'],
  'data-kind': ['root', 'owner', 'folder', 'group', 'collection', 'doctrine', 'source', 'action'],
  'data-layer': ['shield', 'armor', 'hull'],
  'data-op': ['in', 'out'],
  'data-mode': ['silhouette', 'render'],
  'data-motion': ['full', 'reduced', 'off'],
  'data-open': ['true', 'false'],
  'data-panel': ['editor', 'library', 'stats'],
  'data-scheme': ['dark', 'light'],
  'data-sev': ['soft'],
  'data-state': ['online', 'overheat', 'pending', 'checking', 'bad', 'uncertain', 'accepted', 'stale', 'batch', 'share', 'answer', 'applied', 'draft'],
  'data-tier': ['h', 'm', 'l', 'r', 'd', 's'],
  'data-tone': ['ok', 'warn', 'bad', 'own'],
};
export const DATA_NAMES: ReadonlySet<string> = new Set(Object.keys(DATA_VALUES));
/** The one non-custom inline length: the damage picker's menu note carries `padding-left:10px` (board-damage-pattern-2026-11-28). setStyle accepts it only with this value on this class. */
const NOTE_PAD = '10px';
const NOTE_CLASS = 'fm-menu-note';
/** Inline style properties the boards set from data: the row index, value, bar amount, ring colour, the virtual spacer height, the 300 px width of the Skills popover (as the board draws it), the offsets of a ring name tip (--tx, --ty), the anchor of a floating menu or popover (--x, --y, pixels), the room placeFloat measured for a float that holds a pane or a popover (--h, pixels, the float's max-height), and the main chip size of a crowded ring (--fm-sk, a fraction of the ring edge), and the amount of a meter (--v-x, 0 to 1: a meter grows by scaleX, the motion board; --v, a width in percent, stays for the tank gauges). */
export const STYLE_PROPS: ReadonlySet<string> = new Set(['--i', '--v', '--v-x', '--a', '--tx', '--ty', '--fm-sk', '--x', '--y', '--h', 'height', 'width', 'padding-left']);
const TAGS: ReadonlySet<string> = new Set([
  'header', 'span', 'h1', 'p', 'nav', 'button', 'main', 'section', 'h2', 'div', 'small', 'i', 'b', 'table', 'thead', 'tr', 'th', 'tbody', 'td', 'br', 'h4', 'ul', 'li', 'label',
  'input', 'h3', 'footer', 'code', 'hr', 'pre', 'mark', 'textarea', 'aside', 'article', 'blockquote', 'q', 'select', 'option', 'fieldset', 'legend', 'a',
]);
/** Tags that load, run or submit something: no build draws them unless TAGS lists them. */
const UNSAFE_TAGS: ReadonlySet<string> = new Set([
  'script', 'style', 'iframe', 'frame', 'object', 'embed', 'link', 'meta', 'base', 'img', 'image', 'picture', 'source', 'video', 'audio', 'track', 'form', 'svg', 'math', 'template', 'portal',
]);
/** Attribute names that cannot carry a URL, markup or a handler: an undrawn one of these may be drawn in the shipped build. */
const INERT_NAME = /^(?:aria|data)-[a-z0-9-]+$/;
const logged = new Set<string>();
/** A name no design board draws: throws where strictBoards is on, else logs it once and lets the caller draw. */
function offBoard(message: string): void {
  if (buildflags.strictBoards) throw new Error(message);
  if (logged.has(message)) return;
  logged.add(message);
  console.warn(`fitmanager: ${message}`);
}
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_ATTRS: ReadonlySet<string> = new Set(['viewBox', 'd', 'fill', 'stroke', 'stroke-width']);

export type AttrValue = string | number | boolean | null | undefined;
export type ClassList = string | ReadonlyArray<string | false | null | undefined>;
export interface ElOpts {
  cls?: ClassList;
  attrs?: Readonly<Record<string, AttrValue>>;
  /** Text content (never markup). */
  text?: string;
  /** Inline custom properties set with style.setProperty, from data. */
  style?: Readonly<Record<string, string>>;
}
export type Kid = Node | string | null | undefined | false;

function checkAttr(name: string, value: string): void {
  if (name === 'id') { if (!ID_PATTERN.test(value)) throw new Error(`dom: id "${value}" is not allowed (only fa-l<n>, the Ask field ids and dp-err)`); return; }
  if (DATA_NAMES.has(name)) { if (!DATA_VALUES[name].includes(value)) offBoard(`dom: ${name} value "${value}" is not allowed`); return; }
  if (!ATTR_NAMES.has(name)) {
    if (!INERT_NAME.test(name)) throw new Error(`dom: attribute "${name}" is not on the boards`);
    offBoard(`dom: attribute "${name}" is not on the boards`);
  }
  if (name === 'dir' && value !== 'auto') throw new Error(`dom: dir value "${value}" is not allowed`);
}

/** Sets (or, for undefined, null and false, removes) attributes through the whitelist. `true` writes an empty value for boolean attributes and "true" for aria-*. */
export function setAttrs(e: HTMLElement | SVGElement, attrs: Readonly<Record<string, AttrValue>>): void {
  for (const [name, raw] of Object.entries(attrs)) {
    const keepsFalse = name.startsWith('aria-') || name.startsWith('data-');
    if (raw === undefined || raw === null || (raw === false && !keepsFalse)) {
      if (name !== 'id' && !DATA_NAMES.has(name) && !ATTR_NAMES.has(name)) offBoard(`dom: attribute "${name}" is not on the boards`);
      e.removeAttribute(name);
      continue;
    }
    const value = raw === true ? (keepsFalse ? 'true' : '') : String(raw);
    checkAttr(name, value);
    e.setAttribute(name, value);
  }
}

export function addClasses(e: Element, cls: ClassList): void {
  const list = typeof cls === 'string' ? cls.split(/\s+/) : cls;
  for (const c of list) {
    if (c === '' || c === false || c === null || c === undefined) continue;
    if (c === CELL_CLASS && CELL_TAGS.has(e.tagName.toLowerCase())) { e.classList.add(c); continue; }
    if (!CLASS_OK.test(c)) offBoard(`dom: class "${c}" is not a board class name`);
    e.classList.add(c);
  }
}

export function append(parent: Node, kids: readonly Kid[]): void {
  const doc = parent.ownerDocument;
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    parent.appendChild(typeof k === 'string' ? (doc ?? document).createTextNode(k) : k);
  }
}

export function setStyle(e: HTMLElement, style: Readonly<Record<string, string>>): void {
  for (const [k, v] of Object.entries(style)) {
    if (!STYLE_PROPS.has(k)) {
      // only a custom property with a plain value may pass: anything else could load a URL
      if (!k.startsWith('--') || /[(\\]/.test(v)) throw new Error(`dom: style property "${k}" is not on the boards`);
      offBoard(`dom: style property "${k}" is not on the boards`);
    }
    if (k === 'padding-left' && !(v === NOTE_PAD && e.classList.contains(NOTE_CLASS))) offBoard(`dom: style property "padding-left" is the board's ${NOTE_PAD} on .${NOTE_CLASS} only`);
    e.style.setProperty(k, v);
  }
}

/** One element: class list, whitelisted attributes, textContent, inline custom properties, then the children (nodes or plain strings, which become text nodes). */
export function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, opts: ElOpts = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  if (!TAGS.has(tag)) {
    if (UNSAFE_TAGS.has(tag.toLowerCase())) throw new Error(`dom: tag "${tag}" is not on the boards`);
    offBoard(`dom: tag "${tag}" is not on the boards`);
  }
  const e = doc.createElement(tag);
  if (opts.cls !== undefined) addClasses(e, opts.cls);
  if (opts.attrs !== undefined) setAttrs(e, opts.attrs);
  if (opts.text !== undefined) e.textContent = opts.text;
  if (opts.style !== undefined) setStyle(e, opts.style);
  append(e, kids);
  return e;
}

/** An inline icon as the boards draw it: an svg (aria-hidden) with path children. Attributes limited to the boards' drawing attributes. */
export function svg(doc: Document, attrs: { viewBox: string; cls?: ClassList }, paths: ReadonlyArray<Readonly<Record<string, string>>>): SVGSVGElement {
  const s = doc.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', attrs.viewBox);
  s.setAttribute('aria-hidden', 'true');
  if (attrs.cls !== undefined) addClasses(s, attrs.cls);
  for (const p of paths) {
    const path = doc.createElementNS(SVG_NS, 'path');
    for (const [k, v] of Object.entries(p)) {
      if (!SVG_ATTRS.has(k)) throw new Error(`dom: svg attribute "${k}" is not on the boards`);
      path.setAttribute(k, v);
    }
    s.appendChild(path);
  }
  return s;
}

/**
 * Where an image of the plugin page may come from: its own hulls folder, or the FC image server (images.evetech.net), for a hull render (512 px) or a module icon (64 px).
 * Nothing else is ever drawn (the CSP and the network grant say the same; this is the second wall). The src attribute is written only here.
 */
export const IMAGE_SRC: readonly RegExp[] = [
  /^hulls\/[1-9]\d{0,9}\.svg$/,
  /^https:\/\/images\.evetech\.net\/types\/[1-9]\d{0,9}\/(?:icon\?size=64|render\?size=512)$/,
];
export interface ImageOpts { cls: ClassList; src: string; lazy?: boolean; onLoad?: () => void; onError?: () => void }
/** An img for a decoration (alt is empty: the accessible name is on the element it sits in). The listeners are on before src is set, so a cached image is not missed. */
export function image(doc: Document, o: ImageOpts): HTMLImageElement {
  if (!IMAGE_SRC.some((re) => re.test(o.src))) throw new Error(`dom: image source "${o.src.slice(0, 80)}" is not allowed`);
  const e = doc.createElement('img');
  addClasses(e, o.cls);
  setAttrs(e, { alt: '', decoding: 'async', referrerpolicy: 'no-referrer', loading: o.lazy === true ? 'lazy' : undefined });
  if (o.onLoad) e.addEventListener('load', o.onLoad);
  if (o.onError) e.addEventListener('error', o.onError);
  e.setAttribute('src', o.src);
  return e;
}

/** Empties an element and puts new children in. */
export function replace(parent: HTMLElement, kids: readonly Kid[]): void {
  parent.textContent = '';
  append(parent, kids);
}

/** Removes inline custom properties set through the whitelist (setStyle cannot remove one). */
export function clearStyle(e: HTMLElement, names: readonly string[]): void {
  for (const k of names) {
    if (!STYLE_PROPS.has(k)) offBoard(`dom: style property "${k}" is not on the boards`);
    e.style.removeProperty(k);
  }
}

/** The side a float that holds a pane or a popover was placed on, chosen once per open (the float node is the open) and kept on every redraw. */
const SIDE = new WeakMap<HTMLElement, 'down' | 'up'>();
/** The smallest room a float with a menu and a pane can be squeezed to (menu min 5.5em + 4 + pane min 6em + borders, board header): below it --h is not used. */
const MIN_ROOM = 142;
const holdsPane = (float: HTMLElement): boolean => Array.from(float.children).some((c) => c.classList.contains('fm-imppane') || c.classList.contains('fm-impop'));

/**
 * Places a floating menu or popover (`.fm-float`, already in the document) under its anchor, or at the pointer: --x and --y are pixels from the window root `host`. A float that would leave
 * the window opens upwards from the anchor (or the pointer) and is moved back inside the left and right edges; the status line and the disclaimer count as the bottom edge. Without a layout (a test DOM) the
 * first placement stands.
 *
 * A float that holds a pane (`.fm-imppane`) or a popover (`.fm-impop`) is placed by the board's rule (design/board-implant-sets-2026-11-10.html, header): its natural height is measured without
 * --h; it goes below the anchor when it fits, else above (class `is-up`), else on the larger side with --h set to that room (the float's max-height, the pane scrolls). The side is chosen once
 * per open and kept when the pane is drawn again, so the float does not jump when "loading" becomes an answer. A room under MIN_ROOM is not used: --h goes and the float is clamped as a plain
 * one (it may cover the anchor, never the status line or the disclaimer). The scroll position of each child is kept across the changes.
 */
export function placeFloat(float: HTMLElement, host: HTMLElement, anchor: HTMLElement, at?: { x: number; y: number }): void {
  const h = host.getBoundingClientRect(); const a = anchor.getBoundingClientRect();
  const rich = holdsPane(float);
  const left = at?.x ?? a.left; const top = at?.y ?? a.bottom;
  const originTop = rich ? h.top + (host.clientTop ?? 0) : h.top; const originLeft = rich ? h.left + (host.clientLeft ?? 0) : h.left;
  setStyle(float, { '--x': String(Math.max(0, Math.round(left - originLeft))), '--y': String(Math.max(0, Math.round(top - originTop))) });
  const kids = rich ? Array.from(float.children) as HTMLElement[] : [];
  const saved = kids.map((k) => k.scrollTop);
  clearStyle(float, ['--h']); float.classList.remove('is-up');            // a float that held a pane and now holds a plain menu keeps neither the squeeze nor the side
  const restore = (): void => { kids.forEach((k, i) => { k.scrollTop = saved[i]!; }); };
  const f = float.getBoundingClientRect();
  if (f.width === 0 && f.height === 0) { restore(); return; }
  // the status line and the disclaimer under it are the bottom edge: a menu does not cover either
  const tops = Array.from(host.querySelectorAll('.fm-ask, .fm-status, .fm-legal')).map((n) => n.getBoundingClientRect()).filter((b) => b.height > 0).map((b) => b.top);
  const bottom = Math.min(h.bottom, ...tops) - 4;
  const clampX = (): number => { let x = left; if (x + f.width > h.right - 4) x = h.right - 4 - f.width; if (x < h.left + 4) x = h.left + 4; return x; };
  if (!rich) {
    // plain menus: the placement of before this rule
    let y = top; let x = left;
    if (y + f.height > bottom) y = (at?.y ?? a.top) - f.height;
    if (y + f.height > bottom) y = bottom - f.height;
    if (y < h.top + 4) y = h.top + 4;
    x = clampX();
    setStyle(float, { '--x': String(Math.round(x - h.left)), '--y': String(Math.round(y - h.top)) });
    return;
  }
  const ayDown = at?.y ?? a.bottom; const ayUp = at?.y ?? a.top;
  const n = Math.max(f.height, float.scrollHeight);
  const roomDown = bottom - ayDown; const roomUp = ayUp - (originTop + 4);
  let side = SIDE.get(float);
  if (side === undefined) side = n <= roomDown ? 'down' : n <= roomUp ? 'up' : roomUp > roomDown ? 'up' : 'down';
  SIDE.set(float, side);
  const room = Math.floor(side === 'down' ? roomDown : roomUp);
  let height = n; let y: number;
  if (n > room && room >= MIN_ROOM) {
    setStyle(float, { '--h': String(room) });
    const g = float.getBoundingClientRect();
    const fh = Math.max(g.height, float.scrollHeight);
    if (fh > room + 1) { clearStyle(float, ['--h']); height = n; y = NaN; } else { height = Math.min(n, room); y = 0; }
  } else y = n <= room ? 0 : NaN;
  if (Number.isNaN(y)) {
    // no side has the room (or the squeezed float does not fit its own minimums): the old clamp lines with the natural height
    y = ayDown;
    if (y + height > bottom) y = ayUp - height;
    if (y + height > bottom) y = bottom - height;
    if (y < originTop + 4) y = originTop + 4;
    if (y < ayDown - 1) float.classList.add('is-up');
    if (n > room && Math.max(roomDown, roomUp) < MIN_ROOM) {
      // both sides under MIN_ROOM: the float scrolls inside itself, on the larger room (floor 96, never taller than the window minus 8), and stays inside the root
      const cap = Math.max(0, Math.floor(h.bottom - originTop - 8));
      const hh = Math.min(Math.max(Math.floor(Math.max(roomDown, roomUp)), 96), cap);
      if (hh < n) {
        setStyle(float, { '--h': String(hh) });
        height = hh;
        y = ayDown;
        float.classList.remove('is-up');
        if (y + height > bottom) y = ayUp - height;
        if (y + height > bottom) y = bottom - height;
        if (y < originTop + 4) y = originTop + 4;
        if (y < ayDown - 1) float.classList.add('is-up');
      }
    }
  } else if (side === 'down') y = ayDown;
  else { y = ayUp - height; float.classList.add('is-up'); }
  const x = clampX();
  setStyle(float, { '--x': String(Math.round(x - originLeft)), '--y': String(Math.max(0, Math.round(y - originTop))) });
  restore();
}

/**
 * The selection bar of the two panes that draw check boxes (board-deselect-all-2026-11-13.html): `footer.fm-status[role=status]` with a count span and a
 * "Deselect all" button at the right edge. The pane puts `bar` after its list while `patch` returns true (at least one fit picked) and takes it out at 0.
 * `done` is the polite status (`fm-sr-only`) that says the selection was cleared; it stays in the pane.
 * `shown` is how many of the picks the pane draws now: the rest are hidden by a filter or are not in the pane, and the count says so.
 */
export interface SelBar { bar: HTMLElement; done: HTMLElement; patch(picks: number, shown: number): boolean }
export function selBar(doc: Document, onClear: () => void): SelBar {
  const count = el(doc, 'span');
  const btn = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.lb.desel') });
  const bar = el(doc, 'footer', { cls: 'fm-status', attrs: { role: 'status' } }, count, btn);
  const done = el(doc, 'div', { cls: 'fm-sr-only', attrs: { role: 'status' } });
  btn.addEventListener('click', () => { onClear(); done.textContent = t('fm.lb.desel.done'); });
  return {
    bar, done,
    patch(picks, shown) {
      if (picks <= 0) return false;
      done.textContent = '';
      const hidden = Math.max(0, picks - shown);
      count.textContent = hidden > 0 ? t('fm.lb.sel.hidden', { n: picks, h: hidden }) : t('fm.lb.sel', { n: picks });
      btn.setAttribute('aria-label', t('fm.lb.desel.aria', { n: picks }));
      return true;
    },
  };
}
