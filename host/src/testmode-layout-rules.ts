/** Layout rules for a built plugin page in real Chromium: cut text, a control outside its box, two controls on top of each other, a sideways scroll.
 *  They run inside the page, so they are JavaScript source; a test mode puts LAYOUT_KIT into the expression it evaluates. The root and the designed
 *  scrollers are parameters: nothing here names one plugin's classes. Used by testmode-assets-shots.ts (the control and sideways checks) and
 *  testmode-industry-layout.ts (layoutProblems, all four rules). */

export type LayoutRule = 'text-cut' | 'field-cut' | 'control-outside' | 'controls-overlap' | 'layer-cover' | 'page-sideways';
export const LAYOUT_RULES: readonly LayoutRule[] = ['text-cut', 'field-cut', 'control-outside', 'controls-overlap', 'layer-cover', 'page-sideways'];

/** A box that is designed to scroll sideways, and why. A control it can bring into view counts as inside. */
export interface Scroller { selector: string; why: string }
/** A layer that is designed to be drawn over the page and its controls (a drawer, a popover), and why. Controls under it are not reported. */
export interface Cover { selector: string; why: string }

export interface LayoutProblem {
  rule: LayoutRule;
  /** The nearest data-t hook of the element ('' without one). */
  hook: string;
  /** Tag, classes and the start of its text. */
  element: string;
  detail: string;
  /** The second control of a rule about two (controls-overlap, layer-cover, text-overlap): its hook and element, as `hook > element`. */
  other?: string;
}

export interface LayoutReport {
  problems: LayoutProblem[];
  /** Selectors of the listed scrollers that did scroll sideways and of the listed covers that did cover a control. */
  used: string[];
  /** Controls looked at, and what was accepted: an ellipsis with the full text in its title, a visually hidden element. */
  counts: { controls: number; ellipsis: number; hidden: number };
}

/** An expression that yields the kit: label, drawn, controls, boxesSideways, scrollersSideways, rootSideways, layoutProblems. */
export const LAYOUT_KIT = String.raw`(() => {
  const CONTROLS = 'button, input, select, textarea, a[href], [role="tab"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="option"]';
  const label = (e) => (e.textContent || e.getAttribute('aria-label') || e.getAttribute('title') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 30);
  const squash = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const drawn = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const cls = (e) => (typeof e.className === 'string' && e.className) || e.tagName;
  const xClip = (a) => getComputedStyle(a).overflowX !== 'visible';
  const yClip = (a) => ['hidden', 'clip'].includes(getComputedStyle(a).overflowY);
  const yScroll = (a) => ['auto', 'scroll'].includes(getComputedStyle(a).overflowY);
  const xScroll = (a) => ['auto', 'scroll'].includes(getComputedStyle(a).overflowX);
  const fixed = (a) => getComputedStyle(a).position === 'fixed';
  const hook = (e) => { const h = e.closest('[data-t]'); return h ? h.getAttribute('data-t') : ''; };
  const problem = (rule, e, msg, other) => ({ rule, el: e, msg, other });
  const describe = (e) => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().replace(/\s+/g, '.') : '') + ' "' + label(e) + '"';
  /* the one visually-hidden pattern: a 1 px box that clips */
  const hiddenBox = (e) => { const s = getComputedStyle(e); return e.offsetWidth === 1 && e.offsetHeight === 1 && s.overflow === 'hidden' && (s.clip !== 'auto' || s.clipPath !== 'none'); };
  const visuallyHidden = (e, root) => { for (let a = e; a && a !== root; a = a.parentElement) if (a instanceof HTMLElement && hiddenBox(a)) return true; return false; };
  /* e has a title, on itself or above it, that holds all of the text of box */
  const titled = (e, box) => { const t = e.closest('[title]'); return !!t && squash(t.getAttribute('title')).includes(squash(box.textContent)); };

  /* opts (all off: the plain checks): scrollers = selectors that may bring a control into view sideways; layered = a position:fixed ancestor
     is measured against the window; rootScroll = a root that scrolls down holds what is below its edge; ellipsisOk; counts */
  const controls = (root, opts = {}) => {
    const out = [];
    const rr = root.getBoundingClientRect();
    for (const e of root.querySelectorAll(CONTROLS)) {
      if (!drawn(e)) continue;
      if (opts.counts) { if (visuallyHidden(e, root)) { opts.counts.hidden++; continue; } opts.counts.controls++; }
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) { out.push(problem('control-outside', e, 'zero size: ' + label(e))); continue; }
      if (e.scrollWidth > e.clientWidth + 1 && e.tagName !== 'INPUT' && e.tagName !== 'SELECT') {
        if (opts.ellipsisOk && getComputedStyle(e).textOverflow === 'ellipsis' && titled(e, e)) opts.counts.ellipsis++;
        else out.push(problem('text-cut', e, 'text clipped: ' + label(e)));
      }
      let sideways = null; /* the listed scroller the control sits in, when it can bring the control into view */
      for (let a = e.parentElement; a && a !== root && !sideways; a = a.parentElement) {
        if (!(opts.scrollers || []).some((s) => a.matches(s)) || a.scrollWidth <= a.clientWidth + 1) continue;
        const left = r.left - a.getBoundingClientRect().left - a.clientLeft + a.scrollLeft;
        if (left >= -1 && left + r.width <= a.scrollWidth + 1) sideways = a;
      }
      let layer = null;
      if (opts.layered) for (let a = e; a && a !== root && !layer; a = a.parentElement) if (fixed(a)) layer = a;
      const bounds = layer ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : rr;
      if (!sideways && (r.right > bounds.right + 1 || r.left < bounds.left - 1)) out.push(problem('control-outside', e, 'outside the plugin: ' + label(e)));
      let scrolls = !!opts.rootScroll && !layer && yScroll(root);
      let across = false; /* past the listed scroller: its ancestors clip the scroller, not the control */
      for (let a = e.parentElement; a && a !== root; a = a.parentElement) {
        const ar = a.getBoundingClientRect();
        if (a === sideways) across = true;
        if (!across && xClip(a) && (r.right > ar.right + 1 || r.left < ar.left - 1)) { out.push(problem('control-outside', e, 'clipped by ' + (a.className || a.tagName) + ': ' + label(e))); break; }
        if (yScroll(a)) scrolls = true;
        if (!scrolls && yClip(a) && (r.bottom > ar.bottom + 1 || r.top < ar.top - 1)) { out.push(problem('control-outside', e, 'clipped (vertical) by ' + (a.className || a.tagName) + ': ' + label(e))); break; }
        if (a === layer) break;
      }
      if (!scrolls && (r.bottom > bounds.bottom + 1 || r.top < bounds.top - 1)) out.push(problem('control-outside', e, 'outside the plugin (vertical): ' + label(e)));
    }
    return out;
  };

  const boxesSideways = (root, selector) => [...root.querySelectorAll(selector)].filter((e) => drawn(e) && e.scrollWidth > e.clientWidth + 1)
    .map((e) => problem('page-sideways', e, 'scrolls sideways: ' + (e.className || e.tagName)));

  /* every box that scrolls sideways; a listed one is allowed and recorded in used */
  const scrollersSideways = (root, listed = [], used = new Set()) => {
    const out = [];
    for (const e of [root, ...root.querySelectorAll('*')]) {
      if (!drawn(e) || !xScroll(e) || e.scrollWidth <= e.clientWidth + 1) continue;
      const ok = listed.filter((s) => e.matches(s));
      if (ok.length) { for (const s of ok) used.add(s); continue; }
      out.push(problem('page-sideways', e, 'scrolls sideways (overflow-x ' + getComputedStyle(e).overflowX + '): ' + (e.className || e.tagName)));
    }
    return out;
  };

  const rootSideways = (root) => root.scrollWidth > root.clientWidth + 1 ? [problem('page-sideways', root, 'plugin root scrolls sideways')] : [];

  /* drawn text against every box that clips it; a box that scrolls ends the search on its axis */
  const textCut = (root, counts) => {
    const out = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const p = n.parentElement;
      if (!p || !squash(n.data) || !drawn(p)) continue;
      if (visuallyHidden(p, root)) { counts.hidden++; continue; }
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) continue;
      const lh = parseFloat(getComputedStyle(p).lineHeight);
      let x = true, y = true;
      for (let a = p; a && (x || y); a = a === root ? null : a.parentElement) {
        const s = getComputedStyle(a);
        if (s.display === 'inline') continue; /* overflow does nothing on an inline box */
        if (['auto', 'scroll'].includes(s.overflowX)) x = false;
        if (['auto', 'scroll'].includes(s.overflowY)) y = false;
        const hx = x && ['hidden', 'clip'].includes(s.overflowX);
        const hy = y && ['hidden', 'clip'].includes(s.overflowY);
        if (hx || hy) {
          const ar = a.getBoundingClientRect();
          const left = ar.left + a.clientLeft, top = ar.top + a.clientTop;
          const wide = hx && rects.some((r) => r.left < left - 1 || r.right > left + a.clientWidth + 1);
          /* the range box is the font's box; take off what it has above the line box */
          const high = hy && rects.some((r) => { const lead = lh > 0 && r.height > lh ? (r.height - lh) / 2 : 0; return r.top + lead < top - 1 || r.bottom - lead > top + a.clientHeight + 1; });
          if (wide || high) {
            const shortened = (wide && !high && s.textOverflow === 'ellipsis') || s.webkitLineClamp !== 'none';
            if (shortened && titled(p, a)) counts.ellipsis++;
            else out.push(problem('text-cut', p, 'text cut ' + (wide ? 'sideways' : 'top or bottom') + ' by ' + cls(a) + ': ' + label(p)));
            break;
          }
        }
        if (fixed(a)) break;
      }
    }
    return out;
  };

  /* A text field whose text is wider than the room in the field (a part of a value or a placeholder is out of sight) and a select whose chosen option is wider than
     the room its box leaves (padding and, with the native look, the arrow). A listed ellipsis is not looked at: a field has none. */
  const NOT_TEXT = ['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image', 'hidden'];
  const fieldCut = (root) => {
    const out = [];
    const g = document.createElement('canvas').getContext('2d');
    for (const e of root.querySelectorAll('input, select')) {
      if (!drawn(e) || visuallyHidden(e, root) || NOT_TEXT.includes(e.type)) continue;
      /* the text is measured, not read from scrollWidth: text-align right puts the overflow to the left, where scrollWidth does not count it */
      const shown = e.tagName === 'SELECT' ? (e.options[e.selectedIndex]?.text ?? '') : (e.value || e.placeholder || '');
      if (!shown.trim()) continue;
      const s = getComputedStyle(e);
      g.font = s.font;
      const room = e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - (e.tagName === 'SELECT' && s.appearance !== 'none' ? 20 : 0);
      const need = g.measureText(shown.trim()).width;
      if (need > room + 1) out.push(problem('field-cut', e, (e.tagName === 'SELECT' ? 'chosen option "' : 'text "') + shown.trim().slice(0, 30) + '" needs ' + Math.round(need) + ' px of ' + Math.round(room) + ' px: ' + label(e)));
    }
    return out;
  };

  /* A control that another layer (a fixed or sticky box, a dialog, a toast) is drawn over: what is on top at five points of it is not it, and not a part
     of its own layer. A modal and what covers the whole window are designed to cover; a point a clipping box keeps out of view is not looked at. */
  const layerCover = (root, listed, used) => {
    const out = [];
    for (const e of root.querySelectorAll(CONTROLS)) {
      if (!drawn(e) || visuallyHidden(e, root)) continue;
      const r = e.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue;
      const mine = layerOf(e, root);
      const clip = clippers(e, root);
      for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        if (clip.some((c) => (c.cx && (x < c.r.left || x > c.r.right)) || (c.cy && (y < c.r.top || y > c.r.bottom)))) continue;
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit === e || e.contains(hit) || hit.contains(e) || (e.labels && [...e.labels].some((l) => l.contains(hit)))) continue;
        const theirs = layerOf(hit, root);
        if (theirs === mine || theirs === root) continue;
        const t = theirs.getBoundingClientRect();
        const designed = listed.filter((c) => theirs.matches(c) || hit.closest(c));
        if (designed.length) { for (const c of designed) used.add(c); continue; }
        if (theirs.getAttribute('aria-modal') === 'true' || (t.width >= innerWidth * 0.9 && t.height >= innerHeight * 0.9)) continue;
        out.push(problem('layer-cover', e, 'covered by ' + describe(hit) + ' of the layer ' + cls(theirs) + ' at ' + Math.round(fx * 100) + '%,' + Math.round(fy * 100) + '%: ' + label(e), hook(hit) + ' > ' + describe(hit)));
        break;
      }
    }
    return out;
  };

  /* the boxes above the element that can keep a part of it out of view: cx/cy clips that axis, sx/sy does it by scrolling (auto, scroll) */
  const clippers = (e, root) => {
    const out = [];
    for (let a = e.parentElement; a; a = a === root || fixed(a) ? null : a.parentElement) {
      const s = getComputedStyle(a);
      const cx = s.overflowX !== 'visible', cy = s.overflowY !== 'visible';
      if (s.display !== 'inline' && (cx || cy)) out.push({ a, r: a.getBoundingClientRect(), cx, cy, sx: xScroll(a), sy: yScroll(a) });
    }
    return out;
  };
  /* The part of b's box that is compared with the element other. Every box above b clips it, up to the first scroller (per axis) that holds both: what that
     one has scrolled away is still there to overlap, and the boxes above it clip the scroller, not its content. So the fold of the page hides nothing. */
  const seen = (b, other) => {
    let { left, right, top, bottom } = b.box;
    let x = true, y = true;
    for (const c of b.clippers) {
      if (x && c.sx && c.a.contains(other)) x = false;
      if (y && c.sy && c.a.contains(other)) y = false;
      if (x && c.cx) { left = Math.max(left, c.r.left); right = Math.min(right, c.r.right); }
      if (y && c.cy) { top = Math.max(top, c.r.top); bottom = Math.min(bottom, c.r.bottom); }
    }
    return { left, right, top, bottom };
  };
  const shared = (p, q) => ({ w: Math.min(p.right, q.right) - Math.max(p.left, q.left), h: Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) });
  /* an open dialog, menu, toast, drawer or a stuck header is its own layer */
  const layerOf = (e, root) => {
    for (let a = e; a && a !== root; a = a.parentElement) {
      if (a.matches('[role="dialog"], [role="alertdialog"], [role="menu"], [role="alert"], [role="status"]') || ['fixed', 'sticky'].includes(getComputedStyle(a).position)) return a;
    }
    return root;
  };
  const overlaps = (root) => {
    const all = [...root.querySelectorAll(CONTROLS + ', label')].filter((e) => drawn(e) && !visuallyHidden(e, root))
      .map((e) => ({ e, box: e.getBoundingClientRect(), clippers: clippers(e, root), layer: layerOf(e, root) })).sort((a, b) => a.box.top - b.box.top);
    const out = [];
    for (let i = 0; i < all.length; i++) {
      const a = all[i];
      for (let j = i + 1; j < all.length && all[j].box.top < a.box.bottom - 2; j++) {
        const b = all[j];
        /* the whole boxes first: clipping only takes away */
        if (shared(a.box, b.box).w <= 2 || a.layer !== b.layer || a.e.contains(b.e) || b.e.contains(a.e) || a.e.control === b.e || b.e.control === a.e) continue;
        const { w, h } = shared(seen(a, b.e), seen(b, a.e));
        if (w <= 2 || h <= 2) continue;
        out.push(problem('controls-overlap', a.e, 'overlaps ' + hook(b.e) + ' "' + label(b.e) + '" by ' + Math.round(w) + 'x' + Math.round(h) + ' px: ' + label(a.e), hook(b.e) + ' > ' + describe(b.e)));
      }
    }
    return out;
  };

  const layoutProblems = ({ root, scrollers, covers = [] }) => {
    const listed = scrollers.map((s) => s.selector);
    const used = new Set();
    const counts = { controls: 0, ellipsis: 0, hidden: 0 };
    const page = document.scrollingElement;
    const all = [
      ...controls(root, { scrollers: listed, layered: true, rootScroll: true, ellipsisOk: true, counts }),
      ...textCut(root, counts),
      ...overlaps(root),
      ...fieldCut(root),
      ...layerCover(root, covers.map((c) => c.selector), used),
      ...(page.scrollWidth > page.clientWidth + 1 ? [problem('page-sideways', page, 'the document scrolls sideways')] : []),
      ...rootSideways(root),
      ...scrollersSideways(root, listed, used),
    ];
    window.__layoutFound = all.map((p) => p.el); /* the elements of problems, by index: a picture can scroll to one */
    const problems = all.map((p) => ({ rule: p.rule, hook: hook(p.el), element: describe(p.el), detail: p.msg, ...(p.other ? { other: p.other } : {}) }));
    return { problems, used: [...used], counts };
  };

  return { label, drawn, controls, boxesSideways, scrollersSideways, rootSideways, layoutProblems };
})()`;

/** The expression that runs all rules on the element rootSelector and yields a LayoutReport. */
export function layoutProblemsJs(rootSelector: string, scrollers: readonly Scroller[], covers: readonly Cover[] = []): string {
  return `(${LAYOUT_KIT}).layoutProblems({ root: document.querySelector(${JSON.stringify(rootSelector)}), scrollers: ${JSON.stringify(scrollers)}, covers: ${JSON.stringify(covers)} })`;
}
